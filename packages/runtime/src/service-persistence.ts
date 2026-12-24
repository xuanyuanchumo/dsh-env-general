// R43: persistence domain extracted from service.ts.
// Internal host surface stays package-private; public exports remain on service.ts.
import { mkdir, readFile, rm, writeFile, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { EnvError, ErrorCode, sanitizeDiagnosticText } from "dsh-env-core";
import { sanitizeEnv } from "dsh-env-system";
import { type RuntimeJobView } from "./jobs.js";
import { acquireFileLock } from "./file-lock.js";
import { type RuntimeDoc } from "./types.js";
import {
  SAVE_RETRY_DELAYS,
  canonicalJson,
  configFingerprint,
  configOf,
  mergeConfig,
  preferredJob,
  type ConfigConflictChoices,
  type ConfigConflictDetails,
  type RuntimeConfig,
} from "./config.js";
import { execFileAsync } from "./platform.js";
import type { EnvRuntimeService } from "./service.js";

type Host = Pick<
  EnvRuntimeService,
  | "cancelSaveRetry"
  | "config"
  | "configBaseline"
  | "disposed"
  | "doc"
  | "docPath"
  | "jobs"
  | "loaded"
  | "lock"
  | "mergeJobsWithDisk"
  | "normalizeDoc"
  | "persistRuntimeConfig"
  | "persistenceFailure"
  | "readDiskDoc"
  | "saveDoc"
  | "saveRetryAttempts"
  | "saveRetryEpoch"
  | "saveRetryTimer"
  | "scheduleSaveRetry"
  | "specs"
>;

export function normalizeDoc(host: Host, parsed: RuntimeDoc): RuntimeDoc {
  const doc: RuntimeDoc = { ...parsed, locks: parsed.locks ?? {} };
  const overrides = doc.envKeyOverrides;
  if (overrides) {
    const kept = Object.entries(overrides).filter(
      ([id, key]) => host.specs.find((spec) => spec.id === id)?.envKey !== key,
    );
    if (kept.length === 0) delete doc.envKeyOverrides;
    else doc.envKeyOverrides = Object.fromEntries(kept);
  }
  return doc;
}

export async function loadDoc(host: Host): Promise<void> {
  try {
    const text = await readFile(host.docPath, "utf8");
    const parsed = JSON.parse(text) as RuntimeDoc;
    if (parsed && parsed.version === 1 && parsed.sources) {
      host.doc = host.normalizeDoc(parsed);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const stored = host.doc.jobs ?? [];
  host.configBaseline = configOf(host.doc);
  host.jobs.restore(stored);
  if (stored.some((job) => job.status === "running")) {
    // No process owns a running job after a restart; persist the correction
    // so a second restart does not report the same job again.
    host.doc.jobs = host.jobs.list();
    void host.saveDoc().catch(() => undefined);
  }
}

export async function saveDoc(host: Host): Promise<void> {
  if (host.disposed) {
    throw new EnvError(ErrorCode.aborted, "runtime service disposed");
  }
  // A manual or retry-triggered save supersedes any pending timer; attempts
  // keep accumulating until one save succeeds.
  if (host.saveRetryTimer) {
    clearTimeout(host.saveRetryTimer);
    host.saveRetryTimer = undefined;
  }
  const retryEpoch = host.saveRetryEpoch;
  // Serialize renames so an older snapshot cannot overwrite a newer one, and
  // take a cross-process lock so two hosts sharing `dataDir` cannot interleave
  // a read-modify-write of the same runtime.json.
  return host.lock("doc-save", async () => {
    let fileLock: Awaited<ReturnType<typeof acquireFileLock>> | undefined;
    let configDirty = false;
    try {
      // Attribute a failure correctly even when mkdir itself fails before the
      // lock and merge steps run.
      configDirty =
        host.configBaseline === undefined ||
        configFingerprint(host.doc) !== canonicalJson(host.configBaseline);
      await mkdir(dirname(host.docPath), { recursive: true });
      fileLock = await acquireFileLock(`${host.docPath}.lock`, {
        timeoutMs: host.config.lockTimeoutMs,
        staleMs: host.config.lockStaleMs,
        retryMs: host.config.lockRetryMs,
      });
      // Job history merges by id. Configuration merges three ways from the
      // load/save baseline: non-overlapping edits survive, overlapping edits
      // are refused instead of silently overwriting another window.
      const disk = await host.readDiskDoc();
      let nextConfig = configOf(host.doc);
      if (disk) {
        const base = host.configBaseline;
        if (base) {
          const merged = mergeConfig(base, configOf(host.doc), configOf(disk));
          if (merged.conflicts.length > 0) {
            throw new EnvError(
              ErrorCode.stateInconsistent,
              `runtime.json configuration changed by another DSH window in overlapping fields (${merged.conflicts
                .map((field) => field.path)
                .join(", ")}); reopen the panel before saving`,
              { details: { conflicts: merged.conflicts } satisfies ConfigConflictDetails },
            );
          }
          nextConfig = merged.value;
        } else {
          nextConfig = configOf(disk);
        }
      }
      await host.persistRuntimeConfig(nextConfig);
    } catch (error) {
      const message = (error as Error).message ?? String(error);
      const conflict =
        error instanceof EnvError &&
        error.code === ErrorCode.stateInconsistent &&
        message.includes("configuration changed");
      const subject = configDirty ? "runtime configuration and job history" : "job history";
      host.persistenceFailure = `${subject} not saved${
        host.saveRetryAttempts > 0 ? ` after ${host.saveRetryAttempts} retries` : ""
      }: ${message}`;
      // A configuration conflict needs a user decision; retrying the same
      // document would fail forever. Transient I/O failures use the backoff,
      // unless an explicit conflict action cancelled this retry chain.
      if (!conflict && host.saveRetryEpoch === retryEpoch) host.scheduleSaveRetry(retryEpoch);
      throw error;
    } finally {
      await fileLock?.release();
    }
  });
}

export async function persistRuntimeConfig(host: Host, value: RuntimeConfig): Promise<void> {
  host.doc = { ...value, jobs: host.doc.jobs } as RuntimeDoc;
  host.doc.jobs = await host.mergeJobsWithDisk(host.doc.jobs ?? []);
  const tmp = `${host.docPath}.tmp-${randomUUID().slice(0, 8)}`;
  try {
    await writeFile(tmp, JSON.stringify(host.doc, null, 2), { mode: 0o600 });
    await rename(tmp, host.docPath);
  } catch (error) {
    // A failed write/rename must not leave a temporary document behind.
    await rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
  host.configBaseline = configOf(host.doc);
  host.persistenceFailure = undefined;
  host.saveRetryAttempts = 0;
}

export async function resolveConfigConflict(
  host: Host,
  choices: ConfigConflictChoices,
): Promise<{ resolved: string[] }> {
  await host.loaded;
  host.cancelSaveRetry();
  return host.lock("doc-save", async () => {
    let fileLock: Awaited<ReturnType<typeof acquireFileLock>> | undefined;
    try {
      await mkdir(dirname(host.docPath), { recursive: true });
      fileLock = await acquireFileLock(`${host.docPath}.lock`, {
        timeoutMs: host.config.lockTimeoutMs,
        staleMs: host.config.lockStaleMs,
        retryMs: host.config.lockRetryMs,
      });
      const disk = await host.readDiskDoc();
      const base = host.configBaseline;
      if (!disk || !base) {
        throw new EnvError(
          ErrorCode.stateInconsistent,
          "runtime.json is unavailable; reload the panel before resolving conflicts",
        );
      }
      const merged = mergeConfig(base, configOf(host.doc), configOf(disk), choices);
      if (merged.conflicts.length > 0) {
        throw new EnvError(
          ErrorCode.stateInconsistent,
          `runtime.json still has overlapping fields (${merged.conflicts
            .map((field) => field.path)
            .join(", ")}); choose mine or disk for every field`,
          { details: { conflicts: merged.conflicts } satisfies ConfigConflictDetails },
        );
      }
      await host.persistRuntimeConfig(merged.value);
      return { resolved: Object.keys(choices) };
    } finally {
      await fileLock?.release();
    }
  });
}

export async function discardConfigChanges(host: Host): Promise<void> {
  await host.loaded;
  host.cancelSaveRetry();
  await host.lock("doc-save", async () => {
    const disk = await host.readDiskDoc();
    if (!disk) {
      throw new EnvError(
        ErrorCode.stateInconsistent,
        "runtime.json is unavailable; there is nothing to reload",
      );
    }
    host.doc = { ...disk, jobs: host.doc.jobs };
    host.configBaseline = configOf(host.doc);
    host.persistenceFailure = undefined;
    host.saveRetryAttempts = 0;
  });
}

export function persistenceWarning(host: Host): string | undefined {
  return host.persistenceFailure;
}

export function healthSnapshot(host: Host): {
  status: "ok" | "degraded";
  persistenceFailure?: string;
  jobs: { total: number; running: number; failed: number; interrupted: number };
} {
  const jobs = host.jobs.list();
  const failure = host.persistenceFailure
    ? sanitizeDiagnosticText(host.persistenceFailure, 240)
    : undefined;
  return {
    status: failure ? "degraded" : "ok",
    ...(failure ? { persistenceFailure: failure } : {}),
    jobs: {
      total: jobs.length,
      running: jobs.filter((job) => job.status === "running").length,
      failed: jobs.filter((job) => job.status === "failed").length,
      interrupted: jobs.filter((job) => job.status === "interrupted").length,
    },
  };
}

export function cancelSaveRetry(host: Host): void {
  host.saveRetryEpoch += 1;
  if (host.saveRetryTimer) {
    clearTimeout(host.saveRetryTimer);
    host.saveRetryTimer = undefined;
  }
}

export function scheduleSaveRetry(host: Host, epoch: number): void {
  const index = host.saveRetryAttempts;
  if (index >= SAVE_RETRY_DELAYS.length) return;
  const delay = SAVE_RETRY_DELAYS[index]!;
  host.saveRetryAttempts += 1;
  host.saveRetryTimer = setTimeout(() => {
    host.saveRetryTimer = undefined;
    // A conflict action may have cancelled this chain while the timer fired.
    if (host.saveRetryEpoch !== epoch) return;
    // The retry itself records a new failure and schedules the next step.
    void host.saveDoc().catch(() => undefined);
  }, delay);
  // Do not keep the host process alive only for a persistence retry.
  host.saveRetryTimer.unref?.();
}

export async function readDiskDoc(host: Host): Promise<RuntimeDoc | undefined> {
  try {
    const parsed = JSON.parse(await readFile(host.docPath, "utf8")) as RuntimeDoc;
    if (!parsed || parsed.version !== 1 || !parsed.sources) return undefined;
    // Normalize the same way `loadDoc` does so a missing optional map (or a
    // redundant env-key override pruned at load) is not mistaken for a
    // concurrent edit.
    return host.normalizeDoc(parsed);
  } catch {
    return undefined;
  }
}

export async function mergeJobsWithDisk(
  host: Host,
  memory: readonly RuntimeJobView[],
): Promise<RuntimeJobView[]> {
  let disk: RuntimeJobView[] = [];
  try {
    const parsed = JSON.parse(await readFile(host.docPath, "utf8")) as RuntimeDoc;
    disk = Array.isArray(parsed.jobs) ? parsed.jobs : [];
  } catch {
    // Missing or half-written file: the atomic rename keeps this rare.
  }
  const byId = new Map<string, RuntimeJobView>();
  for (const view of [...disk, ...memory]) {
    if (!view || typeof view.id !== "string") continue;
    const current = byId.get(view.id);
    byId.set(view.id, current ? preferredJob(current, view) : view);
  }
  return [...byId.values()].sort((left, right) => right.startedAt - left.startedAt);
}

export async function runCommand(
  host: Host,
  command: string,
  args: string[],
  options: { timeoutMs: number; signal?: AbortSignal },
): Promise<{ stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      windowsHide: true,
      timeout: options.timeoutMs,
      signal: options.signal,
      maxBuffer: 10 * 1024 * 1024,
      env: sanitizeEnv(process.env),
    });
    return { stdout, stderr };
  } catch (error) {
    const failure = error as {
      name?: string;
      code?: string;
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    if (failure.name === "AbortError") {
      throw new EnvError(ErrorCode.aborted, `${command} was cancelled`);
    }
    const detail =
      `${failure.stderr ?? ""} ${failure.stdout ?? ""} ${failure.message ?? ""}`.trim();
    throw new EnvError(ErrorCode.providerFailed, `${command} failed: ${detail}`);
  }
}
