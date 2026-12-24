import { type LivePathSyncReport } from "./host-env.js";
import type { SystemRestoreOptions, SystemRestoreReport, SystemWrite, SystemWriteReport } from "./service-contract.js";
import type { SystemServiceHost } from "./system-service-host.js";
/** Apply changes to one OS scope and verify them. */
export declare function write(host: SystemServiceHost, scope: "user" | "sys", changes: SystemWrite): Promise<void>;
/**
 * Apply changes to one OS scope with the full defence-in-depth chain and
 * return non-fatal details (snapshot revision, guard warnings).
 *
 * Order: scope policy → first guard pass (fail fast before waiting) →
 * scope lock (R3) → re-read inside the lock → second guard pass against the
 * locked read → persisted pre-write snapshot (R1) → provider write with
 * read-back → in-memory restore on failure.
 */
export declare function writeReport(host: SystemServiceHost, scope: "user" | "sys", changes: SystemWrite): Promise<SystemWriteReport>;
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
export declare function restoreOsSnapshot(host: SystemServiceHost, scope: "user" | "sys", revision?: number, options?: SystemRestoreOptions): Promise<SystemRestoreReport>;
/**
 * R36: add any OS PATH segments missing from the running DSH process without
 * writing the OS. Called by `syncSystemScope` when a requested PATH change
 * already matches the registry/profile (so no OS write occurs) but the host
 * process still carries a stale launch-time PATH.
 */
export declare function reconcileHostPath(host: SystemServiceHost, scope: "user" | "sys"): Promise<LivePathSyncReport | undefined>;
export declare function otherScopeValues(host: SystemServiceHost, scope: "user" | "sys"): Promise<Record<string, string> | undefined>;
export declare function syncLivePathAfterWrite(host: SystemServiceHost, scope: "user" | "sys", base: Record<string, string>, changes: SystemWrite): Promise<LivePathSyncReport | undefined>;
/** Provider write with read-back verification and in-memory rollback. */
export declare function commitWithRollback(host: SystemServiceHost, scope: "user" | "sys", base: Record<string, string>, changes: SystemWrite): Promise<void>;
export declare function writeRaw(host: SystemServiceHost, scope: "user" | "sys", changes: SystemWrite): Promise<void>;
