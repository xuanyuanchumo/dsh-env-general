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

import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";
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

/** A crashed reclaimer's token is cleared after this long. */
const RECLAIM_STALE_MS = 30_000;

/** Payload persisted in a `.lock` or `.reclaim` token file. */
export interface LockPayload {
  pid: number;
  at: number;
  nonce: string;
}

/** Path of the lock file for one scope. */
export function scopeLockPath(dataDir: string, scope: "user" | "sys"): string {
  return join(resolve(dataDir), OS_LOCK_DIR, `${scope}.lock`);
}

/** Path of the short-lived token that serializes stale-lock reclaimers. */
export function scopeReclaimPath(dataDir: string, scope: "user" | "sys"): string {
  return `${scopeLockPath(dataDir, scope)}.reclaim`;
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

/** One filesystem observation of a lock or reclaim token. */
export type ScopeLockObservation =
  | { kind: "missing" }
  | { kind: "invalid"; ageMs: number; raw: string }
  | { kind: "payload"; payload: LockPayload; raw: string };

/** Outcome of attempting to evict an abandoned lock or reclaim token. */
export type ScopeLockEviction = "missing" | "busy" | "evicted";

async function observe(path: string): Promise<ScopeLockObservation> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
    return { kind: "invalid", ageMs: Number.POSITIVE_INFINITY, raw: "" };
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
      return { kind: "payload", payload: parsed as LockPayload, raw: text };
    }
  } catch {
    // Fall through to the mtime grace check.
  }
  try {
    const info = await stat(path);
    return { kind: "invalid", ageMs: Math.max(0, Date.now() - info.mtimeMs), raw: text };
  } catch {
    return { kind: "missing" };
  }
}

function sameEntry(left: ScopeLockObservation, right: ScopeLockObservation): boolean {
  if (left.kind === "payload" && right.kind === "payload") {
    return (
      left.payload.nonce === right.payload.nonce &&
      left.payload.pid === right.payload.pid &&
      left.payload.at === right.payload.at
    );
  }
  if (left.kind === "invalid" && right.kind === "invalid") return left.raw === right.raw;
  return false;
}

/**
 * Put a quarantined token back after a race was detected, without overwriting
 * a token another process created in the meantime. Hard links are exclusive;
 * a `wx` copy is the fallback for filesystems without hard links.
 */
