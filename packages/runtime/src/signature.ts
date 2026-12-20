import { execFile } from "node:child_process";
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { EnvError, ErrorCode } from "dsh-env-core";
import { sanitizeEnv } from "dsh-env-system";
import { recordMetric } from "./metrics.js";
import { removeTree } from "./fsx.js";
import type { SourceSignatureFormat, SourceSignatureKey, SourceSignatureSpec } from "./types.js";

const execFileAsync = promisify(execFile);

/** Size cap for a detached signature file or base64 payload. */
export const MAX_SOURCE_SIGNATURE_BYTES = 64 * 1024;

/** Hard cap for one signature keyring; bounds per-archive verify attempts. */
export const MAX_SIGNATURE_KEYS = 8;

/** Schema name and version of a signed index manifest. */
export const INDEX_MANIFEST_SCHEMA = "dsh-env-index-manifest";
export const INDEX_MANIFEST_VERSION = 1;

/** Allowed clock skew for a manifest issued slightly in the future. */
const MANIFEST_CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * Default cap for the signed `expiresAt - issuedAt` window. A publisher cannot
 * silently sign a decade-long manifest; a longer window needs an explicit
 * `maxValidityMs` in the source configuration.
 */
export const MANIFEST_MAX_VALIDITY_MS = 30 * 24 * 60 * 60 * 1000;

/** Signed freshness metadata returned by a manifest index signature. */
export interface SourceSignatureMetadata {
  sequence: number;
  /** Lower-case SHA-256 of the verified index body. */
  digest: string;
  issuedAt: string;
  expiresAt: string;
  /** Label of the keyring key that verified the manifest, when it has one. */
  keyId?: string;
}

/** Fields covered by an index manifest signature. */
export interface IndexManifestFields {
  sha256: string;
  issuedAt: string;
  expiresAt: string;
  sequence: number;
  url: string;
}

/**
 * Canonical bytes signed by an index manifest. Publishers and verifiers must
 * use this exact line-delimited form; JSON whitespace is not signed.
 */
export function indexManifestMessage(fields: IndexManifestFields): Buffer {
  return Buffer.from(
    [
      INDEX_MANIFEST_SCHEMA,
      String(INDEX_MANIFEST_VERSION),
      "ed25519-sha256",
      fields.sha256.toLowerCase(),
      fields.issuedAt,
      fields.expiresAt,
      String(fields.sequence),
      fields.url,
      "",
    ].join("\n"),
    "utf8",
  );
}

/**
 * Parse a PEM SPKI public key or a base64 raw 32-byte Ed25519 key.
 * A malformed key is a configuration error, not a transient download error.
 */
export function parseSignaturePublicKey(value: string): KeyObject {
  const text = value.trim();
  if (!text) {
    throw new EnvError(ErrorCode.signatureInvalid, "signature public key is empty");
  }
  try {
    let key: KeyObject;
    if (text.includes("BEGIN PUBLIC KEY")) {
      key = createPublicKey(text);
    } else {
      const raw = Buffer.from(text, "base64");
      if (raw.length !== 32) {
        throw new Error("raw Ed25519 public key must be 32 bytes");
      }
      key = createPublicKey({
        key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") },
        format: "jwk",
      });
    }
    if (key.asymmetricKeyType !== "ed25519") {
      throw new Error(`expected an Ed25519 key, got ${key.asymmetricKeyType ?? "unknown"}`);
    }
    return key;
  } catch (error) {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `invalid Ed25519 public key: ${(error as Error).message}`,
    );
  }
}

/** One parsed keyring entry; `id` is the optional rotation label. */
export interface ParsedSignatureKey {
  id?: string;
  key: KeyObject;
  /** Explicitly revoked keys stay for audit but never verify. */
  revoked: boolean;
  /** Epoch milliseconds at or after which the key is no longer trusted. */
  notAfter?: number;
}

/**
 * Keys still trusted at `now`: not revoked and before their `notAfter`. A key
 * expires exactly at `notAfter`, matching the manifest `expiresAt` boundary.
 */
export function activeSignatureKeys(
  keys: readonly ParsedSignatureKey[],
  now = Date.now(),
): ParsedSignatureKey[] {
  return keys.filter(
    (entry) => !entry.revoked && (entry.notAfter === undefined || now < entry.notAfter),
  );
}

