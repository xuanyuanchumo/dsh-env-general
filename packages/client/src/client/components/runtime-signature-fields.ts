// R43: runtime source signature form fields and key helpers split from runtime-sources.ts.
import type { AnyRecord, Ui } from "../types.js";

export const SOURCE_FORMATS = [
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
export const SOURCE_FORMAT_LABELS: Record<string, string> = {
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

export function createSignatureFields(ui: Ui) {
  const { h } = ui;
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
  return renderSignatureFields;
}
