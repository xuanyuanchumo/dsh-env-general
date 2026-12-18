import type { AnyProps, AnyRecord, Ui } from "../types.js";
import { errorText } from "../types.js";

/** Preview and apply ecosystem version pins without editing the source files. */
export function createRuntimeImport(ui: Ui) {
  const { React, h, Modal, callTool, badge, useState, useCallback, useEffect, t } = ui;

  function RuntimeImportModal(props: AnyProps) {
    const { cwd: initialCwd, onClose, onChanged } = props;
    const [cwd, setCwd] = useState(String(initialCwd || ""));
    const [data, setData] = useState<any>(null);
    const [selected, setSelected] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const busyRef = React.useRef(false);
    const initialScanned = React.useRef(false);

    const scan = useCallback(
      async (rawCwd: string) => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        setError("");
        setNotice("");
        // Never show a previous directory's pins while a new scan is running.
        setData(null);
        setSelected([]);
        try {
          const result = await callTool("runtime_import", {
            cwd: String(rawCwd || "").trim() || undefined,
          });
          setData(result);
          setSelected(
            (result?.pins || [])
              .filter((row: AnyRecord) => row.action === "use")
              .map((row: AnyRecord) => row.runtimeId),
          );
        } catch (reason) {
          setError(errorText(reason));
        } finally {
          busyRef.current = false;
          setBusy(false);
        }
      },
      [callTool],
    );

    useEffect(() => {
      // Scan the initial host directory once; typing a path does not fire a
      // preview request on every keystroke.
      if (initialScanned.current) return;
      initialScanned.current = true;
      void scan(String(initialCwd || ""));
    }, [scan, initialCwd]);

    const apply = async () => {
      if (busyRef.current) return;
      if (selected.length === 0) {
        setError("没有可应用的已安装版本。");
        return;
      }
      busyRef.current = true;
      setBusy(true);
      setError("");
      try {
        const result = await callTool("runtime_import", {
          cwd: cwd.trim() || undefined,
          apply: true,
          runtimes: selected,
        });
        setData(result);
        const applied = (result?.applied || []).length;
        const skipped = (result?.skipped || []).length;
        setNotice(`已应用 ${applied} 个，跳过 ${skipped} 个。`);
        setSelected([]);
        onChanged?.();
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    };

    const toggle = (runtimeId: string) => {
      setSelected((current) =>
        current.includes(runtimeId)
          ? current.filter((id) => id !== runtimeId)
          : [...current, runtimeId],
      );
    };

    const rows: AnyRecord[] = data?.pins || [];
    return h(
      Modal,
      {
        title: "从项目版本文件导入",
        onClose,
        dismissible: !busy,
        wide: true,
        footer: h(
          "div",
          { style: { display: "flex", gap: "8px" } },
          h(
            "button",
            { className: "dsh-env-btn primary", onClick: apply, disabled: busy || !rows.length },
            "应用已安装版本",
          ),
          h("button", { className: "dsh-env-btn", onClick: onClose, disabled: busy }, "关闭"),
        ),
      },
      h(
        "div",
        { className: "dsh-env-muted" },
        "只读扫描 .nvmrc、.node-version、.python-version、.ruby-version、mise.toml、.tool-versions、rust-toolchain.toml、global.json、.sdkmanrc、.java-version、package.json 的 Volta/packageManager/engines 字段；不会修改这些文件，也不会自动安装缺失版本。",
      ),
      h(
        "div",
        { className: "dsh-env-toolbar", style: { marginTop: "8px" } },
        h("input", {
          className: "dsh-env-input",
          style: { flex: 1 },
          value: cwd,
          placeholder: "项目目录；留空使用宿主当前目录",
          onChange: (event: any) => setCwd(event.target.value),
          onKeyDown: (event: any) => {
            if (event.key === "Enter" && !busy) {
              event.preventDefault();
              void scan(cwd);
            }
          },
        }),
        h(
          "button",
          { className: "dsh-env-btn", onClick: () => void scan(cwd), disabled: busy },
          busy ? h("span", { className: "dsh-env-spin" }) : null,
          "扫描",
        ),
      ),
      rows.length
        ? h(
            "table",
            { className: "dsh-env-table" },
            h(
              "thead",
              null,
              h(
                "tr",
                null,
                h("th", null, ""),
                h("th", null, "文件"),
                h("th", null, "运行时"),
                h("th", null, "请求"),
                h("th", null, "已安装"),
                h("th", null, "动作"),
              ),
            ),
            h(
              "tbody",
              null,
              rows.map((row: AnyRecord) =>
                h(
                  "tr",
                  { key: `${row.file}:${row.runtimeId}:${row.line || 0}` },
                  h(
                    "td",
                    null,
                    h("input", {
                      type: "checkbox",
                      checked: row.action === "use" && selected.includes(row.runtimeId),
                      disabled: busy || row.action !== "use",
                      onChange: () => toggle(row.runtimeId),
                      "aria-label": `选择 ${row.runtimeId}`,
                    }),
                  ),
                  h("td", null, row.file, row.line ? `:${row.line}` : ""),
                  h("td", null, row.runtimeId),
                  h("td", null, row.requested),
                  h(
                    "td",
                    null,
                    row.resolved
                      ? row.resolved
                      : h("span", { className: "dsh-env-muted" }, "未安装"),
                  ),
                  h(
                    "td",
                    null,
                    badge(
                      row.action === "use"
                        ? "可切换"
                        : row.action === "current"
                          ? "已是当前"
                          : row.action === "install"
                            ? "需安装"
                            : row.action === "range-unmatched"
                              ? "范围未匹配"
                              : row.action === "missing-runtime"
                                ? "无此族"
                                : "被覆盖",
                      row.action === "use" ? "path" : row.action === "current" ? "success" : "warn",
                    ),
                  ),
                ),
              ),
            ),
          )
        : h(
            "div",
            { className: "dsh-env-empty" },
            busy ? "扫描中…" : error ? t("runtime.import.scanFailed") : "未发现可导入的版本文件。",
          ),
      data?.warnings?.length
        ? h("div", { className: "dsh-env-banner" }, data.warnings.join("；"))
        : null,
      notice ? h("div", { className: "dsh-env-muted" }, notice) : null,
      error ? h("div", { className: "dsh-env-banner" }, error) : null,
    );
  }

  return { RuntimeImportModal };
}
