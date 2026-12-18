import type { PathData } from "../contracts.js";
import type { AnyProps, Ui } from "../types.js";
import { errorText } from "../types.js";

type PathConfigPatch = {
  sources?: string[];
  addRoot?: string;
  removeRoot?: string;
  verify?: boolean;
};

export function createPathPanel(ui: Ui) {
  const {
    React,
    h,
    useCallback,
    useEffect,
    useState,
    request,
    callTool,
    icon,
    badge,
    scopeLabelOf,
    ConfirmModal,
    ACCENT,
    t,
  } = ui;
  const PATH_SOURCE_LABELS: Record<string, string> = {
    process: "进程",
    user: "用户",
    sys: "系统",
    manual: "手动",
  };

  function PathPanel(props: AnyProps) {
    const { scope, scopeReadOnly, notify, onChanged, refreshToken } = props;
    const [data, setData] = useState<PathData | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [root, setRoot] = useState("");
    const [pending, setPending] = useState<{
      runtimeId: string;
      dir: string;
      version?: string;
    } | null>(null);
    const sequence = React.useRef(0);
    const active = React.useRef<AbortController | null>(null);
    const loadedScope = React.useRef(scope);
    const load = useCallback(async () => {
      const id = ++sequence.current;
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      setBusy(true);
      setError("");
      try {
        const next = await request<PathData>(
          `api/dsh-env/paths?scope=${encodeURIComponent(scope)}`,
          { signal: controller.signal },
        );
        if (id === sequence.current) setData(next);
      } catch (reason) {
        if (!controller.signal.aborted && id === sequence.current) setError(errorText(reason));
      } finally {
        if (active.current === controller) active.current = null;
        if (id === sequence.current) setBusy(false);
      }
    }, [scope]);
    useEffect(() => {
      if (loadedScope.current !== scope) {
        loadedScope.current = scope;
        setData(null);
        setError("");
        setNotice("");
        setRoot("");
        setPending(null);
      }
      load();
      return () => {
        sequence.current += 1;
        active.current?.abort();
      };
      // A plan apply or top-bar refresh bumps the token; reload so PATH does
      // not keep a pre-apply snapshot.
    }, [load, refreshToken, scope]);
    const settings = data?.settings || { sources: ["process", "user"], roots: [], verify: true };
    const segments = data?.segments || [];
    const conflicts = data?.conflicts || [];
    const summary = data?.summary || null;
    const warnings = data?.warnings || [];

    const save = async (patch: PathConfigPatch, message: string) => {
      setBusy(true);
      setError("");
      try {
        const saved = await callTool("runtime_path_config", patch);
        setNotice(message);
        setData((current: PathData | null) => ({ ...current, settings: saved.settings }));
        await load();
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setBusy(false);
      }
    };
    const toggleSource = (source: string, on: boolean) => {
      const next = (settings.sources || []).filter((row: string) => row !== source);
      if (on) next.push(source);
      if (next.length === 0) {
        setError("至少保留一个 PATH 来源");
        return;
      }
      save(
        { sources: next },
        `探测来源已更新：${next.map((row: string) => PATH_SOURCE_LABELS[row] || row).join("、")}`,
      );
    };
    const addRoot = async () => {
      if (!root.trim()) return;
      setBusy(true);
      setError("");
      try {
        await callTool("runtime_path_config", { addRoot: root.trim() });
        setRoot("");
        setNotice(`已加入手动目录 ${root.trim()}`);
        await load();
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setBusy(false);
      }
    };
    const copyPath = async () => {
      const dirs = segments.map((row) => row.dir).filter(Boolean);
      if (!dirs.length) return;
      try {
        await navigator.clipboard.writeText(dirs.join(data?.platform === "win32" ? ";" : ":"));
        setNotice(`已复制 ${dirs.length} 段探测 PATH`);
      } catch {
        setError("当前浏览器不允许写入剪贴板");
      }
    };
    const switchTo = async () => {
      if (!pending || scopeReadOnly) return;
      setBusy(true);
      setError("");
      try {
        const result = await callTool("runtime_use_path", {
          runtimeId: pending.runtimeId,
          dir: pending.dir,
          scope,
        });
        const detail = result?.warnings?.length ? `（${result.warnings[0]}）` : "";
        notify(`已切到 ${pending.runtimeId} ${pending.version || pending.dir}${detail}`);
        setPending(null);
        await load();
        onChanged?.();
      } catch (reason) {
        setError(errorText(reason));
        setPending(null);
      } finally {
        setBusy(false);
      }
    };

    return h(
      React.Fragment,
      null,
      h(
        "div",
        { className: "dsh-env-toolbar" },
        h(
          "span",
          { className: "dsh-env-muted" },
          `读取来源（可手动勾选）· 写入作用域 ${scopeLabelOf(scope)}`,
        ),
        h("span", { style: { flex: 1 } }),
        busy ? h("span", { className: "dsh-env-spin", style: { color: ACCENT } }) : null,
        h(
          "button",
          { className: "dsh-env-btn", onClick: load, disabled: busy },
          icon("refresh", 13),
          "重新探测",
        ),
      ),
      h(
        "div",
        { className: "dsh-env-toolbar" },
        ["process", "user", "sys"].map((source: string) =>
          h(
            "label",
            { key: source, className: "dsh-env-check" },
            h("input", {
              type: "checkbox",
              checked: (settings.sources || []).includes(source),
              disabled: busy,
              onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
                toggleSource(source, event.target.checked),
            }),
            PATH_SOURCE_LABELS[source],
            "PATH",
          ),
        ),
        h(
          "label",
          { className: "dsh-env-check" },
          h("input", {
            type: "checkbox",
            checked: settings.verify !== false,
            disabled: busy,
            onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
              save(
                { verify: event.target.checked },
                event.target.checked ? "已开启版本校验" : "已关闭版本校验",
              ),
          }),
          "执行 --version 校验",
        ),
      ),
      h(
        "div",
        { className: "dsh-env-toolbar" },
        h("input", {
          className: "dsh-env-input grow",
          placeholder: "手动加入目录，例如 D:\\sdk\\nodejs\\v24.11.0",
          value: root,
          disabled: busy,
          onChange: (event: React.ChangeEvent<HTMLInputElement>) => setRoot(event.target.value),
          onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
            if (event.key === "Enter") addRoot();
          },
        }),
        h(
          "button",
          { className: "dsh-env-btn", onClick: addRoot, disabled: busy || !root.trim() },
          icon("plus", 13),
          "加入",
        ),
      ),
      (settings.roots || []).length > 0
        ? h(
            "div",
            { className: "dsh-env-chips", style: { marginBottom: "10px" } },
            (settings.roots || []).map((item: string) =>
              h(
                "span",
                { key: item, className: "dsh-env-chip active", title: item },
                item,
                h(
                  "button",
                  {
                    className: "dsh-env-link",
                    style: { marginLeft: "6px" },
                    disabled: busy,
                    onClick: () => save({ removeRoot: item }, `已移除 ${item}`),
                  },
                  "×",
                ),
              ),
            ),
          )
        : null,
      summary
        ? h(
            "div",
            { className: "dsh-env-toolbar" },
            badge(`共 ${summary.segments} 段`, ""),
            summary.missing ? badge(`缺失 ${summary.missing}`, "warn") : null,
            summary.duplicates ? badge(`重复 ${summary.duplicates}`, "warn") : null,
            summary.runtimes ? badge(`命中 ${summary.runtimes} 个运行时`, "success") : null,
            summary.shadowed ? badge(`被遮蔽 ${summary.shadowed}`, "error") : null,
            conflicts.length ? badge(`冲突 ${conflicts.length}`, "warn") : null,
            h("span", { style: { flex: 1 } }),
            h(
              "button",
              {
                className: "dsh-env-btn ghost",
                onClick: copyPath,
                disabled: !segments.length,
                title: "复制当前探测到的 PATH 段",
              },
              icon("copy", 12),
              "复制 PATH",
            ),
          )
        : null,
      error ? h("div", { className: "dsh-env-banner" }, error) : null,
      notice
        ? h("div", { className: "dsh-env-banner info", style: { marginBottom: "10px" } }, notice)
        : null,
      conflicts.length
        ? h(
            "div",
            { style: { marginBottom: "10px" } },
            conflicts.map((row) =>
              h(
                "div",
                { key: row.runtimeId + row.segments.join(","), className: "dsh-env-diag" },
                h("span", { className: "dsh-env-diag-dot warning" }),
                h(
                  "div",
                  { className: "dsh-env-diag-body" },
                  h("div", { className: "dsh-env-diag-msg" }, row.message),
                  h(
                    "div",
                    { className: "dsh-env-diag-meta" },
                    row.autoFixable
                      ? badge("首位已是最新版本", "success")
                      : badge("存在更高版本，可手动切换", "warn"),
                  ),
                ),
              ),
            ),
          )
        : null,
      !data && !error ? h("div", { className: "dsh-env-muted" }, "正在读取 PATH…") : null,
      data && segments.length === 0
        ? h(
            "div",
            { className: "dsh-env-empty" },
            "没有读到 PATH 分段。请勾选至少一个来源，或手动加入目录。",
          )
        : null,
      segments.length
        ? h(
            "table",
            { className: "dsh-env-table" },
            h(
              "thead",
              null,
              h(
                "tr",
                null,
                h("th", null, "#"),
                h("th", null, "来源"),
                h("th", null, "目录"),
                h("th", null, "状态"),
                h("th", null, "运行时命中"),
                h("th", null, "操作"),
              ),
            ),
            h(
              "tbody",
              null,
              segments.map((row) =>
                h(
                  "tr",
                  { key: `${row.source}-${row.index}-${row.dir}` },
                  h("td", { className: "dsh-env-muted" }, String(row.index + 1)),
                  h(
                    "td",
                    null,
                    PATH_SOURCE_LABELS[String(row.source)] || row.source,
                    row.managedBy
                      ? h("span", { style: { marginLeft: "5px" } }, badge("插件", "path"))
                      : null,
                  ),
                  h("td", { className: "dsh-env-value", title: row.dir }, row.dir),
                  h(
                    "td",
                    null,
                    row.duplicate
                      ? badge("重复", "warn")
                      : (row.sharedWith || []).length > 0
                        ? badge(
                            "同 " +
                              (row.sharedWith || [])
                                .map((id: string) => PATH_SOURCE_LABELS[id] || id)
                                .join("/") +
                              " 段",
                            "path",
                          )
                        : !row.exists
                          ? badge("缺失", "error")
                          : !row.isDirectory
                            ? badge("非目录", "error")
                            : badge("就绪", "success"),
                  ),
                  h(
                    "td",
                    null,
                    row.hits.length === 0
                      ? h(
                          "span",
                          { className: "dsh-env-muted" },
                          (row.sharedWith || []).length > 0 ? "已在前段探测" : "—",
                        )
                      : h(
                          "div",
                          { className: "dsh-env-chips" },
                          row.hits.map((hit) =>
                            h(
                              "span",
                              {
                                key: hit.runtimeId,
                                className: "dsh-env-chip" + (hit.shadowed ? "" : " active"),
                                title:
                                  hit.error ||
                                  (hit.verified ? "版本来自可执行文件" : "版本来自目录名"),
                              },
                              `${hit.runtimeId} ${hit.version || "未知"}`,
                              hit.shadowed
                                ? h(
                                    "span",
                                    { style: { marginLeft: "5px" } },
                                    badge("被遮蔽", "warn"),
                                  )
                                : null,
                            ),
                          ),
                        ),
                  ),
                  h(
                    "td",
                    null,
                    h(
                      "div",
                      { className: "dsh-env-row-actions" },
                      row.hits
                        .filter((hit) => !hit.shadowed)
                        .map((hit) =>
                          h(
                            "button",
                            {
                              key: hit.runtimeId,
                              className: "dsh-env-btn ghost",
                              disabled: busy || scopeReadOnly || !row.exists,
                              title: scopeReadOnly
                                ? t("path.readOnly")
                                : `把 ${hit.runtimeId} 切到此目录`,
                              onClick: () =>
                                setPending({
                                  runtimeId: hit.runtimeId,
                                  dir: row.dir,
                                  version: hit.version,
                                }),
                            },
                            "设为当前",
                          ),
                        ),
                      row.hits.length === 0
                        ? h("span", { className: "dsh-env-muted" }, "无")
                        : row.hits.every((hit) => hit.shadowed)
                          ? h("span", { className: "dsh-env-muted" }, t("path.shadowedOnly"))
                          : null,
                    ),
                  ),
                ),
              ),
            ),
          )
        : null,
      warnings.length
        ? h(
            "div",
            { className: "dsh-env-banner", style: { marginTop: "10px" } },
            warnings.slice(0, 6).map((line: string) => h("div", { key: line }, line)),
          )
        : null,
      h(
        "div",
        { className: "dsh-env-muted", style: { marginTop: "10px", lineHeight: 1.7 } },
        "探测只读；切换会改写所选作用域的 PATH 与运行时 home 变量，写入后立即读回校验，失败自动回滚。",
      ),
      pending
        ? h(ConfirmModal, {
            title: `切换到 ${pending.runtimeId} ${pending.version || pending.dir}`,
            message: `将把 ${pending.dir} 放到 ${scopeLabelOf(scope)} 作用域 PATH 的首位，并写入对应的 home 变量。写入后会读回校验并运行一次版本检查，失败会自动回滚到操作前的快照。`,
            confirmLabel: "切换并校验",
            onClose: () => setPending(null),
            onConfirm: switchTo,
          })
        : null,
    );
  }

  return { PathPanel };
}
