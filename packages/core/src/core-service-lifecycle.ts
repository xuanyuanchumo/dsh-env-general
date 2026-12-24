// R43: EnvService lifecycle, readiness, persistence and diagnostics.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { EnvError, ErrorCode, isEnvError } from "./errors.js";
import {
  sanitizeDiagnosticText,
  type DiagnosticEntry,
  type DiagnosticInput,
  type FailureAuditInput,
  type FailureAuditRecord,
} from "./diagnostics.js";
import { ensureScope, resolveScopeId } from "./scopes.js";
import { acquireDataDirOwner } from "./owner.js";
import { currentSession } from "./session.js";
import { openKvStore } from "./store.js";
import type { EnvState, ScopeId } from "./types.js";
import {
  CHANGE_MARKER,
  isSessionScope,
  type CoreHealthStatus,
  type CoreHealthView,
} from "./service-contract.js";
import type { CoreServiceHost } from "./core-service-host.js";

export async function init(
  host: CoreServiceHost,
  hasExplicitStore: boolean,
  backendName: string,
): Promise<void> {
  try {
    if (!hasExplicitStore && host.config.singleWriter !== false) {
      host.ownerLease = await acquireDataDirOwner(host.dataDir);
    }
    if (!hasExplicitStore) {
      const ctx = host.ctx as unknown as {
        get?: (name: string) => Parameters<typeof openKvStore>[0] | undefined;
      };
      const storage = ctx.get?.("storage");
      if (storage) {
        const kv = await openKvStore(storage, backendName, host.dataDir);
        if (kv) {
          host.store = kv;
          host.blobs = kv.blobs;
        }
      }
    }
    host.state = await host.store.load();
    // Reconcile the append-only archive before serving writes: the newest
    // archived sequence may lag the state document after a crash between
    // `store.save` and the archive append. Backfill only the missing tail;
    // an empty archive intentionally captures the existing live window once.
    await host.restoreAuditArchive();
    let changed = host.purgeSessions();
    // A plan that was staged but never applied must not accumulate across
    // restarts. Ten-minute TTLs make this a bounded, cheap sweep.
    if (host.prunePlans()) changed = true;
    if (changed) {
      await host.flushJournal();
      await host.persist();
    }
    host.initialized = true;
    host.initState = "ready";
    host.diagnostics.record({ level: "info", event: "core.ready", source: "core" });
    void host.diagnostics.pruneLogs();
    void host.diagnostics.pruneFailures();
  } catch (error) {
    const locked = isEnvError(error) && error.code === ErrorCode.stateLocked;
    host.initState = locked ? "locked" : "failed";
    const code = isEnvError(error)
      ? error.code
      : ((error as { code?: unknown } | undefined)?.code ?? "E_PROVIDER_FAILED");
    host.initError = {
      code: typeof code === "string" ? code : "E_PROVIDER_FAILED",
      message: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error), 240),
    };
    host.diagnostics.record({
      level: locked ? "warn" : "error",
      event: locked ? "core.locked" : "core.init_failed",
      source: "core",
      code: host.initError.code,
      message: host.initError.message,
    });
    const lease = host.ownerLease;
    host.ownerLease = undefined;
    await lease?.release();
    throw error;
  }
}

/** Drop plans whose TTL elapsed before this process started. */
export function prunePlans(host: CoreServiceHost): boolean {
  const now = host.now().getTime();
  let removed = false;
  for (const [planId, plan] of Object.entries(host.state.plans)) {
    const expires = Date.parse(plan.expiresAt);
    if (Number.isFinite(expires) && expires < now) {
      delete host.state.plans[planId];
      removed = true;
    }
  }
  return removed;
}

/**
 * Session scopes are process-local by contract. Drop any that survived a
 * previous process before the engine becomes visible.
 */
export function purgeSessions(host: CoreServiceHost): boolean {
  let removed = false;
  for (const [id, node] of Object.entries(host.state.scopes)) {
    if (node.kind !== "session") continue;
    delete host.state.scopes[id];
    delete host.state.entries[id];
    delete host.state.revisions[id];
    delete host.state.ledgers[id];
    for (const planId of Object.keys(host.state.plans)) {
      if (host.state.plans[planId]?.scope === id) delete host.state.plans[planId];
    }
    for (const [ref, snapshot] of Object.entries(host.state.snapshots)) {
      if (snapshot.scope === id) delete host.state.snapshots[ref];
    }
    removed = true;
  }
  // Older releases could journal a session write before the scope was
  // purged. Keep the invariant for documents written by those versions too.
  const journal = host.state.journal.filter((record) => !isSessionScope(record.scope));
  if (journal.length !== host.state.journal.length) {
    host.state.journal = journal;
    removed = true;
  }
  for (const [id, segment] of Object.entries(host.state.journalSegments ?? {})) {
    if (!segment.records) continue;
    const kept = segment.records.filter((record) => !isSessionScope(record.scope));
    if (kept.length === segment.records.length) continue;
    removed = true;
    if (kept.length === 0) {
      if (segment.file) host.journalDeletes.push(segment.file);
      delete host.state.journalSegments?.[id];
      continue;
    }
    segment.records = kept;
    segment.from = kept[0]!.seq;
    segment.to = kept.at(-1)!.seq;
    segment.count = kept.length;
    if (segment.file) {
      host.journalDeletes.push(segment.file);
      delete segment.file;
    }
  }
  return removed;
}

