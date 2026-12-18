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
 * - release removes the file only when the nonce still matches.
 * @module dsh-env-system/scope-lock
 */

import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rm, stat, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { EnvError, ErrorCode } from "dsh-env-core";

/** Directory under the plugin data directory that holds scope locks. */
export const OS_LOCK_DIR = "os-locks";

/** Tuning for {@link withScopeLock}. */
export interface ScopeLockOptions {
  /** Total wait before giving up with `E_STATE_LOCKED`. */
  timeoutMs?: number;
  /** A lock older than this is treated as abandoned. */
  staleMs?: number;
  /** Poll interval while another process holds the lock. */
  retryMs?: number;
}

export const DEFAULT_SCOPE_LOCK_OPTIONS: Required<ScopeLockOptions> = {
  timeoutMs: 10_000,
  staleMs: 120_000,
  retryMs: 40,
};

/** A malformed lock payload is not stolen until it is clearly not mid-write. */
const INVALID_LOCK_GRACE_MS = 5_000;

interface LockPayload {
  pid: number;
  at: number;
  nonce: string;
}

/** Path of the lock file for one scope. */
export function scopeLockPath(dataDir: string, scope: "user" | "sys"): string {
  return join(resolve(dataDir), OS_LOCK_DIR, `${scope}.lock`);
}

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

type Observation =
  | { kind: "missing" }
  | { kind: "invalid"; ageMs: number }
  | { kind: "payload"; payload: LockPayload };

async function observe(path: string): Promise<Observation> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
    return { kind: "invalid", ageMs: Number.POSITIVE_INFINITY };
  }
  try {
    const parsed = JSON.parse(text) as Partial<LockPayload>;
    if (
      typeof parsed.pid === "number" &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0 &&
      typeof parsed.at === "number" &&
      typeof parsed.nonce === "string" &&
      parsed.nonce.length > 0
    ) {
      return { kind: "payload", payload: parsed as LockPayload };
    }
  } catch {
    // Fall through to the mtime grace check.
  }
  try {
    const info = await stat(path);
    return { kind: "invalid", ageMs: Math.max(0, Date.now() - info.mtimeMs) };
  } catch {
    return { kind: "missing" };
  }
}

async function isStale(path: string, staleMs: number): Promise<boolean> {
  const observation = await observe(path);
  if (observation.kind === "missing") return true;
  if (observation.kind === "invalid") {
    return observation.ageMs > Math.min(staleMs, INVALID_LOCK_GRACE_MS);
  }
  if (observation.payload.pid !== process.pid && !isAlive(observation.payload.pid)) return true;
  return Date.now() - observation.payload.at > staleMs;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => {
    const timer = setTimeout(resolveDelay, ms);
    timer.unref?.();
  });
}

async function acquireFileLock(path: string, options: Required<ScopeLockOptions>): Promise<string> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + options.timeoutMs;
  for (;;) {
    const nonce = randomUUID();
    try {
      const handle = await open(path, "wx", 0o600);
      try {
        const payload: LockPayload = { pid: process.pid, at: Date.now(), nonce };
        await handle.writeFile(`${JSON.stringify(payload)}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      return nonce;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (await isStale(path, options.staleMs)) {
      // Re-observe before stealing so a fresh lock from a racing process is not
      // removed; the nonce check on release protects a late release as well.
      const current = await observe(path);
      if (current.kind === "missing") continue;
      const stale =
        current.kind === "invalid"
          ? current.ageMs > Math.min(options.staleMs, INVALID_LOCK_GRACE_MS)
          : (current.payload.pid !== process.pid && !isAlive(current.payload.pid)) ||
            Date.now() - current.payload.at > options.staleMs;
      if (stale) {
        try {
          await rm(path, { force: true });
          continue;
        } catch {
          // A stale lock we cannot delete falls through to the bounded wait
          // below so the loop still respects the timeout and poll interval.
        }
      }
    }
    if (Date.now() >= deadline) {
      const observation = await observe(path);
      const owner = observation.kind === "payload" ? ` (pid ${observation.payload.pid})` : "";
      throw new EnvError(
        ErrorCode.stateLocked,
        `OS scope is busy: another process holds ${path}${owner}. ` +
          "Wait for it to finish or stop the other DSH window.",
      );
    }
    await delay(options.retryMs);
  }
}

async function releaseFileLock(path: string, nonce: string): Promise<void> {
  const observation = await observe(path);
  if (observation.kind === "payload" && observation.payload.nonce !== nonce) return;
  try {
    await unlink(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

const queues = new Map<string, Promise<unknown>>();

/**
 * Run `task` while holding the per-scope lock for this process and any other
 * host that shares `dataDir`. Same-process callers are serialized by a promise
 * chain, so a slow registry write never races a second write in this process.
 */
export async function withScopeLock<T>(
  dataDir: string,
  scope: "user" | "sys",
  task: () => Promise<T>,
  options: ScopeLockOptions = {},
): Promise<T> {
  const tuning: Required<ScopeLockOptions> = {
    timeoutMs: options.timeoutMs ?? DEFAULT_SCOPE_LOCK_OPTIONS.timeoutMs,
    staleMs: options.staleMs ?? DEFAULT_SCOPE_LOCK_OPTIONS.staleMs,
    retryMs: options.retryMs ?? DEFAULT_SCOPE_LOCK_OPTIONS.retryMs,
  };
  const path = scopeLockPath(dataDir, scope);
  const previous = queues.get(path) ?? Promise.resolve();
  let releaseQueue!: () => void;
  const gate = new Promise<void>((resolveGate) => {
    releaseQueue = resolveGate;
  });
  const tail = previous.then(() => gate);
  queues.set(path, tail);
  await previous.catch(() => undefined);
  try {
    const nonce = await acquireFileLock(path, tuning);
    try {
      return await task();
    } finally {
      await releaseFileLock(path, nonce).catch(() => undefined);
    }
  } finally {
    releaseQueue();
    if (queues.get(path) === tail) queues.delete(path);
  }
}
