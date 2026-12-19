import type { AnyProps, AnyRecord, Ui } from "../types.js";
import { errorText } from "../types.js";

const SOURCE_FORMATS = [
  "json",
  "node",
  "go",
  "npm",
  "maven",
  "gradle",
  "adoptium",
  "python",
  "text",
  "github",
  "html",
] as const;

/** Human labels for the server-side SourceFormat union. */
const SOURCE_FORMAT_LABELS: Record<string, string> = {
  json: "json · 通用数组",
  node: "node · Node 官方",
  go: "go · Go 官方",
  npm: "npm · registry",
  maven: "maven · metadata",
  gradle: "gradle · services",
  adoptium: "adoptium · API",
  python: "python · python-build-standalone",
  text: "text · 文本清单",
  github: "github · Releases",
  html: "html · 页面链接",
};

/** Normalize keyring rows for the flat tool parameters; drop empty keys. */
export function cleanSignatureKeys(value: unknown): AnyRecord[] {
  return (Array.isArray(value) ? value : [])
    .map((key: AnyRecord) => ({
      ...(String(key?.id ?? "").trim() ? { id: String(key.id).trim() } : {}),
      publicKey: String(key?.publicKey ?? "").trim(),
      ...(String(key?.notAfter ?? "").trim() ? { notAfter: String(key.notAfter).trim() } : {}),
      ...(key?.revoked === true ? { revoked: true } : {}),
    }))
    .filter((key: AnyRecord) => key.publicKey);
}

/** Active trusted keys of one signature spec: the primary plus unrevoked rows. */
export function signatureKeyCount(spec: AnyRecord | undefined): number {
  if (!spec) return 0;
  const rows = Array.isArray(spec.publicKeys) ? spec.publicKeys : [];
  return (
    (String(spec.publicKey ?? "").trim() ? 1 : 0) +
    rows.filter((key: AnyRecord) => key?.revoked !== true).length
  );
}