/** Resolve after the state document is loaded. */
export async function ready(host: CoreServiceHost): Promise<void> {
  await host.initPromise;
  if (!host.initialized)
    throw new EnvError(ErrorCode.stateInconsistent, "engine failed to initialize");
  const sys = ensureScope(host.state, "sys");
  sys.readOnly = !host.machineWriteAllowed();
  host.validateJournal();
}

/**
 * Values-free health snapshot that also works while initialization failed
 * or the data directory is locked by another live host. Never awaits ready
 * and never throws, so `/health` and diagnostics can report the failure mode.
 */
export function healthSnapshot(host: CoreServiceHost): CoreHealthView {
  const summary = host.diagnostics.summary();
  const auditErrors = host.auditErrors.map((message) => sanitizeDiagnosticText(message, 180));
  const warnings: string[] = [];
  if (host.initError) warnings.push(host.initError.message);
  else if (host.initState === "starting") warnings.push("core initializing");
  for (const message of auditErrors.slice(-3)) warnings.push(`audit archive: ${message}`);
  for (const message of summary.logPersistence.recentErrors.slice(-2)) {
    warnings.push(`diagnostic log: ${message}`);
  }
  for (const message of summary.failureAudit.recentErrors.slice(-2)) {
    warnings.push(`failure audit: ${message}`);
  }
  let status: CoreHealthStatus =
    host.initState === "locked" ? "locked" : host.initState === "ready" ? "ok" : "degraded";
  if (
    host.initState === "ready" &&
    host.config.auditArchive !== false &&
    (!host.auditRestored || host.auditPending.length > 0)
  ) {
    status = "degraded";
  }
  if (status === "ok" && host.auditErrors.length > 0) status = "degraded";
  if (status === "ok" && (summary.logPersistence.errors > 0 || summary.failureAudit.errors > 0)) {
    status = "degraded";
  }
  return {
    status,
    state: host.initState,
    ready: host.initialized,
    warnings,
    ...(host.initError ? { error: { ...host.initError } } : {}),
    auditArchive: {
      enabled: host.config.auditArchive !== false,
      restored: host.auditRestored,
      pending: host.auditPending.length,
      errors: auditErrors.slice(-5),
    },
    diagnostics: summary,
  };
}

/** Record one operational diagnostic event without awaiting state readiness. */
export function recordDiagnostic(host: CoreServiceHost, input: DiagnosticInput): DiagnosticEntry {
  return host.diagnostics.record(input);
}

/**
 * Record one rejected/failed operation in the bounded in-memory ring and
 * append-only failure audit. Never requires `ready()` and never throws.
 */
export function recordFailure(host: CoreServiceHost, input: FailureAuditInput): FailureAuditRecord {
  return host.diagnostics.recordFailure(input);
}

/** Recent in-memory diagnostic entries (oldest first). */
export function recentDiagnostics(host: CoreServiceHost, limit = 20): DiagnosticEntry[] {
  return host.diagnostics.recentLogs(limit);
}

/** Recent in-memory failure audit records (oldest first). */
export function recentFailures(host: CoreServiceHost, limit = 20): FailureAuditRecord[] {
  return host.diagnostics.recentFailures(limit);
}

/** Wait for queued diagnostic/failure audit appends (tests and diagnostics). */
export async function flushDiagnostics(host: CoreServiceHost): Promise<void> {
  await host.diagnostics.flush();
}

/** Whether machine-level writes are allowed in this session (panel opt-in only). */
export function machineWriteAllowed(host: CoreServiceHost): boolean {
  return host.machineWrite === true;
}

/** Whether the session-only panel opt-in is active. */
export function machineWriteEnabled(host: CoreServiceHost): boolean {
  return host.machineWrite === true;
}

/**
 * Toggle the session-only machine-write opt-in. The panel calls this only
 * after an explicit human confirmation and elevation check; no tool exposes
 * it, and restarting the process always returns to the default-off state.
 */
