import type { AnyProps, AnyRecord, Ui } from "../types.js";
import { errorText } from "../types.js";
import {
  SOURCE_FORMAT_LABELS,
  SOURCE_FORMATS,
  createSignatureFields,
} from "./runtime-signature-fields.js";
import {
  buildSourceAddArgs,
  buildSourceImportArgs,
  exportUserSources,
  validateImportRow,
} from "./runtime-sources-io.js";
import { renderSourcesTable } from "./runtime-sources-table.js";

export { cleanSignatureKeys, signatureKeyCount } from "./runtime-signature-fields.js";

export function createRuntimeSources(ui: Ui) {
  const { h, badge, useCallback, useEffect, useState, callTool, icon, Modal, downloadText } = ui;
  const renderSignatureFields = createSignatureFields(ui);
  function RuntimeSourcesModal(props: AnyProps) {
    const { runtimeId, onClose } = props;
    const [rows, setRows] = useState<any[]>([]);
    const [form, setForm] = useState({
      id: "",
      url: "",
      format: "json",
      kind: "custom",
      checksumPolicy: "inherit",
      signature: undefined as AnyRecord | undefined,
      indexSignature: undefined as AnyRecord | undefined,
    });
    const [probes, setProbes] = useState<AnyRecord>({});
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [pendingRemove, setPendingRemove] = useState("");
    const [editing, setEditing] = useState("");
    const [importText, setImportText] = useState("");
    const [importing, setImporting] = useState(false);
    const locked = busy || importing;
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
      const withKeys = (spec: AnyRecord | undefined) =>
        spec
          ? {
              ...spec,
              format: spec.format ?? "raw",
              publicKeys: (Array.isArray(spec.publicKeys) ? spec.publicKeys : []).map(
                (key: AnyRecord) => ({
                  id: key?.id ?? "",
                  publicKey: key?.publicKey ?? "",
                  ...(key?.notAfter ? { notAfter: key.notAfter } : {}),
                  ...(key?.revoked === true ? { revoked: true } : {}),
                }),
              ),
            }
          : undefined;
      setForm({
        id: row.id,
        url: row.url,
        format: row.format || "json",
        kind: row.kind || "custom",
        checksumPolicy: row.checksumPolicy || "inherit",
        signature: withKeys(row.signature),
        indexSignature: withKeys(row.indexSignature),
      });
      setEditing(row.id);
      setPendingRemove("");
      setError("");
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
        await callTool("source_add", buildSourceAddArgs(runtimeId, form));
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
          setForm({
            id: "",
            url: "",
            format: "json",
            kind: "custom",
            checksumPolicy: "inherit",
            signature: undefined,
            indexSignature: undefined,
          });
        }
        await load();
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setBusy(false);
      }
    };
    const exportSources = () => {
      const exported = exportUserSources(rows);
      if (!exported) {
        setNotice("没有可导出的用户源。");
        return;
      }
      downloadText(`${runtimeId}-sources.json`, exported.text);
      setNotice(`已导出 ${exported.count} 个用户源`);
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
        const checked = validateImportRow(raw);
        if ("error" in checked) {
          failed.push(checked.error);
          continue;
        }
        const { id } = checked;
        if (rows.some((row: AnyRecord) => row.builtin && row.id === id)) {
          skipped.push(id);
          continue;
        }
        try {
          await callTool("source_add", buildSourceImportArgs(runtimeId, raw));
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
        dismissible: !locked,
        wide: true,
        footer: h(
          "button",
          { className: "dsh-env-btn", onClick: onClose, disabled: busy || importing },
          "关闭",
        ),
      },
      h(
        "div",
        { className: "dsh-env-muted" },
        "内置源只读；同 id 再保存会覆盖用户源。探测只发 HTTP 请求，不写磁盘。",
      ),
      renderSourcesTable({
        h,
        badge,
        rows,
        probes,
        locked,
        pendingRemove,
        setPendingRemove,
        test,
        edit,
        remove,
      }),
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
          SOURCE_FORMATS.map((value) =>
            h("option", { key: value, value }, SOURCE_FORMAT_LABELS[value] ?? value),
          ),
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
        { className: "dsh-env-field" },
        h("label", null, "校验策略"),
        h(
          "select",
          {
            className: "dsh-env-input",
            value: form.checksumPolicy,
            onChange: (event: any) =>
              setForm((current: any) => ({ ...current, checksumPolicy: event.target.value })),
          },
          [
            ["inherit", "inherit · 跟随服务配置"],
            ["warn", "warn · 缺失哈希只告警"],
            ["require", "require · 缺失哈希拒绝安装"],
            ["off", "off · 不校验"],
          ].map(([value, label]) => h("option", { key: value, value }, label)),
        ),
      ),
      renderSignatureFields(
        form,
        setForm,
        "signature",
        "归档签名",
        "配置后每个归档都必须验签；{url} 会替换为归档完整地址，例如 {url}.sig。",
      ),
      renderSignatureFields(
        form,
        setForm,
        "indexSignature",
        "索引签名",
        "配置后每个索引响应都必须验签；manifest 还校验有效期与单调序号，拒绝旧清单重放。",
        true,
      ),
      h(
        "div",
        { className: "dsh-env-toolbar" },
        h(
          "button",
          { className: "dsh-env-btn primary", onClick: save, disabled: locked },
          editing ? "保存修改" : "保存源",
        ),
        editing
          ? h(
              "button",
              {
                className: "dsh-env-btn ghost",
                onClick: () => {
                  setEditing("");
                  setForm({
                    id: "",
                    url: "",
                    format: "json",
                    kind: "custom",
                    checksumPolicy: "inherit",
                    signature: undefined,
                    indexSignature: undefined,
                  });
                },
                disabled: locked,
              },
              "取消编辑",
            )
          : null,
        h(
          "button",
          { className: "dsh-env-btn ghost", onClick: () => test(undefined), disabled: locked },
          "探测全部",
        ),
        h(
          "button",
          { className: "dsh-env-btn ghost", onClick: exportSources, disabled: locked },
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
