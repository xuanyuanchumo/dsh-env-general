// R43: EnvService snapshots and rollback materialization.
import { createHash } from "node:crypto";
import { EnvError, ErrorCode } from "./errors.js";
import type { ApplyResult, EnvEntry, PathLedger, ScopeId, Snapshot } from "./types.js";
import { isSessionScope } from "./service-contract.js";
import type { CoreServiceHost } from "./core-service-host.js";

export function snapshotBlob(host: CoreServiceHost, snapshot: Snapshot): string {
  return `snapshots/${snapshot.digest ?? snapshot.ref}.json`;
}

export async function readSnapshot(
  host: CoreServiceHost,
  ref: string,
  required = true,
): Promise<Snapshot | undefined> {
  const snapshot = host.state.snapshots[ref];
  if (!snapshot) {
    if (!required) return undefined;
    throw new EnvError(ErrorCode.snapshotMissing, `snapshot not found: ${ref}`);
  }
  if (snapshot.entries) return structuredClone(snapshot);
  if (!host.blobs) {
    if (!required) return undefined;
    throw new EnvError(ErrorCode.snapshotMissing, `snapshot payload is unavailable: ${ref}`);
  }
  const text = await host.blobs.get(host.snapshotBlob(snapshot));
  if (!text) {
    if (!required) return undefined;
    throw new EnvError(ErrorCode.snapshotMissing, `snapshot payload is missing: ${ref}`);
  }
  const payload = JSON.parse(text) as {
    entries?: Record<string, EnvEntry>;
    ledger?: PathLedger;
  };
  return structuredClone({
    ...snapshot,
    entries: payload.entries ?? {},
    ledger: payload.ledger ?? snapshot.ledger,
  });
}

/**
 * Persist a content-addressed snapshot. Entries go to a blob when the store
 * provides one, keeping the state document small; otherwise they stay inline.
 */
export async function prepareSnapshot(
  host: CoreServiceHost,
  scope: ScopeId,
  entries: Record<string, EnvEntry>,
  reason: Snapshot["reason"] = "apply",
  protect?: string,
): Promise<string> {
  const ledger = structuredClone(host.state.ledgers[scope] ?? { managed: {}, order: [] });
  const payload = JSON.stringify({
    scope,
    entries: Object.keys(entries)
      .sort()
      .map((key) => {
        const entry = entries[key]!;
        return [
          key,
          {
            value: entry.value,
            kind: entry.kind,
            strategy: entry.strategy,
            priority: entry.priority,
          },
        ];
      }),
    ledger: {
      managed: Object.keys(ledger.managed)
        .sort()
        .map((key) => [key, ledger.managed[key]]),
      order: ledger.order,
    },
  });
  const digest = createHash("sha256").update(payload).digest("hex");
  const ref = `snap-${digest.slice(0, 16)}`;
  const existing = host.state.snapshots[ref];
  if (existing) {
    if (existing.entries) return ref;
    if (host.blobs && (await host.blobs.get(host.snapshotBlob(existing))) !== undefined) return ref;
  }
  const createdAt = host.stamp();
  const base: Snapshot = {
    ref,
    digest,
    scope,
    revision: host.state.revisions[scope] ?? 0,
    createdAt,
    keyCount: Object.keys(entries).length,
    ledger,
    reason,
  };
  if (host.blobs && !isSessionScope(scope)) {
    await host.blobs.put(host.snapshotBlob(base), JSON.stringify({ entries, ledger }));
    host.state.snapshots[ref] = base;
  } else {
    // Session snapshots stay in memory only; writing their payload to a blob
    // would put process-local values back on disk.
    host.state.snapshots[ref] = { ...base, entries: structuredClone(entries) };
  }
  const refs = Object.values(host.state.snapshots)
    .filter((item) => item.scope === scope)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  while (refs.length > host.config.maxSnapshots) {
    // A rollback is reading `protect`; evicting it here would leave the
    // journal's `after` ref dangling while the compensation snapshot is
    // still being created.
    const index = refs.findIndex((item) => item.ref !== protect);
    if (index < 0) break;
    const oldest = refs.splice(index, 1)[0];
    if (oldest) delete host.state.snapshots[oldest.ref];
  }
  await host.collectSnapshotBlobs();
  return ref;
}

/** Delete snapshot blobs that no scope metadata references any more. */
export async function collectSnapshotBlobs(host: CoreServiceHost): Promise<void> {
  if (!host.blobs) return;
  try {
    const referenced = new Set(
      Object.values(host.state.snapshots).map(
        (snapshot) => `snapshots/${snapshot.digest ?? snapshot.ref}.json`,
      ),
    );
    for (const name of await host.blobs.list("snapshots")) {
      if (!referenced.has(name)) await host.blobs.delete(name);
    }
  } catch {
    // GC is best-effort; a stale blob must not fail a committed write.
  }
}

/** Restore one snapshot as a new, itself undoable revision. */
export async function rollback(
  host: CoreServiceHost,
  ref: string,
  actor = "tool:env_rollback",
): Promise<ApplyResult> {
  await host.ready();
  return host.commits.run(() => host.commitRollback(ref, actor));
}

export async function commitRollback(
  host: CoreServiceHost,
  ref: string,
  actor: string,
): Promise<ApplyResult> {
  const snapshot = await host.readSnapshot(ref, true);
  const entries = snapshot.entries ?? {};
  const scope = snapshot.scope;
  const current = host.state.entries[scope] ?? {};
  const revisionBefore = host.state.revisions[scope] ?? 0;
  const diff = host.diffFor(scope, entries);
  const compensation = await host.prepareSnapshot(scope, current, "rollback", ref);
  const restore = {
    ledger: host.state.ledgers[scope],
    journal: [...host.state.journal],
    segments: structuredClone(host.state.journalSegments ?? {}),
    seq: host.state.seq,
  };
  try {
    host.state.entries[scope] = structuredClone(entries);
    if (snapshot.ledger) host.state.ledgers[scope] = structuredClone(snapshot.ledger);
    host.state.revisions[scope] = revisionBefore + 1;
    if (!isSessionScope(scope)) {
      host.state.seq += 1;
      host.appendJournal({
        seq: host.state.seq,
        ts: host.stamp(),
        op: "rollback",
        scope,
        before: compensation,
        after: ref,
        actor,
        result: "ok",
        warnings: [],
        keys: diff.filter((row) => row.action !== "unchanged").map((row) => row.key),
        diff,
      });
      await host.flushJournal();
    }
    await host.persist();
  } catch (error) {
    host.state.entries[scope] = current;
    host.state.revisions[scope] = revisionBefore;
    if (restore.ledger) host.state.ledgers[scope] = restore.ledger;
    else delete host.state.ledgers[scope];
    host.state.journal = restore.journal;
    host.state.journalSegments = restore.segments;
    host.state.seq = restore.seq;
    try {
      await host.persist();
    } catch {
      // keep the original failure
    }
    throw error;
  }
  host.emit("env/changed", {
    scope,
    keys: Object.keys(current),
    revision: host.state.revisions[scope],
    op: "rollback",
  });
  return {
    scope,
    revision: host.state.revisions[scope] ?? 0,
    applied: Object.keys(entries).length,
    skipped: 0,
    diff,
    snapshotRef: compensation,
  };
}
