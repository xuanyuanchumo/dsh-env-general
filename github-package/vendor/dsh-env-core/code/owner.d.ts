/** Name of the single-writer marker inside the data directory. */
export declare const OWNER_LOCK_FILE = ".dsh-env.owner";
/** Resolves another live process's OS creation time in epoch milliseconds. */
export type ProcessStartProbe = (pid: number) => Promise<number | undefined>;
/** Optional acquisition hooks; production callers use the OS probe. */
export interface OwnerAcquireOptions {
    /** Test hook used to simulate a reused pid or an unavailable OS probe. */
    processStartProbe?: ProcessStartProbe;
}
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
/**
 * Best-effort OS start time (epoch milliseconds) for a live pid. When the
 * probe cannot tell (unsupported platform, timeout, permissions), callers must
 * stay conservative and treat the marker as live.
 */
export declare function probeProcessStartedAt(pid: number): Promise<number | undefined>;
/** Synchronous best-effort cleanup for process exit and tests. */
export declare function releaseAllOwnersSync(): void;
/**
 * Acquire the single-writer lease for one data directory. Multiple callers in
 * the same process share one marker through a reference count; a second live
 * process receives `E_STATE_LOCKED` instead of silently overwriting state.
 */
export declare function acquireDataDirOwner(dataDir: string, options?: OwnerAcquireOptions): Promise<OwnerLease>;
