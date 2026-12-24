// R43: signature key parsing, manifest message encoding and URL derivation.
import { createHash, createPublicKey, type KeyObject } from "node:crypto";
import { EnvError, ErrorCode } from "dsh-env-core";
import type { SourceSignatureKey, SourceSignatureSpec } from "./types.js";

/** Size cap for a detached signature file or base64 payload. */
export const MAX_SOURCE_SIGNATURE_BYTES = 64 * 1024;

/** Hard cap for one signature keyring; bounds per-archive verify attempts. */
export const MAX_SIGNATURE_KEYS = 8;

/** Schema name and version of a signed index manifest. */
export const INDEX_MANIFEST_SCHEMA = "dsh-env-index-manifest";
export const INDEX_MANIFEST_VERSION = 1;

/** Allowed clock skew for a manifest issued slightly in the future. */
export const MANIFEST_CLOCK_SKEW_MS = 5 * 60 * 1000;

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

/** Stable SHA-256 fingerprint of a key's DER SubjectPublicKeyInfo. */
export function keyFingerprint(key: KeyObject): string {
  const der = key.export({ type: "spki", format: "der" }) as Buffer;
  return createHash("sha256").update(der).digest("hex");
}

/**
 * Stable identity of one parsed key for threshold distinctness. Identity is
 * always derived from key material, never from the optional rotation label:
 * two labels pointing at the same physical key must count as one signer.
 */
export function keyIdentity(entry: ParsedSignatureKey): string {
  return `fp:${keyFingerprint(entry.key)}`;
}
