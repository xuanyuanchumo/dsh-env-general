// R43: detached signature fetch/verification and index manifest freshness checks.
import { createHash, verify } from "node:crypto";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { EnvError, ErrorCode } from "dsh-env-core";
import { recordMetric } from "./metrics.js";
import {
  INDEX_MANIFEST_SCHEMA,
  INDEX_MANIFEST_VERSION,
  MANIFEST_CLOCK_SKEW_MS,
  MANIFEST_MAX_VALIDITY_MS,
  MAX_SIGNATURE_KEYS,
  MAX_SOURCE_SIGNATURE_BYTES,
  activeSignatureKeys,
  indexManifestMessage,
  keyIdentity,
  signatureKeyList,
  signatureUrlFor,
  type ParsedSignatureKey,
  type SourceSignatureMetadata,
} from "./signature-keys.js";
import type { SourceSignatureFormat, SourceSignatureSpec } from "./types.js";

async function readSignatureBytes(body: ReadableStream<Uint8Array> | null): Promise<Buffer> {
  if (!body) return Buffer.alloc(0);
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_SOURCE_SIGNATURE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new EnvError(
          ErrorCode.signatureInvalid,
          `signature is larger than ${MAX_SOURCE_SIGNATURE_BYTES} bytes`,
        );
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

/** Fetch a detached signature payload with a hard size cap and abort support. */
export async function fetchSignaturePayload(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetch(url, { signal: combined, redirect: "follow" });
  } catch (error) {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `signature download failed: ${(error as Error).message}`,
    );
  }
  if (!response.ok) {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `signature download failed: HTTP ${response.status}`,
    );
  }
  const rawLength = response.headers.get("content-length")?.trim() ?? "";
  const length = /^\d+$/u.test(rawLength) ? Number(rawLength) : undefined;
  if (
    length !== undefined &&
    (!Number.isSafeInteger(length) || length > MAX_SOURCE_SIGNATURE_BYTES)
  ) {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `signature is larger than ${MAX_SOURCE_SIGNATURE_BYTES} bytes`,
    );
  }
  try {
    return await readSignatureBytes(response.body);
  } catch (error) {
    if (error instanceof EnvError) throw error;
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `signature read failed: ${(error as Error).message}`,
    );
  }
}

/** Decode a 64-byte raw or base64 detached Ed25519 signature. */
function decodeDetachedSignature(bytes: Buffer): Buffer {
  if (bytes.length === 64) return bytes;
  const text = bytes.toString("utf8").trim();
  if (!text) throw new EnvError(ErrorCode.signatureInvalid, "signature payload is empty");
  const decoded = Buffer.from(text.replace(/\s+/gu, ""), "base64");
  if (decoded.length !== 64) {
    throw new EnvError(ErrorCode.signatureInvalid, "Ed25519 signature must be 64 bytes");
  }
  return decoded;
}

/** Require the canonical UTC ISO form used in a signed manifest. */
function manifestTime(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new EnvError(ErrorCode.signatureInvalid, `index manifest ${field} must be a string`);
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value) {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `index manifest ${field} must be a canonical UTC ISO timestamp`,
    );
  }
  return value;
}

