/**
 * R1/R8: durable pre-write snapshots of operating-system environment scopes.
 *
 * The in-memory rollback path in `EnvSystemService.write` is enough while the
 * process stays alive. A crash between two registry keys or between two POSIX
 * profile rewrites leaves no record of what the scope looked like before. This
 * module writes one compact snapshot per write to
 * `<dataDir>/os-snapshots/<scope>-<revision>.json` before the provider runs:
 *
 * - **Bounded**: only the newest `keep` revisions per scope are retained.
 * - **Private**: the directory is created `0700`, files are created `0600` with
 *   exclusive create, and are never world-readable.
 * - **Encrypted at rest (v2)**: values and change lists are sealed with
 *   AES-256-GCM using a per-data-directory key stored `0600` next to the
 *   snapshots. Encryption/authentication binds the public metadata (scope,
 *   revision, timestamp…) as AAD, so swapping files or editing metadata fails
 *   authentication. Legacy v1 plaintext records stay readable.
 * - **Atomic publish**: the ciphertext is written to a private temp file and
 *   linked into place with exclusive semantics, so readers never observe a
 *   half-written snapshot; filesystems without hard links fall back to `wx`.
 * - **Non-secret**: variables whose names look like credentials are stored as
 *   `sha256:<hex>` digests before encryption, so equality can still be verified
 *   without persisting the secret to disk.
 * - **Advisory**: a snapshot failure must never block a guarded write; the
 *   caller surfaces it as a warning instead.
 * @module dsh-env-system/snapshot
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, link, lstat, mkdir, open, readdir, rename, rm, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isPathKey } from "dsh-env-core";
import { isSecretName } from "./sanitize.js";
import { isProtectedKey } from "./safety.js";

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

const KEY_VERSION = 1;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const CIPHER_ALGORITHM = "aes-256-gcm";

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

interface EnvelopeV2 {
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

interface DecryptedPayload {
  before: Record<string, string>;
  changes: OsSnapshotChanges;
}

function scopeOf(scope: string): OsSnapshotScope {
  if (scope === "user" || scope === "sys") return scope;
  throw new Error(`unsupported snapshot scope: ${String(scope)}`);
}

function clampKeep(keep: number | undefined): number {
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

function isLegacyRecord(value: unknown): value is OsSnapshotRecord {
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

function isEnvelope(value: unknown): value is EnvelopeV2 {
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

function envelopeAad(meta: {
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

function parseSnapshotKey(text: string): Buffer {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("snapshot key file is corrupt");
  }
  const body = parsed as { version?: unknown; key?: unknown } | null;
  if (!body || body.version !== KEY_VERSION || typeof body.key !== "string") {
    throw new Error("snapshot key file is corrupt");
  }
  const key = Buffer.from(body.key, "base64");
  if (key.length !== KEY_BYTES) throw new Error("snapshot key file is corrupt");
  return key;
}

async function snapshotNames(dir: string): Promise<string[]> {
  try {
    const info = await lstat(dir);
    // Fail closed on a symlinked snapshot root: reads must never be redirected
    // outside the plugin data directory. A regular file at the snapshot path is
    // a real misconfiguration and keeps rejecting so callers can surface it.
    if (info.isSymbolicLink()) return [];
    if (!info.isDirectory()) throw new Error("snapshot directory is not a directory");
    return await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function readSnapshotFileText(dir: string, name: string): Promise<string | undefined> {
  try {
    const dirInfo = await lstat(dir);
    if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) return undefined;
    const path = join(dir, name);
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_SNAPSHOT_BYTES) {
      return undefined;
    }
    const flags =
      process.platform === "win32"
        ? constants.O_RDONLY
        : constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
    let handle;
    try {
      handle = await open(path, flags);
    } catch {
      return undefined;
    }
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_SNAPSHOT_BYTES) return undefined;
      const text = await handle.readFile("utf8");
      return Buffer.byteLength(text, "utf8") > MAX_SNAPSHOT_BYTES ? undefined : text;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

async function hasEncryptedSnapshots(dir: string): Promise<boolean> {
  for (const name of await snapshotNames(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const text = await readSnapshotFileText(dir, name);
      if (text === undefined) continue;
      const parsed = JSON.parse(text) as { version?: unknown };
      if (parsed?.version === OS_SNAPSHOT_VERSION) return true;
    } catch {
      // A corrupt or partial file cannot be decrypted either way; ignore it.
    }
  }
  return false;
}

async function snapshotDirInfo(dir: string) {
  try {
    const info = await lstat(dir);
    if (info.isSymbolicLink()) throw new Error("snapshot directory must not be a symlink");
    if (!info.isDirectory()) throw new Error("snapshot directory is not a directory");
    return info;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function ensureSnapshotDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await snapshotDirInfo(dir);
  if (info === undefined) throw new Error("snapshot directory is not a directory");
  // Tighten an existing permissive directory on POSIX, mirroring the key file
  // hardening in R14. Windows inherits ACLs from the private data directory.
  if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
    try {
      await chmod(dir, 0o700);
    } catch {
      // Best-effort tightening; the private data directory remains the boundary.
    }
  }
}

/**
 * Read the key file without following links and tighten POSIX permissions.
 *
 * A symlinked key is rejected instead of followed so a local attacker cannot
 * redirect key reads to another file; permissive modes are narrowed back to
 * `0600` on a best-effort basis. Missing keys return `undefined` so callers
 * can decide between creating one and failing closed.
 */
