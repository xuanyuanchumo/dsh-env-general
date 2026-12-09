import type { AnyProps, AnyRecord, Ui } from "../types.js";
import { errorText } from "../types.js";

export function createRuntimeSources(ui: Ui) {
  const { h, useCallback, useEffect, useState, callTool, icon, badge, Modal, downloadText } = ui;

  function RuntimeSourcesModal(props: AnyProps) {
    const { runtimeId, onClose } = props;
    const [rows, setRows] = useState<any[]>([]);
    const [form, setForm] = useState({ id: "", url: "", format: "json", kind: "custom" });
    const [probes, setProbes] = useState<AnyRecord>({});
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [pendingRemove, setPendingRemove] = useState("");
    const [editing, setEditing] = useState("");
    const [importText, setImportText] = useState("");
    const [importing, setImporting] = useState(false);
    const load = useCallback(async () => {
      try {
        const data = await callTool("source_list", { runtimeId });
        setRows(Array.isArray(data?.sources) ? data.sources : []);
      } catch (reason) {
        setError(errorText(reason));
      }
    }, [runtimeId]);
    useEffect(() => {
      load();
    }, [load]);
    const edit = (row: AnyRecord) => {
      setForm({
        id: row.id,
        url: row.url,
        format: row.format || "json",
        kind: row.kind || "custom",
      });
      setEditing(row.id);
      setPendingRemove("");
      setNotice(`正在编辑 ${row.id}；修改后保存会覆盖该用户源。`);
    };
    const save = async () => {
      if (!form.id.trim() || !form.url.trim()) {
        setError("源 id 与 URL 都不能为空");
        return;
      }
      setBusy(true);
      setError("");
      try {
        await callTool("source_add", {
          runtimeId,
          id: form.id.trim(),
          url: form.url.trim(),
          format: form.format,
          kind: form.kind,
        });
        setNotice(`${editing ? "已更新" : "已保存"}版本源 ${form.id.trim()}`);
        setEditing("");
        await load();
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setBusy(false);
      }
    };
    const test = async (sourceId?: string) => {
      setBusy(true);
      setError("");
      try {
        const result = await callTool("source_test", { runtimeId, sourceId });
        const next: AnyRecord = {};
        for (const row of result?.probes || []) next[row.id] = row;
        setProbes((current: any) => ({ ...current, ...next }));
        setNotice("已探测版本源");
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setBusy(false);
      }
    };
    const remove = async (sourceId: string) => {
      setBusy(true);
      setError("");
      try {
        await callTool("source_remove", { runtimeId, sourceId });
        setNotice(`已删除版本源 ${sourceId}`);
        setPendingRemove("");
        if (editing === sourceId) {
          setEditing("");
          setForm({ id: "", url: "", format: "json", kind: "custom" });
        }
        await load();
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setBusy(false);
      }
    };
    const exportSources = () => {
      const userRows = rows.filter((row: AnyRecord) => !row.builtin);
      if (!userRows.length) {
        setNotice("没有可导出的用户源。");
        return;
      }
      downloadText(
        `${runtimeId}-sources.json`,
        `${JSON.stringify(
          userRows.map(({ id, url, format, kind }) => ({ id, url, format, kind })),
          null,
          2,
        )}\n`,
      );
      setNotice(`已导出 ${userRows.length} 个用户源`);
    };
    const importSources = async () => {
      let parsed;
      try {
        parsed = JSON.parse(importText);
      } catch (reason) {
        setError(`JSON 解析失败：${errorText(reason)}`);
        return;
      }
      const list = Array.isArray(parsed) ? parsed : parsed?.sources;
      if (!Array.isArray(list) || list.length === 0) {
        setError("导入内容需要一个非空的数组，或 { sources: [...] }");
        return;
      }
      setImporting(true);
      setError("");
      const skipped = [];
      const failed = [];
      let saved = 0;
      for (const raw of list) {
        const id = String(raw?.id ?? "").trim();
        const url = String(raw?.url ?? "").trim();
        if (!id || !url) {
          failed.push("缺少 id 或 url");
          continue;
        }
        if (rows.some((row: AnyRecord) => row.builtin && row.id === id)) {
          skipped.push(id);
          continue;
        }
        try {
          await callTool("source_add", {
            runtimeId,
            id,
            url,
            format: String(raw?.format ?? "json"),
            kind: String(raw?.kind ?? "custom"),
          });
          saved += 1;
        } catch (reason) {
          failed.push(`${id}: ${errorText(reason)}`);
        }
      }
      setImporting(false);
      await load();
      const notes = [`已导入 ${saved} 个源`];
      if (skipped.length) notes.push(`跳过内置 id：${skipped.join("、")}`);
      if (failed.length) notes.push(`失败：${failed.join("；")}`);
      if (saved > 0) setNotice(notes.join("；"));
      else setError(notes.join("；"));
    };
    return h(
      Modal,
      {
        title: `${runtimeId} 版本源`,
        onClose,
        wide: true,
        footer: h("button", { className: "dsh-env-btn", onClick: onClose }, "关闭"),
      },
      h(
        "div",
        { className: "dsh-env-muted" },
        "内置源只读；同 id 再保存会覆盖用户源。探测只发 HTTP 请求，不写磁盘。",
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
                h("th", null, "id"),
                h("th", null, "格式"),
                h("th", null, "URL"),
                h("th", null, "探测"),
                h("th", null, ""),
              ),
            ),
            h(
              "tbody",
              null,
              rows.map((row: AnyRecord) =>
                h(
                  "tr",
                  { key: row.id },
                  h("td", null, row.id, row.builtin ? badge("内置", "path") : null),
                  h("td", null, row.format || "json"),
                  h("td", { style: { wordBreak: "break-all" } }, row.url),
                  h(
                    "td",
                    null,
                    probes[row.id]
                      ? probes[row.id].ok
                        ? `${probes[row.id].count} 条`
                        : probes[row.id].error || "失败"
                      : row.health
                        ? h(
                            "span",
                            {
                              className: `dsh-env-badge ${row.health.ok ? "path" : "warn"}`,
                              title:
                                row.health.error ||
                                `最近探测 ${new Date(row.health.at).toLocaleString()}`,
                            },
                            row.health.ok ? "正常" : row.health.stale ? "缓存" : "失败",
                          )
                        : h(
                            "button",
                            {
                              className: "dsh-env-link",
                              onClick: () => test(row.id),
                              disabled: busy,
                            },
                            "测试",
                          ),
                  ),
                  h(
                    "td",
                    null,
                    row.builtin
                      ? h("span", { className: "dsh-env-muted" }, "Config")
                      : h(
                          "div",
                          { style: { display: "flex", gap: "4px", flexWrap: "wrap" } },
                          pendingRemove === row.id
                            ? [
                                h(
                                  "button",
                                  {
                                    className: "dsh-env-btn ghost danger",
                                    key: "confirm",
                                    onClick: () => remove(row.id),
                                    disabled: busy,
                                  },
                                  "确认删除",
                                ),
                                h(
                                  "button",
                                  {
                                    className: "dsh-env-btn ghost",
                                    key: "cancel",
                                    onClick: () => setPendingRemove(""),
                                    disabled: busy,
                                  },
                                  "取消",
                                ),
                              ]
                            : [
                                h(
                                  "button",
                                  {
                                    className: "dsh-env-btn ghost",
                                    key: "edit",
                                    onClick: () => edit(row),
                                    disabled: busy,
                                  },
                                  "编辑",
                                ),
                                h(
                                  "button",
                                  {
                                    className: "dsh-env-btn ghost danger",
                                    key: "delete",
                                    onClick: () => setPendingRemove(row.id),
                                    disabled: busy,
                                  },
                                  "删除",
                                ),
                              ],
                        ),
                  ),
                ),
              ),
            ),
          )
        : h("div", { className: "dsh-env-empty" }, "暂无版本源。"),
      h(
        "div",
        { className: "dsh-env-section-title", style: { marginTop: "12px" } },
        editing ? `编辑用户源 ${editing}` : "新增或覆盖用户源",
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "源 id"),
        h("input", {
          className: "dsh-env-input",
          value: form.id,
          onChange: (event: any) =>
            setForm((current: any) => ({ ...current, id: event.target.value })),
          placeholder: "例如 mirror",
        }),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "URL"),
        h("input", {
          className: "dsh-env-input",
          value: form.url,
          onChange: (event: any) =>
            setForm((current: any) => ({ ...current, url: event.target.value })),
          placeholder: "https://example.test/index.json",
        }),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "格式"),
        h(
          "select",
          {
            className: "dsh-env-input",
            value: form.format,
            onChange: (event: any) =>
              setForm((current: any) => ({ ...current, format: event.target.value })),
          },
          ["json", "node", "go", "text"].map((value) => h("option", { key: value, value }, value)),
        ),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "类型"),
        h(
          "select",
          {
            className: "dsh-env-input",
            value: form.kind,
            onChange: (event: any) =>
              setForm((current: any) => ({ ...current, kind: event.target.value })),
          },
          ["custom", "mirror", "official"].map((value) =>
            h("option", { key: value, value }, value),
          ),
        ),
      ),
      h(
        "div",
        { className: "dsh-env-toolbar" },
        h(
          "button",
          { className: "dsh-env-btn primary", onClick: save, disabled: busy },
          editing ? "保存修改" : "保存源",
        ),
        editing
          ? h(
              "button",
              {
                className: "dsh-env-btn ghost",
                onClick: () => {
                  setEditing("");
                  setForm({ id: "", url: "", format: "json", kind: "custom" });
                },
                disabled: busy,
              },
              "取消编辑",
            )
          : null,
        h(
          "button",
          { className: "dsh-env-btn ghost", onClick: () => test(undefined), disabled: busy },
          "探测全部",
        ),
        h(
          "button",
          { className: "dsh-env-btn ghost", onClick: exportSources, disabled: busy },
          icon("download", 12),
          "导出用户源",
        ),
      ),
      h("div", { className: "dsh-env-section-title", style: { marginTop: "12px" } }, "导入用户源"),
      h("textarea", {
        className: "dsh-env-input",
        rows: 4,
        value: importText,
        placeholder: '[{"id":"mirror","url":"https://...","format":"json","kind":"mirror"}]',
        onChange: (event: any) => setImportText(event.target.value),
      }),
      h(
        "div",
        { className: "dsh-env-toolbar", style: { marginTop: "6px" } },
        h(
          "button",
          {
            className: "dsh-env-btn ghost",
            onClick: importSources,
            disabled: importing || !importText.trim(),
          },
          importing ? h("span", { className: "dsh-env-spin" }) : null,
          "执行导入",
        ),
        h("span", { className: "dsh-env-muted" }, "内置 id 自动跳过，其余按 id 覆盖保存。"),
      ),
      notice ? h("div", { className: "dsh-env-muted" }, notice) : null,
      error ? h("div", { className: "dsh-env-banner" }, error) : null,
    );
  }

  return { RuntimeSourcesModal };
}