/** Verify a JSON index manifest and return its freshness metadata. */
function verifyManifestPayload(
  payload: Buffer,
  digest: Buffer,
  keys: readonly ParsedSignatureKey[],
  targetUrl: string,
  maxValidityMs: number | undefined,
): SourceSignatureMetadata {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload.toString("utf8"));
  } catch (error) {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `index manifest is not valid JSON: ${(error as Error).message}`,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new EnvError(ErrorCode.signatureInvalid, "index manifest must be a JSON object");
  }
  const manifest = parsed as Record<string, unknown>;
  if (manifest.schema !== INDEX_MANIFEST_SCHEMA) {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `index manifest schema must be ${INDEX_MANIFEST_SCHEMA}`,
    );
  }
  if (manifest.version !== INDEX_MANIFEST_VERSION) {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `index manifest version must be ${INDEX_MANIFEST_VERSION}`,
    );
  }
  if (manifest.algorithm !== "ed25519-sha256") {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `index manifest algorithm must be ed25519-sha256`,
    );
  }
  if (typeof manifest.sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(manifest.sha256)) {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      "index manifest sha256 must be 64 lower-case hex characters",
    );
  }
  if (manifest.sha256 !== digest.toString("hex")) {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `index manifest digest does not match ${targetUrl}`,
    );
  }
  if (
    typeof manifest.sequence !== "number" ||
    !Number.isSafeInteger(manifest.sequence) ||
    manifest.sequence < 0
  ) {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      "index manifest sequence must be a non-negative safe integer",
    );
  }
  const issuedAt = manifestTime(manifest.issuedAt, "issuedAt");
  const expiresAt = manifestTime(manifest.expiresAt, "expiresAt");
  const issued = Date.parse(issuedAt);
  const expires = Date.parse(expiresAt);
  if (expires <= issued) {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      "index manifest expiresAt must be after issuedAt",
    );
  }
  const maxValidity = maxValidityMs ?? MANIFEST_MAX_VALIDITY_MS;
  if (maxValidity > 0 && expires - issued > maxValidity) {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `index manifest validity window exceeds the ${maxValidity} ms cap; ` +
        "shorten expiresAt or raise maxValidityMs explicitly",
    );
  }
  if (typeof manifest.signature !== "string") {
    throw new EnvError(ErrorCode.signatureInvalid, "index manifest signature must be a string");
  }
  const detached = Buffer.from(manifest.signature.replace(/\s+/gu, ""), "base64");
  if (detached.length !== 64) {
    throw new EnvError(ErrorCode.signatureInvalid, "Ed25519 signature must be 64 bytes");
  }
  const message = indexManifestMessage({
    sha256: manifest.sha256,
    issuedAt,
    expiresAt,
    sequence: manifest.sequence,
    url: targetUrl,
  });
  let matched: ParsedSignatureKey | undefined;
  for (const candidate of keys) {
    let valid = false;
    try {
      valid = verify(null, message, candidate.key, detached);
    } catch (error) {
      throw new EnvError(
        ErrorCode.signatureInvalid,
        `signature verification failed: ${(error as Error).message}`,
      );
    }
    if (valid) {
      matched = candidate;
      break;
    }
  }
  if (!matched) {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `signature does not match ${targetUrl} (tried ${keys.length} key${keys.length === 1 ? "" : "s"})`,
    );
  }
  const now = Date.now();
  if (expires <= now) {
    throw new EnvError(ErrorCode.signatureInvalid, `index manifest expired at ${expiresAt}`);
  }
  if (issued > now + MANIFEST_CLOCK_SKEW_MS) {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `index manifest issuedAt is in the future: ${issuedAt}`,
    );
  }
  return {
    sequence: manifest.sequence,
    digest: manifest.sha256,
    issuedAt,
    expiresAt,
    ...(matched.id !== undefined ? { keyId: matched.id } : {}),
  };
}

/** SHA-256 digest of one file as raw bytes, used as the signed message. */
export async function sha256Digest(file: string): Promise<Buffer> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest();
}

/** SHA-256 fingerprint of a public key's canonical SPKI DER encoding. */
/** Validate the M-of-N threshold policy shared by config and verification. */
function thresholdOf(signature: SourceSignatureSpec, format: SourceSignatureFormat): number {
  const threshold = signature.threshold ?? 1;
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > MAX_SIGNATURE_KEYS) {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `threshold must be an integer between 1 and ${MAX_SIGNATURE_KEYS}`,
    );
  }
  if (threshold > 1 && format !== "raw") {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      "threshold above 1 is only valid for raw Ed25519 signatures",
    );
  }
  return threshold;
}