/**
 * Merge `publicKey` and `publicKeys` into one parsed keyring. Any one trusted
 * key may verify, which lets a publisher overlap an old and a new key during
 * rotation. Structural problems (no key, too many keys, duplicate or malformed
 * ids, non-Ed25519 material) fail closed here, both at configuration time and
 * before any verification.
 */
export function signatureKeyList(spec: SourceSignatureSpec): ParsedSignatureKey[] {
  const entries: SourceSignatureKey[] = [
    ...(spec.publicKey !== undefined && spec.publicKey.trim() !== ""
      ? [{ publicKey: spec.publicKey }]
      : []),
    ...(spec.publicKeys ?? []),
  ];
  if (entries.length === 0) {
    throw new EnvError(ErrorCode.signatureInvalid, "signature has no public key");
  }
  if (entries.length > MAX_SIGNATURE_KEYS) {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `signature trusts more than ${MAX_SIGNATURE_KEYS} keys`,
    );
  }
  const seen = new Set<string>();
  const seenKeys = new Set<string>();
  const revokedIds = new Set<string>();
  for (const id of spec.revokedKeyIds ?? []) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(id)) {
      throw new EnvError(ErrorCode.signatureInvalid, `invalid revoked key id: ${id}`);
    }
    revokedIds.add(id);
  }
  return entries.map((entry) => {
    let id: string | undefined;
    if (entry.id !== undefined) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(entry.id)) {
        throw new EnvError(ErrorCode.signatureInvalid, `invalid signature key id: ${entry.id}`);
      }
      if (seen.has(entry.id)) {
        throw new EnvError(ErrorCode.signatureInvalid, `duplicate signature key id: ${entry.id}`);
      }
      seen.add(entry.id);
      id = entry.id;
    }
    let notAfter: number | undefined;
    if (entry.notAfter !== undefined) {
      const date = new Date(entry.notAfter);
      if (!Number.isFinite(date.getTime()) || date.toISOString() !== entry.notAfter) {
        throw new EnvError(
          ErrorCode.signatureInvalid,
          `signature key notAfter must be a canonical UTC ISO timestamp: ${entry.notAfter}`,
        );
      }
      notAfter = date.getTime();
    }
    const key = parseSignaturePublicKey(entry.publicKey);
    const fingerprint = keyFingerprint(key);
    if (seenKeys.has(fingerprint)) {
      // The same physical key under two labels (or one unlabeled copy) would
      // otherwise be counted twice toward an M-of-N threshold.
      throw new EnvError(ErrorCode.signatureInvalid, "duplicate signature public key");
    }
    seenKeys.add(fingerprint);
    return {
      ...(id !== undefined ? { id } : {}),
      key,
      revoked: entry.revoked === true || (id !== undefined && revokedIds.has(id)),
      ...(notAfter !== undefined ? { notAfter } : {}),
    };
  });
}

