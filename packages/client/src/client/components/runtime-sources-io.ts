// R43: runtime source payload builders and export helpers split from runtime-sources.ts.
import type { AnyRecord } from "../types.js";
import { cleanSignatureKeys, SOURCE_FORMATS } from "./runtime-signature-fields.js";

export function buildSourceAddArgs(runtimeId: string, form: AnyRecord): AnyRecord {
  const signatureKeys = cleanSignatureKeys(form.signature?.publicKeys);
  const indexKeys = cleanSignatureKeys(form.indexSignature?.publicKeys);
  return {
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
          ...(form.signature.gpgKeyring ? { signatureGpgKeyring: form.signature.gpgKeyring } : {}),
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
  };
}

export function exportUserSources(rows: AnyRecord[]): { count: number; text: string } | null {
  const userRows = rows.filter((row: AnyRecord) => !row.builtin);
  if (!userRows.length) return null;
  const text = `${JSON.stringify(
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
  )}\n`;
  return { count: userRows.length, text };
}

export function buildSourceImportArgs(runtimeId: string, raw: AnyRecord): AnyRecord {
  const id = String(raw?.id ?? "").trim();
  const url = String(raw?.url ?? "").trim();
  const format = String(raw?.format ?? "json").trim() || "json";
  return {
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
          ...(Array.isArray(raw.signature.revokedKeyIds) && raw.signature.revokedKeyIds.length
            ? { signatureRevokedKeyIds: raw.signature.revokedKeyIds }
            : {}),
          ...(raw.signature.gpgKeyring
            ? { signatureGpgKeyring: String(raw.signature.gpgKeyring) }
            : {}),
          ...(raw.signature.gpgHome ? { signatureGpgHome: String(raw.signature.gpgHome) } : {}),
        }
      : {}),
    ...(raw?.indexSignature && typeof raw.indexSignature === "object"
      ? {
          indexSignatureAlgorithm: String(raw.indexSignature.algorithm ?? ""),
          indexSignaturePublicKey: String(raw.indexSignature.publicKey ?? ""),
          indexSignatureUrl: String(raw.indexSignature.url ?? ""),
          indexSignatureFormat: String(raw.indexSignature.format ?? "raw"),
          ...(Array.isArray(raw.indexSignature.publicKeys) && raw.indexSignature.publicKeys.length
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
  };
}

export function validateImportRow(
  raw: AnyRecord,
): { id: string; url: string; format: string } | { error: string } {
  const id = String(raw?.id ?? "").trim();
  const url = String(raw?.url ?? "").trim();
  const format = String(raw?.format ?? "json").trim() || "json";
  if (!id || !url) return { error: "缺少 id 或 url" };
  if (!(SOURCE_FORMATS as readonly string[]).includes(format))
    return { error: `${id}: 不支持的格式 ${format}` };
  return { id, url, format };
}
