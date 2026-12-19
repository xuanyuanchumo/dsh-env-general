/**
 * R3: scope-level cross-process lock for operating-system environment writes.
 *
 * The data-directory owner marker (`dsh-env-core/owner`) allows a single
 * writer per data directory, but two hosts can still be configured with
 * different data directories while writing the same OS scope (the user's
 * registry or shell profiles). Without a scope lock, a read-modify-write in
 * one process can overwrite a value the other just wrote.
 *
 * This lock lives next to the snapshots under `<dataDir>/os-locks/<scope>.lock`:
 *
 * - atomic `open("wx")` create, `0600` payload with pid and nonce;
 * - in-process callers queue behind each other, so one process never trips
 *   over its own lock file;
 * - a lock is stale when its pid is gone (same machine) or when it is older
 *   than `staleMs`, so a crashed writer cannot wedge the scope forever;
 * - reclaiming a stale lock requires a short-lived exclusive `.reclaim` token
 *   and a second observation, so two waiting writers cannot both delete a
 *   fresh lock that a third writer created between observation and removal;
 * - release removes the file only when the nonce still matches.
 * @module dsh-env-system/scope-lock
 */
/** Directory under the plugin data directory that holds scope locks. */
export declare const OS_LOCK_DIR = "os-locks";
/** Tuning for {@link withScopeLock}. */
export interface ScopeLockOptions {
    /** Total wait before giving up with `E_STATE_LOCKED`. */
    timeoutMs?: number;
    /** A lock older than this is treated as abandoned. */
    staleMs?: number;
    /** Poll interval while another process holds the lock. */
    retryMs?: number;
}
export declare const DEFAULT_SCOPE_LOCK_OPTIONS: Required<ScopeLockOptions>;
/** Payload persisted in a `.lock` or `.reclaim` token file. */
export interface LockPayload {
    pid: number;
    at: number;
    nonce: string;
}
/** Path of the lock file for one scope. */
export declare function scopeLockPath(dataDir: string, scope: "user" | "sys"): string;
/** Path of the short-lived token that serializes stale-lock reclaimers. */
export declare function scopeReclaimPath(dataDir: string, scope: "user" | "sys"): string;
/** One filesystem observation of a lock or reclaim token. */
export type ScopeLockObservation = {
    kind: "missing";
} | {
    kind: "invalid";
    ageMs: number;
    raw: string;
} | {
    kind: "payload";
    payload: LockPayload;
    raw: string;
};
/** Outcome of attempting to evict an abandoned lock or reclaim token. */
export type ScopeLockEviction = "missing" | "busy" | "evicted";
/**
 * Conditionally evict an abandoned lock-like entry.
 *
 * The entry is first observed, then atomically renamed to a unique quarantine
 * path and re-read. Only when the moved bytes still describe the entry that
 * the caller judged abandoned is it deleted; if a fresh token replaced it in
 * between, the fresh token is restored (unless a newer token already took the
 * path) and the call reports `busy`. Unlike a direct `unlink`, a fresh token is
 * never destroyed by a stale observation.
 */
export declare function evictAbandonedFile(path: string, isAbandoned: (observation: ScopeLockObservation) => boolean | Promise<boolean>): Promise<ScopeLockEviction>;
/**
 * Release a lock/token only when `path` still carries `nonce`.
 *
 * The entry is moved to a unique quarantine name and re-read before deletion,
 * so a token another process created after our observation is restored instead
 * of being unlinked.
 */
export declare function releaseOwnedFile(path: string, nonce: string): Promise<boolean>;
/**
 * Run `task` while holding the per-scope lock for this process and any other
 * host that shares `dataDir`. Same-process callers are serialized by a promise
 * chain, so a slow registry write never races a second write in this process.
 */
export declare function withScopeLock<T>(dataDir: string, scope: "user" | "sys", task: () => Promise<T>, options?: ScopeLockOptions): Promise<T>;
