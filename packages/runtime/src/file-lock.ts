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
import { EnvError, ErrorCode } from "dsh-env-core";

/** Tuning for {@link acquireFileLock}. */
export interface FileLockOptions {
  /** Total wait before giving up. */
  timeoutMs?: number;
  /** A lock older than this is considered abandoned. */
  staleMs?: number;
  /** Poll interval while another owner holds the lock. */
  retryMs?: number;
}

/** Handle that releases the lock; safe to call twice. */
export interface FileLockHandle {
  release(): Promise<void>;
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

async function readOwner(path: string): Promise<{ pid?: number; at?: number } | undefined> {
  try {
    const raw = await readFile(path, "utf8");
    const parsed = JSON.parse(raw) as { pid?: unknown; at?: unknown };
    return {
      pid: typeof parsed.pid === "number" ? parsed.pid : undefined,
      at: typeof parsed.at === "number" ? parsed.at : undefined,
    };
  } catch {
    return undefined;
  }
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
  for (;;) {
    try {
      const handle = await open(path, "wx", 0o600);
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }));
      } finally {
        await handle.close();
      }
      return { release: () => releaseFileLock(path) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (await isLockStale(path, staleMs)) {
      await unlink(path).catch(() => undefined);
      continue;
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

/** Remove a lock file; a missing file is success. */
export async function releaseFileLock(path: string): Promise<void> {
  await unlink(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}
