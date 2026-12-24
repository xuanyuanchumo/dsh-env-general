// R43: EnvSystemService write domain operations.
import { EnvError, ErrorCode, isPathKey } from "dsh-env-core";
import { guardSystemWrite } from "./safety.js";
import {
  DEFAULT_SNAPSHOT_KEEP,
  planOsRestore,
  readLatestOsSnapshot,
  readOsSnapshot,
  writeOsSnapshot,
} from "./snapshot.js";
import { withScopeLock } from "./scope-lock.js";
import { syncHostPath, type LivePathSyncReport } from "./host-env.js";
import type {
  SystemRestoreChanges,
  SystemRestoreOptions,
  SystemRestoreReport,
  SystemWrite,
  SystemWriteReport,
} from "./service-contract.js";
import type { SystemServiceHost } from "./system-service-host.js";
import { restoreChanges, messageOf } from "./system-service-helpers.js";

/** Apply changes to one OS scope and verify them. */
export async function write(
  host: SystemServiceHost,
  scope: "user" | "sys",
  changes: SystemWrite,
): Promise<void> {
  await host.writeReport(scope, changes);
}

/**
 * Apply changes to one OS scope with the full defence-in-depth chain and
 * return non-fatal details (snapshot revision, guard warnings).
 *
 * Order: scope policy → first guard pass (fail fast before waiting) →
 * scope lock (R3) → re-read inside the lock → second guard pass against the
 * locked read → persisted pre-write snapshot (R1) → provider write with
 * read-back → in-memory restore on failure.
 */
export async function writeReport(
  host: SystemServiceHost,
  scope: "user" | "sys",
  changes: SystemWrite,
): Promise<SystemWriteReport> {
  if (scope === "sys" && !host.machineAllowed()) {
    throw new EnvError(
      ErrorCode.scopeNotWritable,
      "system scope is disabled; enable machine writes from the panel in an elevated DSH process (or use the user scope to edit the current-user environment without administrator rights)",
    );
  }
  if (host.deps.platform !== "win32" && scope === "sys") {
    throw new EnvError(
      ErrorCode.scopeNotWritable,
      "system scope is not supported on this platform",
    );
  }
  const guardOptions = {
    protectCriticalKeys: host.config.protectCriticalKeys,
    allowPathShrink: changes.allowPathShrink === true,
  };
  const before = await host.read(scope);
  // One policy for every provider: critical variables, single-line values,
  // size limits, and PATH invariants. The guard reads `before` so an
  // idempotent rewrite of a protected key stays allowed.
  guardSystemWrite(host.deps.platform, changes, before, guardOptions);

  const dataDir = host.dataDir();
  const perform = async (): Promise<SystemWriteReport> => {
    // Re-read once the lock is held: another process may have written
    // between the first read and lock acquisition, and both the guard and
    // the rollback restore must compare against the latest value.
    const base = dataDir !== undefined ? await host.read(scope) : before;
    const warnings =
      dataDir !== undefined
        ? guardSystemWrite(host.deps.platform, changes, base, guardOptions)
        : [];
    let snapshot: SystemWriteReport["snapshot"];
    if (dataDir !== undefined) {
      try {
        const record = await writeOsSnapshot(
          dataDir,
          {
            scope,
            platform: host.deps.platform,
            before: base,
            changes: { set: Object.keys(changes.set), unset: [...changes.unset] },
            reason: "write",
          },
          { keep: host.config.snapshotKeep ?? DEFAULT_SNAPSHOT_KEEP },
        );
        snapshot = { revision: record.revision, createdAt: record.createdAt };
      } catch (error) {
        // A snapshot is advisory: never block a guarded write because the
        // snapshot directory is full or read-only. The in-memory restore
        // still protects the current process.
        warnings.push(`pre-write snapshot failed: ${messageOf(error)}`);
      }
    }
    await host.commitWithRollback(scope, base, changes);
    const livePath = await host.syncLivePathAfterWrite(scope, base, changes);
    return {
      scope,
      ...(snapshot !== undefined ? { snapshot } : {}),
      warnings,
      ...(livePath !== undefined ? { livePath } : {}),
    };
  };
  if (dataDir === undefined) return perform();
  return withScopeLock(dataDir, scope, perform, host.lockOptions ?? {});
}

