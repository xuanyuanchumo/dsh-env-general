import { type DiagnosticEntry, type DiagnosticInput, type FailureAuditInput, type FailureAuditRecord } from "./diagnostics.js";
import type { EnvState, ScopeId } from "./types.js";
import { type CoreHealthView } from "./service-contract.js";
import type { CoreServiceHost } from "./core-service-host.js";
export declare function init(host: CoreServiceHost, hasExplicitStore: boolean, backendName: string): Promise<void>;
/** Drop plans whose TTL elapsed before this process started. */
export declare function prunePlans(host: CoreServiceHost): boolean;
/**
 * Session scopes are process-local by contract. Drop any that survived a
 * previous process before the engine becomes visible.
 */
export declare function purgeSessions(host: CoreServiceHost): boolean;
/** Resolve after the state document is loaded. */
export declare function ready(host: CoreServiceHost): Promise<void>;
/**
 * Values-free health snapshot that also works while initialization failed
 * or the data directory is locked by another live host. Never awaits ready
 * and never throws, so `/health` and diagnostics can report the failure mode.
 */
export declare function healthSnapshot(host: CoreServiceHost): CoreHealthView;
/** Record one operational diagnostic event without awaiting state readiness. */
export declare function recordDiagnostic(host: CoreServiceHost, input: DiagnosticInput): DiagnosticEntry;
/**
 * Record one rejected/failed operation in the bounded in-memory ring and
 * append-only failure audit. Never requires `ready()` and never throws.
 */
export declare function recordFailure(host: CoreServiceHost, input: FailureAuditInput): FailureAuditRecord;
/** Recent in-memory diagnostic entries (oldest first). */
export declare function recentDiagnostics(host: CoreServiceHost, limit?: number): DiagnosticEntry[];
/** Recent in-memory failure audit records (oldest first). */
export declare function recentFailures(host: CoreServiceHost, limit?: number): FailureAuditRecord[];
/** Wait for queued diagnostic/failure audit appends (tests and diagnostics). */
export declare function flushDiagnostics(host: CoreServiceHost): Promise<void>;
/** Whether machine-level writes are allowed in this session (panel opt-in only). */
export declare function machineWriteAllowed(host: CoreServiceHost): boolean;
/** Whether the session-only panel opt-in is active. */
export declare function machineWriteEnabled(host: CoreServiceHost): boolean;
/**
 * Toggle the session-only machine-write opt-in. The panel calls this only
 * after an explicit human confirmation and elevation check; no tool exposes
 * it, and restarting the process always returns to the default-off state.
 */
export declare function setMachineWriteEnabled(host: CoreServiceHost, enabled: boolean): Promise<{
    enabled: boolean;
}>;
export declare function stamp(host: CoreServiceHost): string;
/** Session scopes are process-local: they never enter the persisted document. */
export declare function persistableState(host: CoreServiceHost): EnvState;
/** Persist everything except session-local scopes. */
export declare function persist(host: CoreServiceHost): Promise<void>;
/** Release the store, project watchers and the cross-process writer lease. */
export declare function dispose(host: CoreServiceHost): Promise<void>;
/** Resolve the public `project` alias against the active project marker. */
export declare function scopeId(host: CoreServiceHost, scope: string): ScopeId;
