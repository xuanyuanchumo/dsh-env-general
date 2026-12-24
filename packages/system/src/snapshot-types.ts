// R43: OS snapshot public types, constants, validation and redaction helpers.
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { isSecretName } from "./sanitize.js";

/** Directory under the plugin data directory that holds OS snapshots. */
export const OS_SNAPSHOT_DIR = "os-snapshots";

/** Per-data-directory encryption key file (mode 0600, inside the snapshot dir). */
export const OS_SNAPSHOT_KEY_FILE = "snapshot.key";

/** Current snapshot record version (AES-256-GCM encrypted envelope). */
export const OS_SNAPSHOT_VERSION = 2;

/** Legacy plaintext snapshot version, still readable for upgrades. */
export const LEGACY_OS_SNAPSHOT_VERSION = 1;

/** Revisions kept per scope by default and the hard upper bound. */
export const DEFAULT_SNAPSHOT_KEEP = 5;
export const MAX_SNAPSHOT_KEEP = 50;

/** Upper bound for one snapshot record read from disk (4 MiB). */
export const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;

/** Upper bound for the tiny JSON key file. */
export const MAX_SNAPSHOT_KEY_BYTES = 4_096;

export const KEY_VERSION = 1;
export const KEY_BYTES = 32;
export const IV_BYTES = 12;
export const TAG_BYTES = 16;
export const CIPHER_ALGORITHM = "aes-256-gcm";

/** Scope names a snapshot can describe. */
export type OsSnapshotScope = "user" | "sys";

/** Keys touched by one write; values live only in `before`. */
export interface OsSnapshotChanges {
  set: readonly string[];
  unset: readonly string[];
}

/** One persisted pre-write snapshot, decrypted in memory. */
export interface OsSnapshotRecord {
  version: typeof LEGACY_OS_SNAPSHOT_VERSION | typeof OS_SNAPSHOT_VERSION;
  scope: OsSnapshotScope;
  platform: NodeJS.Platform;
  revision: number;
  createdAt: string;
  pid: number;
  reason: string;
  /**
   * Values read before the write. Credential-like variables are replaced by
   * `sha256:<hex>` so the file never carries a plaintext secret.
   */
  before: Record<string, string>;
  /** Keys whose `before` value is a digest instead of the plaintext value. */
  redacted: string[];
  changes: OsSnapshotChanges;
}

/** Values-free metadata shown by the safety report. */
export interface OsSnapshotMeta {
  scope: OsSnapshotScope;
  revision: number;
  createdAt: string;
  reason: string;
  bytes: number;
  keys: number;
  redacted: number;
}

/** Input accepted by {@link writeOsSnapshot}. */
export interface OsSnapshotInput {
  scope: OsSnapshotScope;
  platform: NodeJS.Platform;
  before: Readonly<Record<string, string>>;
  changes: OsSnapshotChanges;
  reason?: string;
}

/** Options accepted by {@link writeOsSnapshot}. */
export interface OsSnapshotOptions {
  /** Revisions to keep per scope; clamped to 1..{@link MAX_SNAPSHOT_KEEP}. */
  keep?: number;
}

/** Changes needed to bring the current scope back to one snapshot. */
export interface OsRestorePlan {
  set: Record<string, string>;
  unset: string[];
  /** Credential-like keys whose values were redacted and cannot be restored. */
  skippedRedacted: string[];
  warnings: string[];
}

export interface EnvelopeV2 {
  version: typeof OS_SNAPSHOT_VERSION;
  scope: OsSnapshotScope;
  platform: NodeJS.Platform;
  revision: number;
  createdAt: string;
  pid: number;
  reason: string;
  redacted: string[];
  cipher: {
    alg: typeof CIPHER_ALGORITHM;
    iv: string;
    tag: string;
    data: string;
  };
}

export interface DecryptedPayload {
  before: Record<string, string>;
  changes: OsSnapshotChanges;
}

export function scopeOf(scope: string): OsSnapshotScope {
  if (scope === "user" || scope === "sys") return scope;
  throw new Error(`unsupported snapshot scope: ${String(scope)}`);
}