export function createRuntimeSources(ui: Ui) {
  const { h, useCallback, useEffect, useState, callTool, icon, badge, Modal, downloadText } = ui;

  function renderSignatureFields(
    form: AnyRecord,
    setForm: any,
    field: "signature" | "indexSignature",
    title: string,
    hint: string,
    allowManifest = false,
  ) {
    const update = (patch: AnyRecord) => {
      setForm((current: AnyRecord) => {
        const existing = current[field] ?? {};
        const signature = {
          algorithm: existing.algorithm ?? "ed25519-sha256",
          publicKey: existing.publicKey ?? "",
          url: existing.url ?? "",
          format: existing.format ?? "raw",
          ...(existing.publicKeys ? { publicKeys: existing.publicKeys } : {}),
          ...(existing.maxValidityMs !== undefined
            ? { maxValidityMs: existing.maxValidityMs }
            : {}),
          ...(existing.revokedKeyIds ? { revokedKeyIds: existing.revokedKeyIds } : {}),
          ...(existing.threshold !== undefined ? { threshold: existing.threshold } : {}),
          ...(existing.gpgKeyring ? { gpgKeyring: existing.gpgKeyring } : {}),
          ...(existing.gpgHome ? { gpgHome: existing.gpgHome } : {}),
          ...patch,
        };
        const hasKeyRows = Array.isArray(signature.publicKeys) && signature.publicKeys.length > 0;
        // Keep the signature object once any meaningful field is set, including
        // an explicit manifest format, validity cap, threshold, revocation list
        // or GPG trust root, so the dependent inputs stay visible while the user
        // is still filling in the key and URL.
        const meaningful =
          String(signature.publicKey).trim() ||
          String(signature.url).trim() ||
          hasKeyRows ||
          signature.format === "manifest" ||
          signature.maxValidityMs !== undefined ||
          signature.threshold !== undefined ||
          (Array.isArray(signature.revokedKeyIds) && signature.revokedKeyIds.length > 0) ||
          String(signature.gpgKeyring ?? "").trim() !== "";
        return {
          ...current,
          [field]: meaningful ? signature : undefined,
        };
      });
    };
    const keys: AnyRecord[] = Array.isArray(form[field]?.publicKeys) ? form[field].publicKeys : [];
    const setKeys = (next: AnyRecord[]) => update({ publicKeys: next });
    return h(
      "div",
      { style: { display: "grid", gap: "8px" } },
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, `${title}公钥（可选）`),
        h("textarea", {
          className: "dsh-env-input",
          rows: 2,
          value: form[field]?.publicKey ?? "",
          placeholder: "PEM SPKI 或 base64 原始 32 字节公钥",
          onChange: (event: any) => update({ publicKey: event.target.value }),
        }),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, `${title}附加公钥（轮换，可选）`),
        keys.map((key: AnyRecord, index: number) =>
          h(
            "div",
            { key: index, style: { display: "grid", gap: "4px", marginBottom: "6px" } },
            h(
              "div",
              { style: { display: "flex", gap: "4px" } },
              h("input", {
                className: "dsh-env-input",
                value: key.id ?? "",
                placeholder: "密钥 id（可选，如 2026-a）",
                onChange: (event: any) =>
                  setKeys(
                    keys.map((row: AnyRecord, i: number) =>
                      i === index ? { ...row, id: event.target.value } : row,
                    ),
                  ),
              }),
              h(
                "button",
                {
                  className: "dsh-env-btn ghost danger",
                  onClick: () => setKeys(keys.filter((_: AnyRecord, i: number) => i !== index)),
                },
                "移除",
              ),
            ),
            h("textarea", {
              className: "dsh-env-input",
              rows: 2,
              value: key.publicKey ?? "",
              placeholder: "PEM SPKI 或 base64 原始 32 字节公钥",
              onChange: (event: any) =>
                setKeys(
                  keys.map((row: AnyRecord, i: number) =>
                    i === index ? { ...row, publicKey: event.target.value } : row,
                  ),
                ),
            }),
            h(
              "div",
              { style: { display: "flex", gap: "8px", alignItems: "center" } },
              h(
                "label",
                {
                  style: {
                    display: "flex",
                    gap: "4px",
                    alignItems: "center",
                    whiteSpace: "nowrap",
                  },
                },
                h("input", {
                  type: "checkbox",
                  checked: key.revoked === true,
                  onChange: (event: any) =>
                    setKeys(
                      keys.map((row: AnyRecord, i: number) =>
                        i === index ? { ...row, revoked: event.target.checked } : row,
                      ),
                    ),
                }),
                "已吊销",
              ),
              h("input", {
                className: "dsh-env-input",
                value: key.notAfter ?? "",
                placeholder: "失效时间 ISO（可选，如 2027-01-01T00:00:00.000Z）",
                onChange: (event: any) =>
                  setKeys(
                    keys.map((row: AnyRecord, i: number) =>
                      i === index ? { ...row, notAfter: event.target.value } : row,
                    ),
                  ),
              }),
            ),
          ),
        ),
        h(
          "button",
          {
            className: "dsh-env-btn ghost",
            onClick: () => setKeys([...keys, { id: "", publicKey: "" }]),
          },
          "添加公钥",
        ),
        h(
          "span",
          { className: "dsh-env-muted" },
          "任一未吊销且未过期的公钥验签通过即可；含主公钥最多 8 把。",
        ),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, `${title}地址模板（可选）`),
        h("input", {
          className: "dsh-env-input",
          value: form[field]?.url ?? "",
          placeholder: "{url}.sig",
          onChange: (event: any) => update({ url: event.target.value }),
        }),
        h("span", { className: "dsh-env-muted" }, hint),
      ),
      allowManifest
        ? h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "索引签名格式"),
            h(
              "select",
              {
                className: "dsh-env-input",
                value: form[field]?.format ?? "raw",
                onChange: (event: any) => {
                  const format = event.target.value;
                  // Leaving manifest clears the validity cap so a raw signature
                  // never carries a manifest-only field into source_add.
                  update(format === "manifest" ? { format } : { format, maxValidityMs: undefined });
                },
              },
              [
                ["raw", "raw · 64 字节签名（默认）"],
                ["manifest", "manifest · JSON 清单（时效 + 单调序号）"],
              ].map(([value, label]) => h("option", { key: value, value }, label)),
            ),
          )
        : null,
      allowManifest && (form[field]?.format ?? "raw") === "manifest"
        ? h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "清单最长有效期（天，默认 30，0 为不限）"),
            h("input", {
              className: "dsh-env-input",
              type: "number",
              min: 0,
              step: 1,
              value:
                form[field]?.maxValidityMs !== undefined
                  ? String(form[field].maxValidityMs / 86_400_000)
                  : "",
              placeholder: "30",
              onChange: (event: any) => {
                const text = String(event.target.value ?? "").trim();
                if (!text) {
                  update({ maxValidityMs: undefined });
                  return;
                }
                const days = Number(text);
                update({
                  maxValidityMs:
                    Number.isFinite(days) && days >= 0 ? Math.round(days * 86_400_000) : undefined,
                });
              },
            }),
            h(
              "span",
              { className: "dsh-env-muted" },
              "限制签发窗口 expiresAt - issuedAt；超过上限的清单会被拒绝。",
            ),
          )
        : null,
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, `${title}阈值（M-of-N，1-8，默认 1）`),
        h("input", {
          className: "dsh-env-input",
          type: "number",
          min: 1,
          max: 8,
          step: 1,
          value: form[field]?.threshold !== undefined ? String(form[field].threshold) : "",
          placeholder: "1",
          onChange: (event: any) => {
            const text = String(event.target.value ?? "").trim();
            if (!text) {
              update({ threshold: undefined });
              return;
            }
            const count = Number(text);
            update({
              threshold: Number.isInteger(count) && count >= 1 && count <= 8 ? count : undefined,
            });
          },
        }),
        h(
          "span",
          { className: "dsh-env-muted" },
          "大于 1 时需多把不同活跃钥共同验签（仅 raw Ed25519）；清单与 GPG 保持单签。",
        ),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, `${title}吊销列表（密钥 id，逗号分隔）`),
        h("input", {
          className: "dsh-env-input",
          value: (form[field]?.revokedKeyIds ?? []).join(", "),
          placeholder: "2025-a, 2025-b",
          onChange: (event: any) => {
            const rows = String(event.target.value ?? "")
              .split(",")
              .map((item: string) => item.trim())
              .filter(Boolean);
            update({ revokedKeyIds: rows.length ? rows : undefined });
          },
        }),
        h(
          "span",
          { className: "dsh-env-muted" },
          "离线吊销列表：列出的密钥 id 永不验签，无需逐把标记 revoked。",
        ),
      ),
      field === "signature"
        ? h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "归档签名算法"),
            h(
              "select",
              {
                className: "dsh-env-input",
                value: form[field]?.algorithm ?? "ed25519-sha256",
                onChange: (event: any) => update({ algorithm: event.target.value }),
              },
              [
                ["ed25519-sha256", "ed25519-sha256 · 内置验签"],
                ["gpg", "gpg · 系统 gpg + 受信 keyring"],
              ].map(([value, label]) => h("option", { key: value, value }, label)),
            ),
            (form[field]?.algorithm ?? "ed25519-sha256") === "gpg"
              ? h("input", {
                  className: "dsh-env-input",
                  value: form[field]?.gpgKeyring ?? "",
                  placeholder: "GPG keyring 路径（受信公钥环文件）",
                  onChange: (event: any) => update({ gpgKeyring: event.target.value }),
                })
              : null,
            h(
              "span",
              { className: "dsh-env-muted" },
              "GPG 仅用于归档分离签名；缺少 gpg 或 keyring 时失败关闭。",
            ),
          )
        : null,
    );
  }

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
        const signatureKeys = cleanSignatureKeys(form.signature?.publicKeys);
        const indexKeys = cleanSignatureKeys(form.indexSignature?.publicKeys);
        await callTool("source_add", {
          runtimeId,
          id: form.id.trim(),
          url: form.url.trim(),
          format: form.format,
          kind: form.kind,
          checksumPolicy: form.checksumPolicy,
          ...(form.signature
            ? {
                signatureAlgorithm: form.signature.algorithm,
                signaturePublicKey: form.signature.publicKey,
                signatureUrl: form.signature.url,
                ...(signatureKeys.length ? { signaturePublicKeys: signatureKeys } : {}),
                ...(form.signature.threshold !== undefined
                  ? { signatureThreshold: form.signature.threshold }
                  : {}),
                ...(form.signature.revokedKeyIds?.length
                  ? { signatureRevokedKeyIds: form.signature.revokedKeyIds }
                  : {}),
                ...(form.signature.gpgKeyring
                  ? { signatureGpgKeyring: form.signature.gpgKeyring }
                  : {}),
                ...(form.signature.gpgHome ? { signatureGpgHome: form.signature.gpgHome } : {}),
              }
            : {}),
          ...(form.indexSignature
            ? {
                indexSignatureAlgorithm: form.indexSignature.algorithm,
                indexSignaturePublicKey: form.indexSignature.publicKey,
                indexSignatureUrl: form.indexSignature.url,
                indexSignatureFormat: form.indexSignature.format ?? "raw",
                ...(indexKeys.length ? { indexSignaturePublicKeys: indexKeys } : {}),
                ...(form.indexSignature.maxValidityMs !== undefined
                  ? { indexSignatureMaxValidityMs: form.indexSignature.maxValidityMs }
                  : {}),
                ...(form.indexSignature.threshold !== undefined
                  ? { indexSignatureThreshold: form.indexSignature.threshold }
                  : {}),
                ...(form.indexSignature.revokedKeyIds?.length
                  ? { indexSignatureRevokedKeyIds: form.indexSignature.revokedKeyIds }
                  : {}),
              }
            : {}),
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
      const userRows = rows.filter((row: AnyRecord) => !row.builtin);
      if (!userRows.length) {
        setNotice("没有可导出的用户源。");
        return;
      }
      downloadText(
        `${runtimeId}-sources.json`,
        `${JSON.stringify(
          userRows.map(({ id, url, format, kind, checksumPolicy, signature, indexSignature }) => ({
            id,
            url,
            format,
            kind,
            checksumPolicy,
            ...(signature ? { signature } : {}),
            ...(indexSignature ? { indexSignature } : {}),
          })),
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
        const format = String(raw?.format ?? "json").trim() || "json";
        if (!id || !url) {
          failed.push("缺少 id 或 url");
          continue;
        }
        if (!(SOURCE_FORMATS as readonly string[]).includes(format)) {
          failed.push(`${id}: 不支持的格式 ${format}`);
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
            format,
            kind: String(raw?.kind ?? "custom"),
            checksumPolicy: String(raw?.checksumPolicy ?? "inherit"),
            ...(raw?.signature && typeof raw.signature === "object"
              ? {
                  signatureAlgorithm: String(raw.signature.algorithm ?? ""),
                  signaturePublicKey: String(raw.signature.publicKey ?? ""),
                  signatureUrl: String(raw.signature.url ?? ""),
                  ...(Array.isArray(raw.signature.publicKeys) && raw.signature.publicKeys.length
                    ? { signaturePublicKeys: raw.signature.publicKeys }
                    : {}),
                  ...(typeof raw.signature.threshold === "number"
                    ? { signatureThreshold: raw.signature.threshold }
                    : {}),
                  ...(Array.isArray(raw.signature.revokedKeyIds) &&
                  raw.signature.revokedKeyIds.length
                    ? { signatureRevokedKeyIds: raw.signature.revokedKeyIds }
                    : {}),
                  ...(raw.signature.gpgKeyring
                    ? { signatureGpgKeyring: String(raw.signature.gpgKeyring) }
                    : {}),
                  ...(raw.signature.gpgHome
                    ? { signatureGpgHome: String(raw.signature.gpgHome) }
                    : {}),
                }
              : {}),
            ...(raw?.indexSignature && typeof raw.indexSignature === "object"
              ? {
                  indexSignatureAlgorithm: String(raw.indexSignature.algorithm ?? ""),
                  indexSignaturePublicKey: String(raw.indexSignature.publicKey ?? ""),
                  indexSignatureUrl: String(raw.indexSignature.url ?? ""),
                  indexSignatureFormat: String(raw.indexSignature.format ?? "raw"),
                  ...(Array.isArray(raw.indexSignature.publicKeys) &&
                  raw.indexSignature.publicKeys.length
                    ? { indexSignaturePublicKeys: raw.indexSignature.publicKeys }
                    : {}),
                  ...(typeof raw.indexSignature.maxValidityMs === "number"
                    ? { indexSignatureMaxValidityMs: raw.indexSignature.maxValidityMs }
                    : {}),
                  ...(typeof raw.indexSignature.threshold === "number"
                    ? { indexSignatureThreshold: raw.indexSignature.threshold }
                    : {}),
                  ...(Array.isArray(raw.indexSignature.revokedKeyIds) &&
                  raw.indexSignature.revokedKeyIds.length
                    ? { indexSignatureRevokedKeyIds: raw.indexSignature.revokedKeyIds }
                    : {}),
                }
              : {}),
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
                h("th", null, "校验"),
                h("th", null, "签名"),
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
                  h("td", null, row.checksumPolicy || "inherit"),
                  h(
                    "td",
                    null,
                    row.signature || row.indexSignature
                      ? h(
                          "div",
                          { style: { display: "flex", gap: "4px", flexWrap: "wrap" } },
                          row.signature
                            ? h(
                                "span",
                                {
                                  key: "archive",
                                  className: "dsh-env-badge path",
                                  title: row.signature.url,
                                },
                                `归档 ${row.signature.algorithm || "signed"}${
                                  signatureKeyCount(row.signature) > 1
                                    ? ` ×${signatureKeyCount(row.signature)}`
                                    : ""
                                }`,
                              )
                            : null,
                          row.indexSignature
                            ? h(
                                "span",
                                {
                                  key: "index",
                                  className: "dsh-env-badge path",
                                  title: row.indexSignature.url,
                                },
                                `索引${
                                  row.indexSignature.format === "manifest" ? "清单" : ""
                                } ${row.indexSignature.algorithm || "signed"}${
                                  signatureKeyCount(row.indexSignature) > 1
                                    ? ` ×${signatureKeyCount(row.indexSignature)}`
                                    : ""
                                }`,
                              )
                            : null,
                        )
                      : h("span", { className: "dsh-env-muted" }, "—"),
                  ),
                  h("td", { style: { wordBreak: "break-all" } }, row.url),
                  h(
                    "td",
                    null,
                    h(
                      "div",
                      {
                        style: {
                          display: "flex",
                          gap: "6px",
                          alignItems: "center",
                          flexWrap: "wrap",
                        },
                      },
                      probes[row.id]
                        ? probes[row.id].ok
                          ? h(
                              "span",
                              null,
                              `${probes[row.id].count} 条${
                                probes[row.id].latencyMs !== undefined
                                  ? ` · ${Math.round(probes[row.id].latencyMs)} ms`
                                  : ""
                              }`,
                            )
                          : h(
                              "span",
                              {
                                className: "dsh-env-badge warn",
                                title: probes[row.id].error || "失败",
                              },
                              probes[row.id].error || "失败",
                            )
                        : row.health
                          ? h(
                              "span",
                              {
                                className: `dsh-env-badge ${row.health.ok ? "path" : "warn"}`,
                                title:
                                  row.health.error ||
                                  `最近探测 ${new Date(row.health.at).toLocaleString()}${
                                    row.health.latencyMs !== undefined
                                      ? ` · ${Math.round(row.health.latencyMs)} ms`
                                      : ""
                                  }`,
                              },
                              `${
                                row.health.ok
                                  ? `正常${
                                      row.health.latencyMs !== undefined
                                        ? ` · ${Math.round(row.health.latencyMs)} ms`
                                        : ""
                                    }`
                                  : row.health.stale
                                    ? "缓存"
                                    : "失败"
                              }`,
                            )
                          : null,
                      h(
                        "button",
                        {
                          className: "dsh-env-link",
                          onClick: () => test(row.id),
                          disabled: locked,
                        },
                        probes[row.id] || row.health ? "重测" : "测试",
                      ),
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
                                    disabled: locked,
                                  },
                                  "确认删除",
                                ),
                                h(
                                  "button",
                                  {
                                    className: "dsh-env-btn ghost",
                                    key: "cancel",
                                    onClick: () => setPendingRemove(""),
                                    disabled: locked,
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
                                    disabled: locked,
                                  },
                                  "编辑",
                                ),
                                h(
                                  "button",
                                  {
                                    className: "dsh-env-btn ghost danger",
                                    key: "delete",
                                    onClick: () => setPendingRemove(row.id),
                                    disabled: locked,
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