export async function setMachineWriteEnabled(
  host: CoreServiceHost,
  enabled: boolean,
): Promise<{ enabled: boolean }> {
  await host.ready();
  const next = enabled === true;
  if (host.machineWrite !== next) {
    host.machineWrite = next;
    // Invalidate scope-derived caches (the overview includes sys readOnly).
    host.state.revisions["sys"] = (host.state.revisions["sys"] ?? 0) + 1;
  }
  const sys = ensureScope(host.state, "sys");
  sys.readOnly = !host.machineWriteAllowed();
  return { enabled: host.machineWrite };
}

export function stamp(host: CoreServiceHost): string {
  return host.now().toISOString();
}

/** Session scopes are process-local: they never enter the persisted document. */
export function persistableState(host: CoreServiceHost): EnvState {
  const persistent = (id: string): boolean => !isSessionScope(id);
  const scopes: EnvState["scopes"] = {};
  for (const [id, node] of Object.entries(host.state.scopes)) {
    if (persistent(id) && node.kind !== "session") scopes[id] = node;
  }
  const entries: EnvState["entries"] = {};
  for (const [id, rows] of Object.entries(host.state.entries)) {
    if (scopes[id]) entries[id] = rows;
  }
  const revisions: EnvState["revisions"] = {};
  for (const [id, revision] of Object.entries(host.state.revisions)) {
    if (scopes[id]) revisions[id] = revision;
  }
  const ledgers: EnvState["ledgers"] = {};
  for (const [id, ledger] of Object.entries(host.state.ledgers)) {
    if (scopes[id]) ledgers[id] = ledger;
  }
  const plans: EnvState["plans"] = {};
  for (const [id, plan] of Object.entries(host.state.plans)) {
    if (persistent(plan.scope)) plans[id] = plan;
  }
  const snapshots: EnvState["snapshots"] = {};
  for (const [ref, snapshot] of Object.entries(host.state.snapshots)) {
    if (persistent(snapshot.scope)) snapshots[ref] = snapshot;
  }
  return {
    ...host.state,
    scopes,
    entries,
    revisions,
    ledgers,
    plans,
    snapshots,
    journal: host.state.journal.filter((record) => persistent(record.scope)),
  };
}

/** Persist everything except session-local scopes. */
export function persist(host: CoreServiceHost): Promise<void> {
  return host.store.save(host.persistableState()).then(async () => {
    // Only committed records enter the append-only archive; if save above
    // throws, the chain is untouched and a retry can archive exactly once.
    host.queueAuditArchive();
    await host.auditWrites;
    if (!host.ownsStore) return;
    // Backends differ: a host KV unit leaves no `state.json` to watch, so
    // write a tiny shared marker after every durable commit. The panel only
    // needs its mtime/size; the body is for human diagnostics.
    try {
      await writeFile(
        join(host.dataDir, CHANGE_MARKER),
        `${JSON.stringify({ seq: host.state.seq, at: host.now().toISOString() })}\n`,
      );
    } catch (error) {
      // Advisory only; a read-only data directory must not fail the write.
      // Record the first failure once so repeated commits do not spam logs.
      if (!host.markerWarned) {
        host.markerWarned = true;
        host.recordDiagnostic({
          level: "warn",
          event: "change_marker.write_failed",
          source: "core",
          message: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error)),
        });
      }
    }
  });
}

/** Release the store, project watchers and the cross-process writer lease. */
export async function dispose(host: CoreServiceHost): Promise<void> {
  host.auditDisposed = true;
  host.clearAuditRetry();
  for (const watch of host.projectWatches.values()) watch.handle.close();
  host.projectWatches.clear();
  try {
    // Let an in-flight archive append finish before the store closes; a
    // queued retry was already cancelled above and the state journal lets
    // the next start backfill whatever was not confirmed yet.
    await host.auditWrites;
    // Flush only in-flight diagnostic appends, clear retry timers, then
    // release the store. Pending advisory lines are dropped by design so a
    // read-only/full disk can never hold up host teardown.
    await host.diagnostics.dispose();
    await host.store.close?.();
  } finally {
    const lease = host.ownerLease;
    host.ownerLease = undefined;
    await lease?.release();
  }
}

/** Resolve the public `project` alias against the active project marker. */
export function scopeId(host: CoreServiceHost, scope: string): ScopeId {
  const session = currentSession();
  if (session) {
    host.rememberSession(session);
    // An explicit null tells `resolveScopeId` there is no project for this
    // session. Passing undefined would trigger its default and leak the
    // panel-wide last activation into an unactivated session.
    return resolveScopeId(host.state, scope, host.sessionProjects.get(session) ?? null);
  }
  return resolveScopeId(host.state, scope);
}