export function clampKeep(keep: number | undefined): number {
  if (keep === undefined || !Number.isFinite(keep)) return DEFAULT_SNAPSHOT_KEEP;
  return Math.min(MAX_SNAPSHOT_KEEP, Math.max(1, Math.trunc(keep)));
}

/** Directory that holds every scope's snapshots. */
export function snapshotDir(dataDir: string): string {
  return join(resolve(dataDir), OS_SNAPSHOT_DIR);
}

/** Path of the per-data-directory snapshot encryption key. */
export function snapshotKeyPath(dataDir: string): string {
  return join(snapshotDir(dataDir), OS_SNAPSHOT_KEY_FILE);
}

/** File name of one snapshot; padding keeps lexical and numeric order aligned. */
export function snapshotFileName(scope: OsSnapshotScope, revision: number): string {
  return `${scope}-${String(revision).padStart(6, "0")}.json`;
}

function digest(value: string): string {
  return `sha256:${createHash("sha256").update(value, "utf8").digest("hex")}`;
}

/** Replace credential-like values with a stable digest. */
export function redactSnapshotBefore(before: Readonly<Record<string, string>>): {
  values: Record<string, string>;
  redacted: string[];
} {
  const values: Record<string, string> = {};
  const redacted: string[] = [];
  for (const key of Object.keys(before).sort()) {
    const value = before[key]!;
    if (isSecretName(key)) {
      values[key] = digest(value);
      redacted.push(key);
    } else {
      values[key] = value;
    }
  }
  return { values, redacted };
}

function isValidMeta(record: {
  scope?: unknown;
  revision?: unknown;
  createdAt?: unknown;
  pid?: unknown;
  reason?: unknown;
  redacted?: unknown;
  changes?: unknown;
}): boolean {
  return (
    (record.scope === "user" || record.scope === "sys") &&
    typeof record.revision === "number" &&
    Number.isInteger(record.revision) &&
    record.revision > 0 &&
    typeof record.createdAt === "string" &&
    typeof record.pid === "number" &&
    typeof record.reason === "string" &&
    Array.isArray(record.redacted) &&
    record.redacted.every((item) => typeof item === "string")
  );
}

export function isLegacyRecord(value: unknown): value is OsSnapshotRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<OsSnapshotRecord>;
  if (record.version !== LEGACY_OS_SNAPSHOT_VERSION) return false;
  if (!isValidMeta(record)) return false;
  if (!record.before || typeof record.before !== "object" || Array.isArray(record.before)) {
    return false;
  }
  const before = record.before as Record<string, unknown>;
  if (!Object.values(before).every((item) => typeof item === "string")) return false;
  const changes = record.changes as { set?: unknown; unset?: unknown } | undefined;
  return (
    !!changes &&
    Array.isArray(changes.set) &&
    Array.isArray(changes.unset) &&
    changes.set.every((item) => typeof item === "string") &&
    changes.unset.every((item) => typeof item === "string")
  );
}

export function isEnvelope(value: unknown): value is EnvelopeV2 {
  if (!value || typeof value !== "object") return false;
  const envelope = value as Partial<EnvelopeV2>;
  if (envelope.version !== OS_SNAPSHOT_VERSION) return false;
  if (!isValidMeta(envelope)) return false;
  const cipher = envelope.cipher as Partial<EnvelopeV2["cipher"]> | undefined;
  return (
    !!cipher &&
    cipher.alg === CIPHER_ALGORITHM &&
    typeof cipher.iv === "string" &&
    typeof cipher.tag === "string" &&
    typeof cipher.data === "string"
  );
}

export function envelopeAad(meta: {
  version: number;
  scope: string;
  platform: string;
  revision: number;
  createdAt: string;
  pid: number;
  reason: string;
  redacted: readonly string[];
}): Buffer {
  return Buffer.from(
    JSON.stringify([
      meta.version,
      meta.scope,
      meta.platform,
      meta.revision,
      meta.createdAt,
      meta.pid,
      meta.reason,
      meta.redacted,
    ]),
    "utf8",
  );
}
