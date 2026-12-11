/** Name of the single-writer marker inside the data directory. */
export declare const OWNER_LOCK_FILE = ".dsh-env.owner";
/** Contents of the owner marker. */
export interface OwnerRecord {
    pid: number;
    /** Epoch milliseconds at which the owning process started. */
    startedAt: number;
    token: string;
    createdAt: string;
}
/** One held data-directory lease. `release` is idempotent. */
export interface OwnerLease {
    readonly path: string;
    release(): Promise<void>;
}
/** Synchronous best-effort cleanup for process exit and tests. */
export declare function releaseAllOwnersSync(): void;
/**
 * Acquire the single-writer lease for one data directory. Multiple callers in
 * the same process share one marker through a reference count; a second live
 * process receives `E_STATE_LOCKED` instead of silently overwriting state.
 */
export declare function acquireDataDirOwner(dataDir: string): Promise<OwnerLease>;
