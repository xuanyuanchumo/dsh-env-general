import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { mkdir, open, readFile, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { EnvError, ErrorCode } from "./errors.js";

/** Name of the single-writer marker inside the data directory. */
export const OWNER_LOCK_FILE = ".dsh-env.owner";

/** Process start time, used to tell a live owner from a reused pid. */
const PROCESS_STARTED_AT = Math.round(Date.now() - process.uptime() * 1000);

/** A malformed marker is not stolen until it is clearly not a partial write. */
const INVALID_LOCK_GRACE_MS = 5_000;

/** Tolerance between Node's process.uptime() estimate and OS process creation. */
const PROCESS_START_TOLERANCE_MS = 5_000;

/** Bound for the rare OS process-start probe run while resolving a live marker. */
const PROCESS_PROBE_TIMEOUT_MS = 5_000;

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

interface OwnerEntry {
  path: string;
  record: OwnerRecord;
  refs: number;
}

type Observation =
  | { kind: "missing" }
  | { kind: "invalid"; ageMs: number }
  | { kind: "record"; record: OwnerRecord };

const owners = new Map<string, OwnerEntry>();
const acquiring = new Map<string, Promise<OwnerEntry>>();
/** Removals in flight; a reacquire must wait so it cannot reuse a dying marker. */
const releasing = new Map<string, Promise<void>>();
let exitHookInstalled = false;

function ownerPath(dataDir: string): string {
  return join(resolve(dataDir), OWNER_LOCK_FILE);
}

function newRecord(): OwnerRecord {
  return {
    pid: process.pid,
    startedAt: PROCESS_STARTED_AT,
    token: randomUUID(),
    createdAt: new Date().toISOString(),
  };
}

function isOwnerRecord(value: unknown): value is OwnerRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<OwnerRecord>;
  return (
    Number.isInteger(record.pid) &&
    (record.pid ?? 0) > 0 &&
    typeof record.startedAt === "number" &&
    Number.isFinite(record.startedAt) &&
    typeof record.token === "string" &&
    record.token.length > 0 &&
    typeof record.createdAt === "string"
  );
}

function isSameProcess(record: OwnerRecord): boolean {
  return record.pid === process.pid && Math.abs(record.startedAt - PROCESS_STARTED_AT) <= 2_000;
}

/** True when the pid still exists; `EPERM` means it exists but is not ours. */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function runProcessProbe(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        encoding: "utf8",
        timeout: PROCESS_PROBE_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 4_096,
      },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      },
    );
  });
}

async function windowsProcessStartedAt(pid: number): Promise<number | undefined> {
  const root = process.env.SystemRoot ?? "C:\\Windows";
  const shell = join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // .NET Process.StartTime reads the kernel start timestamp directly and avoids
  // the cold CIM/WMI session overhead that can exceed the probe budget on busy
  // Windows hosts; access errors still degrade to `undefined` (conservative).
  const command =
    `$p = [System.Diagnostics.Process]::GetProcessById(${pid}); ` +
    `if ($p) { $p.StartTime.ToUniversalTime().ToString("o") }`;
  const stdout = await runProcessProbe(shell, [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    command,
  ]);
  const startedAt = Date.parse(stdout.trim());
  return Number.isFinite(startedAt) ? startedAt : undefined;
}

async function linuxProcessStartedAt(pid: number): Promise<number | undefined> {
  const stat = await readFile(`/proc/${pid}/stat`, "utf8");
  const close = stat.lastIndexOf(")");
  if (close < 0) return undefined;
  const fields = stat.slice(close + 2).split(" ");
  const ticks = Number(fields[19]);
  const uptime = Number((await readFile("/proc/uptime", "utf8")).split(" ")[0]);
  if (!Number.isFinite(ticks) || !Number.isFinite(uptime)) return undefined;
  return Date.now() - (uptime - ticks / 100) * 1000;
}

async function posixPsProcessStartedAt(pid: number): Promise<number | undefined> {
  const stdout = await runProcessProbe("ps", ["-o", "lstart=", "-p", String(pid)]);
  const startedAt = Date.parse(stdout.trim());
  return Number.isFinite(startedAt) ? startedAt : undefined;
}

/**
 * Best-effort OS start time (epoch milliseconds) for a live pid. When the
 * probe cannot tell (unsupported platform, timeout, permissions), callers must
 * stay conservative and treat the marker as live.
 */
export async function probeProcessStartedAt(pid: number): Promise<number | undefined> {
  try {
    if (process.platform === "win32") return await windowsProcessStartedAt(pid);
    if (process.platform === "linux") return await linuxProcessStartedAt(pid);
    return await posixPsProcessStartedAt(pid);
  } catch {
    return undefined;
  }
}

function processStartMatches(recorded: number, actual: number): boolean {
  return Number.isFinite(actual) && Math.abs(actual - recorded) <= PROCESS_START_TOLERANCE_MS;
}

