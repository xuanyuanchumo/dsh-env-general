/**
 * R1: durable pre-write snapshots of operating-system environment scopes.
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
 * - **Non-secret**: variables whose names look like credentials are stored as
 *   `sha256:<hex>` digests, so equality can still be verified without writing
 *   the secret to disk.
 * - **Advisory**: a snapshot failure must never block a guarded write; the
 *   caller surfaces it as a warning instead.
 * @module dsh-env-system/snapshot
 */

import { createHash } from "node:crypto";
import { mkdir, open, readFile, readdir, rm, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isSecretName } from "./sanitize.js";

/** Directory under the plugin data directory that holds OS snapshots. */
export const OS_SNAPSHOT_DIR = "os-snapshots";

/** Current snapshot record version. */
export const OS_SNAPSHOT_VERSION = 1;

/** Revisions kept per scope by default and the hard upper bound. */
export const DEFAULT_SNAPSHOT_KEEP = 5;
export const MAX_SNAPSHOT_KEEP = 50;

/** Scope names a snapshot can describe. */
export type OsSnapshotScope = "user" | "sys";

/** Keys touched by one write; values live only in `before`. */
export interface OsSnapshotChanges {
  set: readonly string[];
  unset: readonly string[];
}

/** One persisted pre-write snapshot. */
export interface OsSnapshotRecord {
  version: 1;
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

function isRecord(value: unknown): value is OsSnapshotRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<OsSnapshotRecord>;
  return (
    record.version === OS_SNAPSHOT_VERSION &&
    (record.scope === "user" || record.scope === "sys") &&
    typeof record.revision === "number" &&
    Number.isInteger(record.revision) &&
    record.revision > 0 &&
    typeof record.createdAt === "string" &&
    typeof record.pid === "number" &&
    typeof record.reason === "string" &&
    !!record.before &&
    typeof record.before === "object" &&
    Array.isArray(record.redacted) &&
    !!record.changes &&
    Array.isArray(record.changes.set) &&
    Array.isArray(record.changes.unset)
  );
}

/** Parse and validate one snapshot payload; returns undefined when malformed. */
export function parseOsSnapshot(text: string): OsSnapshotRecord | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function existingRevisions(dir: string, scope: OsSnapshotScope): Promise<number[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const prefix = `${scope}-`;
  const revisions: number[] = [];
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
    const revision = Number.parseInt(name.slice(prefix.length, -".json".length), 10);
    if (Number.isInteger(revision) && revision > 0) revisions.push(revision);
  }
  return revisions.sort((a, b) => b - a);
}

/**
 * Persist the pre-write values of one scope and prune older revisions.
 *
 * Exclusive create (`wx`) makes two concurrent writers pick different
 * revisions instead of silently overwriting each other; callers normally hold
 * the scope lock, so a retry loop is only a second line of defence.
 */
export async function writeOsSnapshot(
  dataDir: string,
  input: OsSnapshotInput,
  options: OsSnapshotOptions = {},
): Promise<OsSnapshotRecord> {
  const scope = scopeOf(input.scope);
  const keep = clampKeep(options.keep);
  const dir = snapshotDir(dataDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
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
    const file = join(dir, snapshotFileName(scope, revision));
    try {
      const handle = await open(file, "wx", 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(candidate)}\n`, "utf8");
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
          // A partial snapshot that cannot be removed is ignored by list/read.
        }
        throw error;
      }
      await handle.close();
      record = candidate;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      revision += 1;
    }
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

/** Values-free summaries of retained snapshots, newest first. */
export async function listOsSnapshots(
  dataDir: string,
  scope?: OsSnapshotScope,
): Promise<OsSnapshotMeta[]> {
  const dir = snapshotDir(dataDir);
  const scopes: OsSnapshotScope[] = scope ? [scope] : ["user", "sys"];
  const metas: OsSnapshotMeta[] = [];
  for (const item of scopes) {
    for (const revision of await existingRevisions(dir, item)) {
      try {
        const text = await readFile(join(dir, snapshotFileName(item, revision)), "utf8");
        const record = parseOsSnapshot(text);
        if (!record || record.scope !== item) continue;
        metas.push({
          scope: item,
          revision: record.revision,
          createdAt: record.createdAt,
          reason: record.reason,
          bytes: Buffer.byteLength(text, "utf8"),
          keys: Object.keys(record.before).length,
          redacted: record.redacted.length,
        });
      } catch {
        // A snapshot that vanished or cannot be read is skipped, not fatal.
      }
    }
  }
  return metas.sort((a, b) => {
    if (a.scope !== b.scope) return a.scope === "user" ? -1 : 1;
    return b.revision - a.revision;
  });
}

/** Load one snapshot record; returns undefined when missing or malformed. */
export async function readOsSnapshot(
  dataDir: string,
  scopeInput: OsSnapshotScope,
  revision: number,
): Promise<OsSnapshotRecord | undefined> {
  const scope = scopeOf(scopeInput);
  if (!Number.isInteger(revision) || revision <= 0) return undefined;
  try {
    const text = await readFile(
      join(snapshotDir(dataDir), snapshotFileName(scope, revision)),
      "utf8",
    );
    return parseOsSnapshot(text);
  } catch {
    return undefined;
  }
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