/**
 * Restore one retained snapshot over the current scope (R9/R15).
 *
 * The restore is a normal guarded write: the plan is computed from the
 * decrypted snapshot and the locked current read, then passed through
 * `guardSystemWrite`, preceded by a `restore:<rev>` snapshot, and rolled back
 * on failure. Redacted credential values cannot be reconstructed and are
 * skipped; protected variables that drifted are skipped with a warning.
 * Snapshots recorded on another platform are refused. With `dryRun: true`
 * the same validation and guard run, but no OS value or snapshot is written.
 */
export async function restoreOsSnapshot(
  host: SystemServiceHost,
  scope: "user" | "sys",
  revision?: number,
  options: SystemRestoreOptions = {},
): Promise<SystemRestoreReport> {
  const dryRun = options.dryRun === true;
  if (scope === "sys" && !host.machineAllowed()) {
    throw new EnvError(
      ErrorCode.scopeNotWritable,
      "system scope is disabled; enable machine writes from the panel in an elevated DSH process (or use the user scope to edit the current-user environment without administrator rights)",
    );
  }
  if (host.deps.platform !== "win32" && scope === "sys") {
    throw new EnvError(
      ErrorCode.scopeNotWritable,
      "system scope is not supported on this platform",
    );
  }
  if (revision !== undefined && (!Number.isInteger(revision) || revision <= 0)) {
    throw new EnvError(ErrorCode.valueInvalid, "snapshot revision must be a positive integer", {
      details: { reason: "invalid-revision", revision: String(revision) },
    });
  }
  const dataDir = host.dataDir();
  if (dataDir === undefined) {
    throw new EnvError(ErrorCode.providerFailed, "OS snapshot storage is unavailable on this host");
  }
  const guardOptions = {
    protectCriticalKeys: host.config.protectCriticalKeys,
    allowPathShrink: true,
  };
  const perform = async (): Promise<SystemRestoreReport> => {
    const record =
      revision === undefined
        ? await readLatestOsSnapshot(dataDir, scope)
        : await readOsSnapshot(dataDir, scope, revision);
    if (record === undefined) {
      throw new EnvError(
        ErrorCode.snapshotMissing,
        revision === undefined
          ? `no OS snapshot is available for ${scope}`
          : `OS snapshot #${revision} for ${scope} was not found or could not be decrypted`,
      );
    }
    if (record.platform !== host.deps.platform) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `OS snapshot #${record.revision} was recorded on ${record.platform} and cannot be restored on ${host.deps.platform}`,
        {
          details: {
            reason: "snapshot-platform",
            snapshot: record.platform,
            platform: host.deps.platform,
          },
        },
      );
    }
    const base = await host.read(scope);
    const plan = planOsRestore(record, base, host.deps.platform);
    const warnings = [...plan.warnings];
    const changes: SystemWrite = {
      set: plan.set,
      unset: plan.unset,
      allowPathShrink: true,
    };
    const planned: SystemRestoreChanges = {
      set: Object.keys(changes.set).sort(),
      unset: [...changes.unset].sort(),
    };
    if (planned.set.length === 0 && planned.unset.length === 0) {
      return {
        scope,
        restored: false,
        restoredFrom: record.revision,
        ...(dryRun ? { dryRun: true } : {}),
        changes: planned,
        warnings,
        skippedRedacted: plan.skippedRedacted,
      };
    }
    warnings.push(...guardSystemWrite(host.deps.platform, changes, base, guardOptions));
    if (dryRun) {
      return {
        scope,
        restored: false,
        restoredFrom: record.revision,
        dryRun: true,
        changes: planned,
        warnings,
        skippedRedacted: plan.skippedRedacted,
      };
    }
    let snapshot: SystemRestoreReport["snapshot"];
    try {
      const pre = await writeOsSnapshot(
        dataDir,
        {
          scope,
          platform: host.deps.platform,
          before: base,
          changes: { set: Object.keys(changes.set), unset: [...changes.unset] },
          reason: `restore:${record.revision}`,
        },
        { keep: host.config.snapshotKeep ?? DEFAULT_SNAPSHOT_KEEP },
      );
      snapshot = { revision: pre.revision, createdAt: pre.createdAt };
    } catch (error) {
      warnings.push(`pre-restore snapshot failed: ${messageOf(error)}`);
    }
    await host.commitWithRollback(scope, base, changes);
    const livePath = await host.syncLivePathAfterWrite(scope, base, changes);
    return {
      scope,
      restored: true,
      restoredFrom: record.revision,
      ...(snapshot !== undefined ? { snapshot } : {}),
      changes: planned,
      warnings,
      skippedRedacted: plan.skippedRedacted,
      ...(livePath !== undefined ? { livePath } : {}),
    };
  };
  return withScopeLock(dataDir, scope, perform, host.lockOptions ?? {});
}