/** Expand the signature URL template; only HTTP(S) is accepted. */
export function signatureUrlFor(spec: SourceSignatureSpec, archiveUrl: string): string {
  const expanded = spec.url.includes("{url}") ? spec.url.replaceAll("{url}", archiveUrl) : spec.url;
  let parsed: URL;
  try {
    parsed = new URL(expanded);
  } catch {
    throw new EnvError(ErrorCode.signatureInvalid, `invalid signature URL template: ${spec.url}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      `signature URL must use http or https: ${spec.url}`,
    );
  }
  return parsed.toString();
}

/** Read a response body without ever buffering more than the signature cap. */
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
async function fetchSignaturePayload(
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
async function sha256Digest(file: string): Promise<Buffer> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest();
}

/** SHA-256 fingerprint of a public key's canonical SPKI DER encoding. */
function keyFingerprint(key: KeyObject): string {
  const der = key.export({ type: "spki", format: "der" }) as Buffer;
  return createHash("sha256").update(der).digest("hex");
}

/**
 * Stable identity of one parsed key for threshold distinctness. Identity is
 * always derived from key material, never from the optional rotation label:
 * two labels pointing at the same physical key must count as one signer.
 */
function keyIdentity(entry: ParsedSignatureKey): string {
  return `fp:${keyFingerprint(entry.key)}`;
}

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
async function verifyDigestSignature(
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

/** Runner used to execute `gpg --verify`; injected by tests. */
export type GpgRunner = (
  args: readonly string[],
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<{ code: number; stdout: string; stderr: string }>;

/** Default GPG runner: system `gpg` with a sanitized environment. */
const defaultGpgRunner: GpgRunner = async (args, timeoutMs, signal) => {
  try {
    const { stdout, stderr } = await execFileAsync("gpg", [...args], {
      timeout: timeoutMs,
      signal,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      env: sanitizeEnv(process.env),
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const value = error as { code?: unknown; stdout?: string; stderr?: string; message?: string };
    return {
      code: typeof value.code === "number" ? value.code : 1,
      stdout: value.stdout ?? "",
      stderr: value.stderr ?? value.message ?? String(error),
    };
  }
};

/**
 * Verify a GPG detached signature over an archive file against a configured
 * trusted keyring. Fails closed when `gpg`, the keyring or the signature is
 * unavailable or invalid. Only the raw archive format is supported.
 */
async function verifyGpgSignature(
  file: string,
  signature: SourceSignatureSpec,
  archiveUrl: string,
  options: { timeoutMs: number; signal?: AbortSignal; gpgRunner?: GpgRunner },
): Promise<void> {
  recordMetric("signatureAttempts");
  recordMetric("gpgAttempts");
  const fail = (message: string): never => {
    recordMetric("gpgFailed");
    recordMetric("signatureRejected");
    throw new EnvError(ErrorCode.signatureInvalid, message);
  };
  if ((signature.format ?? "raw") !== "raw") {
    fail("gpg signatures must use the raw format");
  }
  if (signature.threshold !== undefined && signature.threshold > 1) {
    fail("gpg signatures do not support a threshold above 1");
  }
  const keyring = signature.gpgKeyring?.trim();
  if (!keyring) fail("gpg signature requires a gpgKeyring trust root");
  const runner = options.gpgRunner ?? defaultGpgRunner;
  const url = signatureUrlFor(signature, archiveUrl);
  const payload = await fetchSignaturePayload(url, options.timeoutMs, options.signal);
  const dir = await mkdtemp(join(tmpdir(), "dsh-env-gpg-"));
  try {
    const sigPath = join(dir, "payload.sig");
    await writeFile(sigPath, payload);
    const home = signature.gpgHome?.trim() || join(dir, "home");
    await mkdir(home, { recursive: true });
    const args = [
      "--homedir",
      home,
      "--no-default-keyring",
      "--keyring",
      keyring!,
      "--trust-model",
      "always",
      "--batch",
      "--verify",
      sigPath,
      file,
    ];
    const result = await runner(args, options.timeoutMs, options.signal);
    if (result.code !== 0) {
      fail(`gpg verification failed for ${archiveUrl}: ${result.stderr.slice(0, 200)}`);
    }
    recordMetric("signatureAccepted");
  } finally {
    await removeTree(dir);
  }
}

/**
 * Verify a detached signature over an archive file. `ed25519-sha256` signs the
 * SHA-256 digest; `gpg` verifies the file against a trusted keyring. Any failure
 * removes the partial archive and fails closed.
 */
export async function verifySourceSignature(
  file: string,
  signature: SourceSignatureSpec,
  archiveUrl: string,
  options: { timeoutMs: number; signal?: AbortSignal; gpgRunner?: GpgRunner },
): Promise<void> {
  if (signature.algorithm === "gpg") {
    await verifyGpgSignature(file, signature, archiveUrl, options);
    return;
  }
  if ((signature.format ?? "raw") === "manifest") {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      "manifest signatures are only supported for version indexes",
    );
  }
  await verifyDigestSignature(await sha256Digest(file), signature, archiveUrl, options);
}

/**
 * Verify a detached signature over an in-memory body (for example a version
 * index) before the bytes are parsed or cached. A `manifest` signature returns
 * its freshness metadata; a `raw` signature returns `undefined`. GPG needs a
 * file and is rejected here.
 */
export async function verifySourceSignatureBytes(
  content: Buffer,
  signature: SourceSignatureSpec,
  targetUrl: string,
  options: { timeoutMs: number; signal?: AbortSignal },
): Promise<SourceSignatureMetadata | undefined> {
  if (signature.algorithm === "gpg") {
    recordMetric("signatureAttempts");
    recordMetric("signatureRejected");
    throw new EnvError(
      ErrorCode.signatureInvalid,
      "gpg signatures are only supported for archive files, not in-memory indexes",
    );
  }
  const digest = createHash("sha256").update(content).digest();
  return verifyDigestSignature(digest, signature, targetUrl, options);
}
