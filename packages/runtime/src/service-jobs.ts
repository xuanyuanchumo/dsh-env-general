// R43: jobs domain extracted from service.ts.
// Internal host surface stays package-private; public exports remain on service.ts.
import { writeFile, chmod } from "node:fs/promises";
import { join, resolve as resolvePath } from "node:path";
import { EnvError, ErrorCode } from "dsh-env-core";
import { type RuntimeJobView } from "./jobs.js";
import { type RuntimeLauncher, type RuntimeSpec } from "./types.js";
import { WINDOWS } from "./platform.js";
import type { EnvRuntimeService } from "./service.js";

type Host = Pick<
  EnvRuntimeService,
  | "exists"
  | "install"
  | "installBackground"
  | "jobs"
  | "jobsRefresh"
  | "jobsRefreshAt"
  | "loaded"
  | "readDiskDoc"
  | "refreshJobsFromDisk"
  | "spec"
>;

export function launchersFor(
  host: Host,
  entry: { bin?: Record<string, string> },
  spec: RuntimeSpec,
): RuntimeLauncher[] {
  const dynamic = Object.entries(entry.bin ?? {})
    .filter(([, script]) => /\.(?:c|m)?js$/iu.test(script))
    .map(([name, script]) => ({ name, script }));
  return dynamic.length > 0 ? dynamic : (spec.launchers ?? []);
}

export async function materializeLaunchers(
  host: Host,
  target: string,
  launchers: readonly RuntimeLauncher[],
): Promise<void> {
  if (launchers.length === 0) return;
  const root = resolvePath(target);
  for (const launcher of launchers) {
    const name = launcher.name.trim();
    const script = launcher.script.trim();
    if (!/^[A-Za-z0-9._-]+$/u.test(name) || !script) {
      throw new EnvError(ErrorCode.valueInvalid, `invalid launcher ${JSON.stringify(launcher)}`);
    }
    const scriptPath = resolvePath(root, script);
    if (!scriptPath.startsWith(root + (WINDOWS ? "\\" : "/"))) {
      throw new EnvError(ErrorCode.valueInvalid, `launcher script escapes ${target}`);
    }
    if (!(await host.exists(scriptPath))) {
      throw new EnvError(ErrorCode.verifyFailed, `launcher script ${scriptPath} is missing`);
    }
    const relative = script.replaceAll("\\", "/");
    if (WINDOWS) {
      await writeFile(
        join(root, `${name}.cmd`),
        `@echo off\r\nnode "%~dp0${relative.replaceAll("/", "\\")}" %*\r\n`,
      );
    }
    const shell = `#!/bin/sh\nexec node "$(dirname "$0")/${relative}" "$@"\n`;
    await writeFile(join(root, name), shell);
    if (!WINDOWS) await chmod(join(root, name), 0o755);
  }
}

export function installBackground(
  host: Host,
  id: string,
  version: string,
  sourceId?: string,
): string {
  void host.loaded;
  host.spec(id);
  return host.jobs.start(
    "install",
    `安装 ${id} ${version}`,
    (context) => host.install(id, version, sourceId, context.signal, context.progress),
    { runtimeId: id, version, sourceId },
  );
}

export function refreshJobsFromDisk(host: Host): void {
  const now = Date.now();
  if (host.jobsRefresh || now - host.jobsRefreshAt < 500) return;
  host.jobsRefreshAt = now;
  host.jobsRefresh = host.loaded
    .then(() => host.readDiskDoc())
    .then((disk) => {
      if (disk?.jobs) host.jobs.syncExternal(disk.jobs);
    })
    .catch(() => undefined)
    .finally(() => {
      host.jobsRefresh = undefined;
    });
}

export function jobList(host: Host): RuntimeJobView[] {
  host.refreshJobsFromDisk();
  return host.jobs.list();
}

export function jobGet(host: Host, id: string): RuntimeJobView | undefined {
  host.refreshJobsFromDisk();
  return host.jobs.get(id);
}

export function jobCancel(host: Host, id: string, reason?: string): boolean {
  return host.jobs.cancel(id, reason);
}

export function jobRetry(host: Host, id: string): string {
  const job = host.jobs.get(id);
  if (!job) {
    throw new EnvError(ErrorCode.valueInvalid, `unknown job: ${id}`);
  }
  if (job.status !== "failed" && job.status !== "interrupted") {
    throw new EnvError(
      ErrorCode.valueInvalid,
      `job ${id} is ${job.status}; only failed or interrupted jobs can be retried`,
    );
  }
  if (!job.request) {
    throw new EnvError(ErrorCode.valueInvalid, `job ${id} has no install request to replay`);
  }
  return host.installBackground(job.request.runtimeId, job.request.version, job.request.sourceId);
}
