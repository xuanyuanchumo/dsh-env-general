// R43: OS snapshot persistence, pruning, discovery and restore planning.
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { isPathKey } from "dsh-env-core";
import { isProtectedKey } from "./safety.js";
import {
  DEFAULT_SNAPSHOT_KEEP,
  OS_SNAPSHOT_VERSION,
  clampKeep,
  isEnvelope,
  isLegacyRecord,
  redactSnapshotBefore,
  scopeOf,
  snapshotDir,
  snapshotFileName,
  type EnvelopeV2,
  type OsRestorePlan,
  type OsSnapshotInput,
  type OsSnapshotMeta,
  type OsSnapshotOptions,
  type OsSnapshotRecord,
  type OsSnapshotScope,
} from "./snapshot-types.js";
import {
  decryptEnvelope,
  encryptPayload,
  ensureSnapshotDir,
  existingRevisions,
  loadOrCreateSnapshotKey,
  readSnapshotFileText,
  readSnapshotKeyIfPresent,
  writeTempAndPublish,
  writeTempReplace,
} from "./snapshot-codec.js";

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