/**
 * R36: add any OS PATH segments missing from the running DSH process without
 * writing the OS. Called by `syncSystemScope` when a requested PATH change
 * already matches the registry/profile (so no OS write occurs) but the host
 * process still carries a stale launch-time PATH.
 */
export async function reconcileHostPath(
  host: SystemServiceHost,
  scope: "user" | "sys",
): Promise<LivePathSyncReport | undefined> {
  if (!host.hostEnv) return undefined;
  const windows = host.deps.platform === "win32";
  try {
    const current = await host.read(scope);
    const entry = Object.entries(current).find(([key]) => isPathKey(key, windows));
    if (!entry) {
      return { updated: false, added: 0, removed: 0, reason: "empty-target" };
    }
    const other = await host.otherScopeValues(scope);
    return syncHostPath({
      platform: host.deps.platform,
      scope,
      before: {},
      set: { [entry[0]]: entry[1] },
      unset: [],
      hostEnv: host.hostEnv,
      ...(other !== undefined ? { otherScope: other } : {}),
    });
  } catch (error) {
    return {
      updated: false,
      added: 0,
      removed: 0,
      reason: "apply-failed",
      warnings: [`当前 DSH 进程 PATH 同步失败：${messageOf(error)}`],
    };
  }
}

export async function otherScopeValues(
  host: SystemServiceHost,
  scope: "user" | "sys",
): Promise<Record<string, string> | undefined> {
  if (!host.readOtherScope || host.deps.platform !== "win32") return undefined;
  try {
    return await host.readOtherScope(scope === "user" ? "sys" : "user");
  } catch {
    return undefined;
  }
}

export async function syncLivePathAfterWrite(
  host: SystemServiceHost,
  scope: "user" | "sys",
  base: Record<string, string>,
  changes: SystemWrite,
): Promise<LivePathSyncReport | undefined> {
  if (!host.hostEnv) return undefined;
  const windows = host.deps.platform === "win32";
  const touchesPath =
    Object.keys(changes.set).some((key) => isPathKey(key, windows)) ||
    changes.unset.some((key) => isPathKey(key, windows));
  if (!touchesPath) return undefined;
  try {
    const hasPathSet = Object.keys(changes.set).some((key) => isPathKey(key, windows));
    const other = hasPathSet ? await host.otherScopeValues(scope) : undefined;
    return syncHostPath({
      platform: host.deps.platform,
      scope,
      before: base,
      set: changes.set,
      unset: changes.unset,
      hostEnv: host.hostEnv,
      ...(other !== undefined ? { otherScope: other } : {}),
    });
  } catch (error) {
    return {
      updated: false,
      added: 0,
      removed: 0,
      reason: "apply-failed",
      warnings: [`当前 DSH 进程 PATH 同步失败：${messageOf(error)}`],
    };
  }
}

/** Provider write with read-back verification and in-memory rollback. */
export async function commitWithRollback(
  host: SystemServiceHost,
  scope: "user" | "sys",
  base: Record<string, string>,
  changes: SystemWrite,
): Promise<void> {
  try {
    await host.writeRaw(scope, changes);
  } catch (error) {
    const restore = restoreChanges(changes, base, host.deps.platform === "win32");
    try {
      await host.writeRaw(scope, restore);
    } catch (rollbackError) {
      const first = messageOf(error);
      const second = messageOf(rollbackError);
      throw new EnvError(
        ErrorCode.providerFailed,
        `OS write failed (${first}); automatic restore also failed (${second}). ` +
          "Inspect the scope before retrying.",
        { cause: error },
      );
    }
    const code = error instanceof EnvError ? error.code : ErrorCode.providerFailed;
    throw new EnvError(code, `${messageOf(error)}; previous values were restored`, {
      cause: error,
    });
  } finally {
    // A write (including a rollback) can change the registry or profile
    // even when it reports failure. Never let a pre-write snapshot survive it.
    host.inventoryCache.invalidate();
  }
}

export async function writeRaw(
  host: SystemServiceHost,
  scope: "user" | "sys",
  changes: SystemWrite,
): Promise<void> {
  if (host.deps.platform === "win32") {
    await host.deps.writeWindows(scope, changes);
    return;
  }
  await host.deps.writePosix(changes);
}
