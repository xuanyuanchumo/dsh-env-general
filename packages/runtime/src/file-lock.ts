/**
 * Advisory cross-process lock for one file.
 *
 * `open(path, "wx")` is atomic on every platform Node supports, so the lock is
 * the lock file itself; the payload only carries the owner pid for stale
 * detection. This is not a distributed lock: it serializes hosts that share a
 * `dataDir` on one machine, which is exactly the multi-window case.
 * @module dsh-env-runtime/file-lock
 */

import { open, readFile, stat, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { EnvError, ErrorCode } from "dsh-env-core";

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

/** Payload written by the owner; `nonce` disambiguates two holders of one path. */
interface LockOwner {
  pid?: number;
  at?: number;
  nonce?: string;
}

const DEFAULTS = { timeoutMs: 5_000, staleMs: 30_000, retryMs: 25 };

/** True when a process with `pid` exists; EPERM still means alive. */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Read the lock payload. `undefined` means the file is gone; `{}` means it
 * exists but cannot be read or parsed, which must never be claimed as own.
 */
async function readOwner(path: string): Promise<LockOwner | undefined> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    return {};
  }
  let parsed: { pid?: unknown; at?: unknown; nonce?: unknown };
  try {
    parsed = JSON.parse(raw) as { pid?: unknown; at?: unknown; nonce?: unknown };
  } catch {
    return {};
  }
  return {
    pid: typeof parsed.pid === "number" ? parsed.pid : undefined,
    at: typeof parsed.at === "number" ? parsed.at : undefined,
    nonce: typeof parsed.nonce === "string" ? parsed.nonce : undefined,
  };
}

/** A lock is stale when its owner is gone or the file is older than `staleMs`. */
export async function isLockStale(
  path: string,
  staleMs: number = DEFAULTS.staleMs,
): Promise<boolean> {
  let age: number;
  try {
    age = Date.now() - (await stat(path)).mtimeMs;
  } catch {
    // The holder released between EEXIST and stat: retry immediately.
    return true;
  }
  const owner = await readOwner(path);
  if (owner?.pid !== undefined && !isProcessAlive(owner.pid)) return true;
  return age > staleMs;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/** Acquire the lock or throw `stateLocked` after `timeoutMs`. */
export async function acquireFileLock(
  path: string,
  options: FileLockOptions = {},
): Promise<FileLockHandle> {
  const timeoutMs = options.timeoutMs ?? DEFAULTS.timeoutMs;
  const staleMs = options.staleMs ?? DEFAULTS.staleMs;
  const retryMs = options.retryMs ?? DEFAULTS.retryMs;
  const deadline = Date.now() + timeoutMs;
  const openFile = options.openFile ?? open;
  for (;;) {
    let handle: LockHandle | undefined;
    try {
      handle = await openFile(path, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (handle !== undefined) {
      const nonce = randomUUID();
      try {
        try {
          await handle.writeFile(JSON.stringify({ pid: process.pid, at: Date.now(), nonce }));
        } finally {
          await handle.close();
        }
      } catch (error) {
        // We own the file we just created: remove the half-written lock so the
        // next caller does not wait for `staleMs` on an unreadable owner record.
        await unlink(path).catch(() => undefined);
        throw error;
      }
      // The token keeps a late release from deleting a lock that another
      // process acquired after this one was considered stale.
      return { release: () => releaseFileLock(path, nonce) };
    }
    if (await isLockStale(path, staleMs)) {
      try {
        await unlink(path);
        continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        // A stale lock we cannot delete (permissions, delete sharing) must not
        // turn the retry loop into a busy spin: fall through to the bounded
        // wait and eventually report `stateLocked`.
      }
    }
    if (Date.now() >= deadline) {
      throw new EnvError(
        ErrorCode.stateLocked,
        `timed out after ${timeoutMs}ms waiting for lock ${path}`,
      );
    }
    await delay(retryMs);
  }
}

/**
 * Remove a lock file; a missing file is success. When `token` is given, the
 * file is removed only if it still carries that token, so a stale takeover by
 * another process is not undone.
 */
export async function releaseFileLock(path: string, token?: string): Promise<void> {
  if (token !== undefined) {
    const owner = await readOwner(path);
    if (owner !== undefined && owner.nonce !== token) return;
  }
  await unlink(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}
