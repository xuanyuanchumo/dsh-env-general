import type { ApplyResult, EnvEntry, ScopeId, Snapshot } from "./types.js";
import type { CoreServiceHost } from "./core-service-host.js";
export declare function snapshotBlob(host: CoreServiceHost, snapshot: Snapshot): string;
export declare function readSnapshot(host: CoreServiceHost, ref: string, required?: boolean): Promise<Snapshot | undefined>;
/**
 * Persist a content-addressed snapshot. Entries go to a blob when the store
 * provides one, keeping the state document small; otherwise they stay inline.
 */
export declare function prepareSnapshot(host: CoreServiceHost, scope: ScopeId, entries: Record<string, EnvEntry>, reason?: Snapshot["reason"], protect?: string): Promise<string>;
/** Delete snapshot blobs that no scope metadata references any more. */
export declare function collectSnapshotBlobs(host: CoreServiceHost): Promise<void>;
/** Restore one snapshot as a new, itself undoable revision. */
export declare function rollback(host: CoreServiceHost, ref: string, actor?: string): Promise<ApplyResult>;
export declare function commitRollback(host: CoreServiceHost, ref: string, actor: string): Promise<ApplyResult>;