async function restoreQuarantined(quarantine: string, path: string, raw: string): Promise<void> {
  try {
    await link(quarantine, path);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
  }
  try {
    const handle = await open(path, "wx", 0o600);
    try {
      await handle.writeFile(raw, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // The path is occupied by a newer token, or this filesystem rejected the
    // fallback; the displaced token is dropped rather than overwriting a live one.
  }
}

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
export async function evictAbandonedFile(
  path: string,
  isAbandoned: (observation: ScopeLockObservation) => boolean | Promise<boolean>,
): Promise<ScopeLockEviction> {
  const observed = await observe(path);
  if (observed.kind === "missing") return "missing";
  try {
    // Never quarantine directories, symlinks or other non-regular objects even
    // when reading them failed; only a regular token file can be evicted.
    const info = await lstat(path);
    if (!info.isFile()) return "busy";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "busy";
  }
  if (!(await isAbandoned(observed))) return "busy";
  const quarantine = `${path}.${randomUUID()}.evict`;
  try {
    await rename(path, quarantine);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" ? "missing" : "busy";
  }
  const moved = await observe(quarantine);
  if (sameEntry(observed, moved)) {
    try {
      await unlink(quarantine);
    } catch {
      // Best-effort cleanup; the unique quarantine name is no longer a lock.
    }
    return "evicted";
  }
  await restoreQuarantined(quarantine, path, moved.kind === "missing" ? observed.raw : moved.raw);
  try {
    await unlink(quarantine);
  } catch {
    // Best-effort cleanup of the quarantine copy.
  }
  return "busy";
}

/**
 * Release a lock/token only when `path` still carries `nonce`.
 *
 * The entry is moved to a unique quarantine name and re-read before deletion,
 * so a token another process created after our observation is restored instead
 * of being unlinked.
 */
export async function releaseOwnedFile(path: string, nonce: string): Promise<boolean> {
  const observed = await observe(path);
  if (observed.kind !== "payload" || observed.payload.nonce !== nonce) return false;
  const quarantine = `${path}.${randomUUID()}.release`;
  try {
    await rename(path, quarantine);
  } catch {
    return false;
  }
  const moved = await observe(quarantine);
  if (moved.kind === "payload" && moved.payload.nonce === nonce) {
    try {
      await unlink(quarantine);
    } catch {
      // Best-effort cleanup; a unique quarantine copy is harmless to waiters.
    }
    return true;
  }
  await restoreQuarantined(quarantine, path, moved.kind === "missing" ? observed.raw : moved.raw);
  try {
    await unlink(quarantine);
  } catch {
    // Best-effort cleanup of the quarantine copy.
  }
  return false;
}

function isStaleObservation(observation: ScopeLockObservation, staleMs: number): boolean {
  if (observation.kind === "missing") return true;
  if (observation.kind === "invalid") {
    return observation.ageMs > Math.min(staleMs, INVALID_LOCK_GRACE_MS);
  }
  return (
    (observation.payload.pid !== process.pid && !isAlive(observation.payload.pid)) ||
    Date.now() - observation.payload.at > staleMs
  );
}

async function isStale(path: string, staleMs: number): Promise<boolean> {
  return isStaleObservation(await observe(path), staleMs);
}

function isAbandonedReclaim(observation: ScopeLockObservation): boolean {
  if (observation.kind === "missing") return false;
  if (observation.kind === "invalid") {
    return observation.ageMs > Math.min(RECLAIM_STALE_MS, INVALID_LOCK_GRACE_MS);
  }
  return (
    (observation.payload.pid !== process.pid && !isAlive(observation.payload.pid)) ||
    Date.now() - observation.payload.at > RECLAIM_STALE_MS
  );
}

async function tryAcquireReclaim(path: string): Promise<string | undefined> {
  const reclaim = `${path}.reclaim`;
  const nonce = randomUUID();
  try {
    const handle = await open(reclaim, "wx", 0o600);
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
  // A reclaimer that crashed mid-reclaim must not block reclaim forever. The
  // eviction is conditional: if a fresh token replaced the abandoned one after
  // our observation, it is restored instead of removed.
  const observation = await observe(reclaim);
  if (observation.kind !== "missing" && isAbandonedReclaim(observation)) {
    await evictAbandonedFile(reclaim, isAbandonedReclaim);
  }
  return undefined;
}

async function reclaimHeld(path: string, nonce: string): Promise<boolean> {
  const observation = await observe(`${path}.reclaim`);
  return observation.kind === "payload" && observation.payload.nonce === nonce;
}

async function releaseReclaim(path: string, nonce: string): Promise<void> {
  await releaseOwnedFile(`${path}.reclaim`, nonce);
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
      // R10: reclaiming needs the exclusive `.reclaim` token, then a second
      // observation before unlink. Without the token two waiters could both
      // observe a stale lock and one could unlink a fresh lock created by a
      // third writer in between.
      const reclaimNonce = await tryAcquireReclaim(path);
      if (reclaimNonce !== undefined) {
        let removed = false;
        let missing = false;
        try {
          // Re-verify ownership of the reclaim token immediately before the
          // destructive step: if our token was displaced, let the new holder win.
          if (await reclaimHeld(path, reclaimNonce)) {
            const outcome = await evictAbandonedFile(path, (observation) =>
              isStaleObservation(observation, options.staleMs),
            );
            removed = outcome === "evicted";
            missing = outcome === "missing";
          }
        } finally {
          await releaseReclaim(path, reclaimNonce).catch(() => undefined);
        }
        if (removed || missing) continue;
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
  await releaseOwnedFile(path, nonce);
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