async function observe(path: string): Promise<Observation> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
    throw error;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (isOwnerRecord(parsed)) return { kind: "record", record: parsed };
  } catch {
    // Fall through to the age check; a creator may still be writing.
  }
  try {
    const info = await stat(path);
    return { kind: "invalid", ageMs: Math.max(0, Date.now() - info.mtimeMs) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
    throw error;
  }
}

async function isStale(observation: Observation, probe: ProcessStartProbe): Promise<boolean> {
  if (observation.kind === "missing") return true;
  if (observation.kind === "invalid") return observation.ageMs > INVALID_LOCK_GRACE_MS;
  const { record } = observation;
  if (isSameProcess(record) || !isProcessAlive(record.pid)) return true;
  let actual: number | undefined;
  try {
    actual = await probe(record.pid);
  } catch {
    // An unavailable OS probe must never let a live owner be stolen.
    return false;
  }
  if (actual === undefined) return false;
  return !processStartMatches(record.startedAt, actual);
}

function lockedError(path: string, record?: OwnerRecord, cause?: unknown): EnvError {
  const owner = record
    ? `pid ${record.pid}, started ${new Date(record.startedAt).toISOString()}`
    : "an unknown process";
  return new EnvError(
    ErrorCode.stateLocked,
    `state directory is already owned by ${owner}: ${path}. Close the other DSH window; remove the marker only after verifying that process is gone.`,
    cause === undefined ? undefined : { cause },
  );
}

async function createMarker(path: string, record: OwnerRecord): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(record)}\n`, "utf8");
    await handle.sync();
  } catch (error) {
    await rm(path, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await handle.close();
  }
}

async function acquireEntry(path: string, probe: ProcessStartProbe): Promise<OwnerEntry> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const record = newRecord();
    try {
      await createMarker(path, record);
      return { path, record, refs: 0 };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const observation = await observe(path);
      if (observation.kind === "missing") continue;
      if (await isStale(observation, probe)) {
        // Best-effort recovery. Re-check before removing so a fresh marker
        // created by another process is not deleted by a slow stale reader.
        const current = await observe(path);
        if (current.kind === "record" && isSameProcess(current.record)) {
          return { path, record: current.record, refs: 0 };
        }
        if (await isStale(current, probe)) {
          await rm(path, { force: true });
          continue;
        }
        throw lockedError(path, current.kind === "record" ? current.record : undefined, error);
      }
      throw lockedError(
        path,
        observation.kind === "record" ? observation.record : undefined,
        error,
      );
    }
  }
  throw lockedError(path);
}

async function removeIfOwned(entry: OwnerEntry): Promise<void> {
  try {
    const observation = await observe(entry.path);
    if (observation.kind !== "record" || observation.record.token !== entry.record.token) return;
    await rm(entry.path, { force: true });
  } catch {
    // The process is exiting or the directory is gone; the marker is advisory.
  }
}

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once("exit", releaseAllOwnersSync);
}

/** Synchronous best-effort cleanup for process exit and tests. */
export function releaseAllOwnersSync(): void {
  for (const entry of owners.values()) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(entry.path, "utf8"));
      if (isOwnerRecord(parsed) && parsed.token === entry.record.token) {
        rmSync(entry.path, { force: true });
      }
    } catch {
      // Best-effort cleanup only; never turn process exit into an error.
    }
  }
  owners.clear();
}

function leaseFor(key: string, entry: OwnerEntry): OwnerLease {
  let released = false;
  return {
    path: entry.path,
    async release(): Promise<void> {
      if (released) return;
      released = true;
      entry.refs -= 1;
      if (entry.refs > 0) return;
      // Keep the removal observable before dropping the owner. A concurrent
      // acquire waits for it instead of reusing a marker that is about to go.
      const removal = removeIfOwned(entry);
      releasing.set(key, removal);
      if (owners.get(key) === entry) owners.delete(key);
      try {
        await removal;
      } finally {
        if (releasing.get(key) === removal) releasing.delete(key);
      }
    },
  };
}

/**
 * Acquire the single-writer lease for one data directory. Multiple callers in
 * the same process share one marker through a reference count; a second live
 * process receives `E_STATE_LOCKED` instead of silently overwriting state.
 */
export async function acquireDataDirOwner(
  dataDir: string,
  options: OwnerAcquireOptions = {},
): Promise<OwnerLease> {
  const key = resolve(dataDir);
  const path = ownerPath(key);
  const probe = options.processStartProbe ?? probeProcessStartedAt;
  for (;;) {
    const removal = releasing.get(key);
    if (removal) {
      await removal;
      continue;
    }
    const existing = owners.get(key);
    if (existing) {
      existing.refs += 1;
      return leaseFor(key, existing);
    }
    break;
  }

  let pending = acquiring.get(key);
  if (!pending) {
    pending = acquireEntry(path, probe);
    acquiring.set(key, pending);
  }
  try {
    const entry = await pending;
    const current = owners.get(key);
    const target = current ?? entry;
    if (!current) {
      owners.set(key, target);
      installExitHook();
    }
    target.refs += 1;
    return leaseFor(key, target);
  } finally {
    if (acquiring.get(key) === pending) acquiring.delete(key);
  }
}