async function readSnapshotKeyMaterial(dataDir: string): Promise<Buffer | undefined> {
  const path = snapshotKeyPath(dataDir);
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (info.isSymbolicLink()) throw new Error("snapshot key file must not be a symlink");
  if (!info.isFile()) throw new Error("snapshot key file is corrupt");
  if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
    try {
      await chmod(path, 0o600);
    } catch {
      // Best-effort tightening; the contents are still validated below.
    }
  }
  const flags =
    process.platform === "win32"
      ? constants.O_RDONLY
      : constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  let handle;
  try {
    handle = await open(path, flags);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") {
      throw new Error("snapshot key file must not be a symlink");
    }
    throw error;
  }
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size > MAX_SNAPSHOT_KEY_BYTES) {
      throw new Error("snapshot key file is corrupt");
    }
    return parseSnapshotKey(await handle.readFile("utf8"));
  } finally {
    await handle.close();
  }
}

/**
 * Load the per-directory snapshot key, creating it on first use.
 *
 * The key is created with exclusive create (`wx`, mode 0600) so concurrent
 * first writers do not overwrite each other. If a key is missing while
 * encrypted snapshots already exist, the function refuses to mint a new key:
 * silently generating one would make every existing encrypted snapshot
 * undecryptable.
 */
export async function loadOrCreateSnapshotKey(dataDir: string): Promise<Buffer> {
  const dir = snapshotDir(dataDir);
  await ensureSnapshotDir(dir);
  const existingKey = await readSnapshotKeyMaterial(dataDir);
  if (existingKey !== undefined) return existingKey;
  if (await hasEncryptedSnapshots(dir)) {
    throw new Error(
      "snapshot key is missing while encrypted snapshots exist; refusing to create a new key",
    );
  }
  const path = snapshotKeyPath(dataDir);
  const material = randomBytes(KEY_BYTES);
  const body = `${JSON.stringify({
    version: KEY_VERSION,
    key: material.toString("base64"),
    createdAt: new Date().toISOString(),
  })}\n`;
  try {
    const handle = await open(path, "wx", 0o600);
    try {
      await handle.writeFile(body, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    return material;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const raced = await readSnapshotKeyMaterial(dataDir);
    if (raced === undefined) throw new Error("snapshot key file is corrupt");
    return raced;
  }
}

async function readSnapshotKeyIfPresent(dataDir: string): Promise<Buffer | undefined> {
  try {
    return await readSnapshotKeyMaterial(dataDir);
  } catch {
    return undefined;
  }
}

function encryptPayload(
  meta: Omit<EnvelopeV2, "cipher">,
  payload: DecryptedPayload,
  key: Buffer,
): EnvelopeV2["cipher"] {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(CIPHER_ALGORITHM, key, iv);
  cipher.setAAD(envelopeAad(meta));
  const plain = Buffer.from(JSON.stringify(payload), "utf8");
  const data = Buffer.concat([cipher.update(plain), cipher.final()]);
  return {
    alg: CIPHER_ALGORITHM,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
}

function decryptEnvelope(envelope: EnvelopeV2, key: Buffer): OsSnapshotRecord | undefined {
  try {
    const iv = Buffer.from(envelope.cipher.iv, "base64");
    const tag = Buffer.from(envelope.cipher.tag, "base64");
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) return undefined;
    const decipher = createDecipheriv(CIPHER_ALGORITHM, key, iv);
    decipher.setAAD(envelopeAad(envelope));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([
      decipher.update(Buffer.from(envelope.cipher.data, "base64")),
      decipher.final(),
    ]).toString("utf8");
    const payload = JSON.parse(plain) as { before?: unknown; changes?: unknown };
    if (!payload.before || typeof payload.before !== "object" || Array.isArray(payload.before)) {
      return undefined;
    }
    const before: Record<string, string> = {};
    for (const [key, value] of Object.entries(payload.before as Record<string, unknown>)) {
      if (typeof value !== "string") return undefined;
      before[key] = value;
    }
    const changes = payload.changes as { set?: unknown; unset?: unknown } | undefined;
    if (
      !changes ||
      !Array.isArray(changes.set) ||
      !Array.isArray(changes.unset) ||
      !changes.set.every((item) => typeof item === "string") ||
      !changes.unset.every((item) => typeof item === "string")
    ) {
      return undefined;
    }
    return {
      version: OS_SNAPSHOT_VERSION,
      scope: envelope.scope,
      platform: envelope.platform,
      revision: envelope.revision,
      createdAt: envelope.createdAt,
      pid: envelope.pid,
      reason: envelope.reason,
      before,
      redacted: [...envelope.redacted],
      changes: { set: [...changes.set], unset: [...changes.unset] },
    };
  } catch {
    return undefined;
  }
}

/**
 * Parse and validate one snapshot payload.
 *
 * Legacy v1 plaintext records parse without a key. Encrypted v2 records need
 * `key`; without it (or when authentication fails) the function returns
 * `undefined`, matching the malformed-input contract.
 */
export function parseOsSnapshot(text: string, key?: Buffer): OsSnapshotRecord | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (isLegacyRecord(parsed)) return parsed;
  if (!isEnvelope(parsed)) return undefined;
  if (key === undefined) return undefined;
  return decryptEnvelope(parsed, key);
}

async function existingRevisions(dir: string, scope: OsSnapshotScope): Promise<number[]> {
  const prefix = `${scope}-`;
  const revisions: number[] = [];
  for (const name of await snapshotNames(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
    const revision = Number.parseInt(name.slice(prefix.length, -".json".length), 10);
    if (Number.isInteger(revision) && revision > 0) revisions.push(revision);
  }
  return revisions.sort((a, b) => b - a);
}

async function writeExclusiveFile(file: string, body: string): Promise<void> {
  const handle = await open(file, "wx", 0o600);
  try {
    await handle.writeFile(body, "utf8");
    await handle.sync();
  } catch (error) {
    try {
      await handle.close();
    } catch {
      // The handle may already be closed by the failed write.
    }
    try {
      await unlink(file);
    } catch {
      // A partial file that cannot be removed is ignored by list/read.
    }
    throw error;
  }
  await handle.close();
}

/**
 * Write `body` to a private temp file, sync it, then publish it at `file`
 * without ever exposing a partially written target. Hard links give atomic
 * exclusive publish; filesystems without hard links fall back to `wx`.
 */
async function writeTempAndPublish(
  dir: string,
  file: string,
  body: string,
): Promise<"ok" | "exists"> {
  const tmp = join(dir, `.${randomUUID().slice(0, 8)}.snapshot.tmp`);
  try {
    await writeExclusiveFile(tmp, body);
    try {
      await link(tmp, file);
      return "ok";
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") return "exists";
      if (
        code !== "EPERM" &&
        code !== "ENOSYS" &&
        code !== "ENOTSUP" &&
        code !== "EOPNOTSUPP" &&
        code !== "EXDEV" &&
        code !== "EACCES"
      ) {
        throw error;
      }
      try {
        await writeExclusiveFile(file, body);
        return "ok";
      } catch (fallbackError) {
        if ((fallbackError as NodeJS.ErrnoException).code === "EEXIST") return "exists";
        throw fallbackError;
      }
    }
  } finally {
    try {
      await unlink(tmp);
    } catch {
      // Best-effort cleanup of the publish temp file.
    }
  }
}

/**
 * Replace an existing snapshot atomically via a synced temp file and rename.
 *
 * Used only for in-place format migration of records already owned by this
 * module; new snapshots keep exclusive publish via {@link writeTempAndPublish}.
 */
async function writeTempReplace(dir: string, file: string, body: string): Promise<void> {
  const tmp = join(dir, `.${randomUUID().slice(0, 8)}.snapshot.tmp`);
  try {
    await writeExclusiveFile(tmp, body);
    await rename(tmp, file);
  } finally {
    try {
      await unlink(tmp);
    } catch {
      // Best-effort cleanup when rename succeeded or failed before committing.
    }
  }
}

/**
 * Upgrade legacy plaintext (v1) snapshots of one scope to encrypted v2.
 *
 * Migration runs lazily before the next write of the same scope. Each record
 * is re-encrypted with the data-directory key and replaced atomically; a file
 * that cannot be replaced is left readable in legacy form rather than lost.
 * Returns the number of snapshots successfully migrated.
 */
export async function migrateLegacySnapshots(
  dataDir: string,
  scopeInput: OsSnapshotScope,
  existingKey?: Buffer,
): Promise<number> {
  const scope = scopeOf(scopeInput);
  const dir = snapshotDir(dataDir);
  await ensureSnapshotDir(dir);
  const key = existingKey ?? (await loadOrCreateSnapshotKey(dataDir));
  let migrated = 0;
  for (const revision of await existingRevisions(dir, scope)) {
    const fileName = snapshotFileName(scope, revision);
    const file = join(dir, fileName);
    const text = await readSnapshotFileText(dir, fileName);
    if (text === undefined) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    if (!isLegacyRecord(parsed) || parsed.scope !== scope || parsed.revision !== revision) {
      continue;
    }
    const meta: Omit<EnvelopeV2, "cipher"> = {
      version: OS_SNAPSHOT_VERSION,
      scope: parsed.scope,
      platform: parsed.platform,
      revision: parsed.revision,
      createdAt: parsed.createdAt,
      pid: parsed.pid,
      reason: parsed.reason,
      redacted: parsed.redacted,
    };
    const envelope: EnvelopeV2 = {
      ...meta,
      cipher: encryptPayload(meta, { before: parsed.before, changes: parsed.changes }, key),
    };
    try {
      await writeTempReplace(dir, file, `${JSON.stringify(envelope)}\n`);
      migrated += 1;
    } catch {
      // Leave the legacy record readable if it cannot be replaced right now.
    }
  }
  return migrated;
}

/**
 * Persist the pre-write values of one scope and prune older revisions.
 *
 * Legacy plaintext snapshots of the same scope are migrated to encrypted v2
 * before the new revision is allocated. The ciphertext is published
 * atomically; revision allocation retries on `EEXIST` so callers never
 * overwrite an existing snapshot even if they race outside the scope lock.
 */
export async function writeOsSnapshot(
  dataDir: string,
  input: OsSnapshotInput,
  options: OsSnapshotOptions = {},
): Promise<OsSnapshotRecord> {
  const scope = scopeOf(input.scope);
  const keep = clampKeep(options.keep);
  const dir = snapshotDir(dataDir);
  await ensureSnapshotDir(dir);
  const key = await loadOrCreateSnapshotKey(dataDir);
  try {
    await migrateLegacySnapshots(dataDir, scope, key);
  } catch {
    // Migration is best-effort; a new encrypted revision still proceeds.
  }
  const { values, redacted } = redactSnapshotBefore(input.before);
  const existing = await existingRevisions(dir, scope);
  let revision = (existing[0] ?? 0) + 1;

  let record: OsSnapshotRecord | undefined;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate: OsSnapshotRecord = {
      version: OS_SNAPSHOT_VERSION,
      scope,
      platform: input.platform,
      revision,
      createdAt: new Date().toISOString(),
      pid: process.pid,
      reason: input.reason ?? "write",
      before: values,
      redacted,
      changes: {
        set: [...input.changes.set],
        unset: [...input.changes.unset],
      },
    };
    const meta: Omit<EnvelopeV2, "cipher"> = {
      version: OS_SNAPSHOT_VERSION,
      scope,
      platform: candidate.platform,
      revision: candidate.revision,
      createdAt: candidate.createdAt,
      pid: candidate.pid,
      reason: candidate.reason,
      redacted: candidate.redacted,
    };
    const envelope: EnvelopeV2 = {
      ...meta,
      cipher: encryptPayload(meta, { before: candidate.before, changes: candidate.changes }, key),
    };
    const file = join(dir, snapshotFileName(scope, revision));
    const outcome = await writeTempAndPublish(dir, file, `${JSON.stringify(envelope)}\n`);
    if (outcome === "ok") {
      record = candidate;
      break;
    }
    revision += 1;
  }
  if (!record) {
    throw new Error(`could not allocate a snapshot revision for ${scope}`);
  }

  await pruneOsSnapshots(dataDir, scope, keep);
  return record;
}

/** Delete all but the newest `keep` snapshots of one scope. */
export async function pruneOsSnapshots(
  dataDir: string,
  scopeInput: OsSnapshotScope,
  keep: number = DEFAULT_SNAPSHOT_KEEP,
): Promise<number> {
  const scope = scopeOf(scopeInput);
  const limit = clampKeep(keep);
  const dir = snapshotDir(dataDir);
  const revisions = await existingRevisions(dir, scope);
  let removed = 0;
  for (const revision of revisions.slice(limit)) {
    try {
      await rm(join(dir, snapshotFileName(scope, revision)), { force: true });
      removed += 1;
    } catch {
      // Pruning is housekeeping; an unremovable old snapshot must not fail a write.
    }
  }
  return removed;
}

interface KeyCache {
  loaded: boolean;
  key?: Buffer;
}

async function loadRecord(
  dataDir: string,
  dir: string,
  file: string,
  cache: KeyCache,
): Promise<{ record: OsSnapshotRecord; bytes: number } | undefined> {
  const text = await readSnapshotFileText(dir, file);
  if (text === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (isLegacyRecord(parsed)) return { record: parsed, bytes: Buffer.byteLength(text, "utf8") };
  if (!isEnvelope(parsed)) return undefined;
  if (!cache.loaded) {
    cache.loaded = true;
    cache.key = await readSnapshotKeyIfPresent(dataDir);
  }
  if (!cache.key) return undefined;
  const record = decryptEnvelope(parsed, cache.key);
  return record === undefined ? undefined : { record, bytes: Buffer.byteLength(text, "utf8") };
}

/**
 * Values-free summaries of retained snapshots, newest first.
 *
 * Encrypted snapshots are authenticated before being listed; a tampered,
 * truncated, or undecryptable entry is skipped so the report never advertises
 * a restore point that cannot be used.
 */
export async function listOsSnapshots(
  dataDir: string,
  scope?: OsSnapshotScope,
): Promise<OsSnapshotMeta[]> {
  const dir = snapshotDir(dataDir);
  const scopes: OsSnapshotScope[] = scope ? [scope] : ["user", "sys"];
  const cache: KeyCache = { loaded: false };
  const metas: OsSnapshotMeta[] = [];
  for (const item of scopes) {
    for (const revision of await existingRevisions(dir, item)) {
      const loaded = await loadRecord(dataDir, dir, snapshotFileName(item, revision), cache);
      if (!loaded || loaded.record.scope !== item) continue;
      const { record, bytes } = loaded;
      metas.push({
        scope: item,
        revision: record.revision,
        createdAt: record.createdAt,
        reason: record.reason,
        bytes,
        keys: Object.keys(record.before).length,
        redacted: record.redacted.length,
      });
    }
  }
  return metas.sort((a, b) => {
    if (a.scope !== b.scope) return a.scope === "user" ? -1 : 1;
    return b.revision - a.revision;
  });
}

/** Load one snapshot record; returns undefined when missing, malformed or unreadable. */
export async function readOsSnapshot(
  dataDir: string,
  scopeInput: OsSnapshotScope,
  revision: number,
): Promise<OsSnapshotRecord | undefined> {
  const scope = scopeOf(scopeInput);
  if (!Number.isInteger(revision) || revision <= 0) return undefined;
  const dir = snapshotDir(dataDir);
  const cache: KeyCache = { loaded: false };
  const loaded = await loadRecord(dataDir, dir, snapshotFileName(scope, revision), cache);
  if (!loaded || loaded.record.scope !== scope) return undefined;
  return loaded.record;
}

/** Load the newest valid snapshot of one scope. */
export async function readLatestOsSnapshot(
  dataDir: string,
  scope: OsSnapshotScope,
): Promise<OsSnapshotRecord | undefined> {
  const dir = snapshotDir(dataDir);
  for (const revision of await existingRevisions(dir, scope)) {
    const record = await readOsSnapshot(dataDir, scope, revision);
    if (record) return record;
  }
  return undefined;
}

/**
 * Compute the guarded write that restores one snapshot over `current`.
 *
 * Redacted credentials are never restored (their digest is not the secret);
 * protected variables that drifted since the snapshot are skipped instead of
 * failing the whole restore; PATH is never removed even when the snapshot
 * predates it. The caller still runs the normal write guard on the result.
 */
export function planOsRestore(
  record: OsSnapshotRecord,
  current: Readonly<Record<string, string>>,
  platform: NodeJS.Platform,
): OsRestorePlan {
  const windows = platform === "win32";
  const normalize = (key: string): string => (windows ? key.toLowerCase() : key);
  const currentByKey = new Map<string, string>();
  for (const key of Object.keys(current)) currentByKey.set(normalize(key), key);
  const snapshotKeys = new Set(Object.keys(record.before).map(normalize));
  const redacted = new Set(record.redacted);
  const plan: OsRestorePlan = { set: {}, unset: [], skippedRedacted: [], warnings: [] };

  for (const key of Object.keys(record.before)) {
    if (redacted.has(key)) {
      plan.skippedRedacted.push(key);
      plan.warnings.push(`snapshot value for ${key} was redacted; it cannot be restored`);
      continue;
    }
    const value = record.before[key]!;
    const currentKey = currentByKey.get(normalize(key));
    if (isProtectedKey(platform, key)) {
      if (currentKey === undefined || current[currentKey] !== value) {
        plan.warnings.push(`protected variable ${key} changed since snapshot; skipped`);
      }
      continue;
    }
    if (currentKey === undefined) {
      plan.set[key] = value;
    } else if (current[currentKey] !== value) {
      plan.set[currentKey] = value;
    }
  }

  for (const key of Object.keys(current)) {
    if (snapshotKeys.has(normalize(key))) continue;
    if (isPathKey(key, windows)) {
      plan.warnings.push(
        `PATH is not present in snapshot #${record.revision}; refusing to remove it`,
      );
      continue;
    }
    if (isProtectedKey(platform, key)) {
      plan.warnings.push(
        `protected variable ${key} was added after snapshot #${record.revision}; skipped`,
      );
      continue;
    }
    plan.unset.push(key);
  }
  return plan;
}
