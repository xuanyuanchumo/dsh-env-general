/**
 * Advisory cross-process lock for one file.
 *
 * `open(path, "wx")` is atomic on every platform Node supports, so the lock is
 * the lock file itself; the payload only carries the owner pid for stale
 * detection. This is not a distributed lock: it serializes hosts that share a
 * `dataDir` on one machine, which is exactly the multi-window case.
 * @module dsh-env-runtime/file-lock
 */
import type { FileHandle } from "node:fs/promises";
/** Handle shape needed to write and close a freshly claimed lock file. */
type LockHandle = Pick<FileHandle, "writeFile" | "close">;
/** Tuning for {@link acquireFileLock}. */
export interface FileLockOptions {
    /** Total wait before giving up. */
    timeoutMs?: number;
    /** A lock older than this is considered abandoned. */
    staleMs?: number;
    /** Poll interval while another owner holds the lock. */
    retryMs?: number;
    /** Test seam overriding the exclusive create (`open(path, "wx", 0o600)`). */
    openFile?: (path: string, flags: string, mode: number) => Promise<LockHandle>;
}
/** Handle that releases the lock; safe to call twice. */
export interface FileLockHandle {
    release(): Promise<void>;
}
/** True when a process with `pid` exists; EPERM still means alive. */
export declare function isProcessAlive(pid: number): boolean;
/** A lock is stale when its owner is gone or the file is older than `staleMs`. */
export declare function isLockStale(path: string, staleMs?: number): Promise<boolean>;
/** Acquire the lock or throw `stateLocked` after `timeoutMs`. */
export declare function acquireFileLock(path: string, options?: FileLockOptions): Promise<FileLockHandle>;
/**
 * Remove a lock file; a missing file is success. When `token` is given, the
 * file is removed only if it still carries that token, so a stale takeover by
 * another process is not undone.
 */
export declare function releaseFileLock(path: string, token?: string): Promise<void>;
export {};