/** Verify a detached Ed25519 signature over a raw SHA-256 digest. */
export async function verifyDigestSignature(
  digest: Buffer,
  signature: SourceSignatureSpec,
  targetUrl: string,
  options: { timeoutMs: number; signal?: AbortSignal },
): Promise<SourceSignatureMetadata | undefined> {
  recordMetric("signatureAttempts");
  if (signature.algorithm !== "ed25519-sha256") {
    recordMetric("signatureRejected");
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `unsupported signature algorithm: ${String(signature.algorithm)}`,
    );
  }
  const format = signature.format ?? "raw";
  if (format !== "raw" && format !== "manifest") {
    recordMetric("signatureRejected");
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `unsupported signature format: ${String(format)}`,
    );
  }
  if (signature.maxValidityMs !== undefined && format !== "manifest") {
    recordMetric("signatureRejected");
    throw new EnvError(
      ErrorCode.signatureInvalid,
      "maxValidityMs is only valid for a manifest index signature",
    );
  }
  const threshold = thresholdOf(signature, format);
  const all = signatureKeyList(signature);
  const now = Date.now();
  recordMetric("keysRevoked", all.filter((entry) => entry.revoked).length);
  recordMetric(
    "keysExpired",
    all.filter((entry) => !entry.revoked && entry.notAfter !== undefined && now >= entry.notAfter)
      .length,
  );
  const keys = activeSignatureKeys(all, now);
  if (keys.length === 0) {
    recordMetric("signatureNoActiveKey");
    recordMetric("signatureRejected");
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `no active trusted key for ${targetUrl} (all keys revoked or expired)`,
    );
  }
  const url = signatureUrlFor(signature, targetUrl);
  const payload = await fetchSignaturePayload(url, options.timeoutMs, options.signal);
  if (format === "manifest") {
    const meta = verifyManifestPayload(payload, digest, keys, targetUrl, signature.maxValidityMs);
    recordMetric("signatureAccepted");
    return meta;
  }
  if (threshold > 1) {
    verifyThresholdBundle(payload, digest, keys, targetUrl, threshold);
    recordMetric("signatureAccepted");
    return undefined;
  }
  const detached = decodeDetachedSignature(payload);
  for (const candidate of keys) {
    let valid = false;
    try {
      valid = verify(null, digest, candidate.key, detached);
    } catch (error) {
      recordMetric("signatureRejected");
      throw new EnvError(
        ErrorCode.signatureInvalid,
        `signature verification failed: ${(error as Error).message}`,
      );
    }
    if (valid) {
      recordMetric("signatureAccepted");
      return undefined;
    }
  }
  recordMetric("signatureRejected");
  throw new EnvError(
    ErrorCode.signatureInvalid,
    `signature does not match ${targetUrl} (tried ${keys.length} key${keys.length === 1 ? "" : "s"})`,
  );
}

/**
 * Verify an M-of-N raw signature bundle: a JSON `{ signatures: [{ keyId?,
 * signature }] }` payload where at least `threshold` entries must verify with
 * distinct active keys. An entry that names a `keyId` only counts when that
 * exact active key verifies it.
 */
function verifyThresholdBundle(
  payload: Buffer,
  digest: Buffer,
  keys: readonly ParsedSignatureKey[],
  targetUrl: string,
  threshold: number,
): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload.toString("utf8"));
  } catch {
    recordMetric("signatureRejected");
    throw new EnvError(ErrorCode.signatureInvalid, "threshold signature payload is not valid JSON");
  }
  const entries = (parsed as { signatures?: unknown }).signatures;
  if (!Array.isArray(entries) || entries.length === 0) {
    recordMetric("signatureRejected");
    throw new EnvError(
      ErrorCode.signatureInvalid,
      "threshold signature payload must carry a non-empty signatures array",
    );
  }
  const verified = new Set<string>();
  for (const entry of entries) {
    const record = entry as { keyId?: unknown; signature?: unknown };
    if (typeof record.signature !== "string" || !record.signature.trim()) continue;
    let detached: Buffer;
    try {
      detached = decodeDetachedSignature(Buffer.from(record.signature, "utf8"));
    } catch {
      continue;
    }
    const namedId = typeof record.keyId === "string" ? record.keyId : undefined;
    for (const candidate of keys) {
      const identity = keyIdentity(candidate);
      if (verified.has(identity)) continue;
      if (namedId !== undefined && candidate.id !== namedId) continue;
      let valid = false;
      try {
        valid = verify(null, digest, candidate.key, detached);
      } catch {
        valid = false;
      }
      if (valid) {
        verified.add(identity);
        break;
      }
    }
    if (verified.size >= threshold) break;
  }
  if (verified.size < threshold) {
    recordMetric("signatureThresholdFailed");
    recordMetric("signatureRejected");
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `signature threshold not met for ${targetUrl} (${verified.size}/${threshold} distinct keys)`,
    );
  }
}
