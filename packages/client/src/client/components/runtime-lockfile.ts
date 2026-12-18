import type { AnyProps, AnyRecord, Ui } from "../types.js";
import { errorText } from "../types.js";

/**
 * Preview, write, verify and apply the project-level portable runtime lock.
 * Export is a preview until the user explicitly clicks the write button; apply
 * only switches or installs the exact rows named in the file.
 */
export function createRuntimeLockfile(ui: Ui) {
  const { React, h, Modal, callTool, badge, useState, useCallback, t } = ui;

  function RuntimeLockfileModal(props: AnyProps) {
    const { cwd: initialCwd, onClose, onChanged } = props;
    const [cwd, setCwd] = useState(String(initialCwd || ""));
    const [data, setData] = useState<any>(null);
    const [strict, setStrict] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const busyRef = React.useRef(false);

    const run = useCallback(
      async (action: string, extra: AnyRecord = {}) => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        setError("");
        setNotice("");
        try {
          const result = await callTool("runtime_lockfile", {
            action,
            ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
            ...extra,
          });
          setData(result);
          if ((action === "export" && extra.write) || (action === "apply" && extra.apply)) {
            onChanged?.();
          }
          if (action === "export") {
            setNotice(
              result?.written
                ? `已写入 ${result.file}`
                : `预览完成：${result?.lock?.runtimes?.length || 0} 个运行时；尚未写入文件。`,
            );
          } else if (action === "verify") {
            setNotice(result?.found ? "校验完成，未修改任何运行时。" : "未找到锁文件。");
          } else if (action === "apply") {
            const applied = (result?.applied || []).length;
            const skipped = (result?.skipped || []).length;
            setNotice(
              extra.apply
                ? `已应用 ${applied} 个，跳过 ${skipped} 个。`
                : `预览完成：可应用 ${(result?.runtimes || []).filter((row: AnyRecord) => row.action !== "ok").length} 个，尚未执行。`,
            );
          }
        } catch (reason) {
          setError(errorText(reason));
        } finally {
          busyRef.current = false;
          setBusy(false);
        }
      },
      [cwd, callTool, onChanged],
    );

    const rows: AnyRecord[] = data?.runtimes || data?.lock?.runtimes || [];
    const actionLabel = (row: AnyRecord) => {
      const action = row.action;
      if (!action) return "导出项";
      if (action === "ok") return "已是当前";
      if (action === "switch") return "可切换";
      if (action === "install") return "需安装";
      if (action === "checksum-mismatch") return "校验和不一致";
      if (action === "missing-runtime") return "无此运行时族";
      return action;
    };
    const actionKind = (row: AnyRecord) =>
      row.action === "ok"
        ? "success"
        : row.action === "checksum-mismatch" || row.action === "missing-runtime"
          ? "error"
          : "warn";
    const checksumLabel = (row: AnyRecord) => {
      if (row.checksum === "match") return "匹配";
      if (row.checksum === "mismatch") return "不一致";
      if (row.checksum === "unknown") return "未知";
      if (row.checksum === "missing") return "缺失";
      return row.sha256 || row.sha512 ? "已记录" : "—";
    };
    const checksumText = (row: AnyRecord) => {
      const digest = row.sha256 || row.sha512;
      return digest ? `${digest.slice(0, 12)}…` : "";
    };

    return h(
      Modal,
      {
        title: "运行时锁文件",
        onClose,
        dismissible: !busy,
        wide: true,
        footer: h(
          "div",
          { style: { display: "flex", gap: "8px", flexWrap: "wrap" } },
          h(
            "button",
            {
              className: "dsh-env-btn",
              onClick: () => run("export"),
              disabled: busy,
            },
            "预览导出",
          ),
          h(
            "button",
            {
              className: "dsh-env-btn primary",
              onClick: () => run("export", { write: true }),
              disabled: busy,
            },
            "写入锁文件",
          ),
          h(
            "button",
            { className: "dsh-env-btn", onClick: () => run("verify"), disabled: busy },
            "校验",
          ),
          h(
            "button",
            { className: "dsh-env-btn", onClick: () => run("apply"), disabled: busy },
            "应用预览",
          ),
          h(
            "button",
            {
              className: "dsh-env-btn primary",
              onClick: () => run("apply", { apply: true, strict }),
              disabled: busy,
            },
            "应用并切换",
          ),
          h("button", { className: "dsh-env-btn", onClick: onClose, disabled: busy }, "关闭"),
        ),
      },
      h(
        "div",
        { className: "dsh-env-muted" },
        "锁文件记录精确版本、来源和高危校验和（SHA-256/SHA-512）。导出默认只预览，写入与切换需要显式操作；应用不会修改锁文件。",
      ),
      h(
        "div",
        { className: "dsh-env-toolbar", style: { marginTop: "8px" } },
        h("input", {
          className: "dsh-env-input",
          style: { flex: 1 },
          value: cwd,
          placeholder: "项目目录；留空使用宿主当前目录",
          "aria-label": t("runtime.lockfile.cwd"),
          onChange: (event: any) => setCwd(event.target.value),
          onKeyDown: (event: any) => {
            if (event.key === "Enter" && !busy) {
              event.preventDefault();
              void run("verify");
            }
          },
        }),
        h(
          "label",
          { className: "dsh-env-muted", style: { display: "flex", gap: "4px" } },
          h("input", {
            type: "checkbox",
            checked: strict,
            onChange: (event: any) => setStrict(event.target.checked),
          }),
          "严格校验",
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
                h("th", null, "运行时"),
                h("th", null, "版本"),
                h("th", null, "动作"),
                h("th", null, "校验和"),
                h("th", null, "来源"),
              ),
            ),
            h(
              "tbody",
              null,
              rows.map((row: AnyRecord, index: number) =>
                h(
                  "tr",
                  { key: `${row.id}:${row.version}:${index}` },
                  h("td", null, row.id),
                  h("td", null, row.version),
                  h("td", null, badge(actionLabel(row), actionKind(row))),
                  h(
                    "td",
                    null,
                    checksumLabel(row),
                    checksumText(row)
                      ? h("span", { className: "dsh-env-muted" }, ` ${checksumText(row)}`)
                      : null,
                  ),
                  h(
                    "td",
                    null,
                    row.sourceId || h("span", { className: "dsh-env-muted" }, "未记录"),
                  ),
                ),
              ),
            ),
          )
        : h(
            "div",
            { className: "dsh-env-empty" },
            busy ? "读取中…" : "点击“预览导出”或“校验”读取锁文件。",
          ),
      data?.warnings?.length
        ? h("div", { className: "dsh-env-banner" }, data.warnings.join("；"))
        : null,
      data?.applied?.length
        ? h(
            "div",
            { className: "dsh-env-muted" },
            `已应用：${data.applied
              .map((row: AnyRecord) => `${row.runtimeId} ${row.version}`)
              .join("、")}`,
          )
        : null,
      data?.skipped?.length
        ? h(
            "div",
            { className: "dsh-env-muted" },
            `跳过：${data.skipped
              .map((row: AnyRecord) => `${row.runtimeId} ${row.version}`)
              .join("、")}`,
          )
        : null,
      notice ? h("div", { className: "dsh-env-muted" }, notice) : null,
      error ? h("div", { className: "dsh-env-banner" }, error) : null,
    );
  }

  return { RuntimeLockfileModal };
}
