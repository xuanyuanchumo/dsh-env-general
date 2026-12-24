// R43: EnvSystemService lifecycle domain operations.
import { sanitizeEnv } from "./sanitize.js";
import { describeElevation, type ElevationStatus } from "./elevation.js";
import { listOsSnapshots, type OsSnapshotMeta } from "./snapshot.js";
import type { SystemServiceHost } from "./system-service-host.js";

/**
 * Kick the deferred startup scan and return a disposer. The timer is
 * intentionally short but asynchronous: service registration must finish
 * before the first registry query, and an unref'd timer cannot hold the host
 * process open during shutdown.
 */
export function start(host: SystemServiceHost): () => void {
  // Schema default is true; treating an explicit `false` as the only opt-out
  // also keeps embedders that construct the service directly consistent.
  const cleanup = () => {
    host.inventoryCache.dispose();
  };
  if (host.config.inventoryWarmup === false) return cleanup;
  let disposed = false;
  const timer = setTimeout(() => {
    if (disposed) return;
    void host.inventory(undefined, { trigger: "startup" }).catch(() => undefined);
  }, 50);
  timer.unref?.();
  return () => {
    disposed = true;
    clearTimeout(timer);
    cleanup();
  };
}

/**
 * Values-free description of the host's elevation state. Desktop hosts get
 * an exact executable path and a manual PowerShell relaunch command; CLI
 * and non-Windows hosts keep the generic manual guidance.
 */
export async function elevation(host: SystemServiceHost): Promise<ElevationStatus> {
  const elevated = await host.isElevated();
  return describeElevation({
    platform: host.deps.platform,
    elevated,
    env: host.elevationDeps.env,
    execPath: host.elevationDeps.execPath,
    versions: host.elevationDeps.versions,
    ipc: host.elevationDeps.ipc,
    exists: host.elevationDeps.exists,
  });
}

/** Whether this process has the OS privilege needed for machine writes. */
export async function isElevated(host: SystemServiceHost): Promise<boolean> {
  if (host.deps.platform !== "win32") {
    return typeof process.getuid === "function" && process.getuid() === 0;
  }
  return host.deps.isElevated();
}

/** Platform and supported scopes. */
export function capabilities(host: SystemServiceHost): {
  platform: NodeJS.Platform;
  reads: string[];
  writes: string[];
} {
  const windows = host.deps.platform === "win32";
  return {
    platform: host.deps.platform,
    // Windows exposes the machine store, the session's volatile store and the
    // PowerShell/Git Bash profile inventory as read-only domains; POSIX keeps
    // user values in shell rc files.
    reads: windows ? ["user", "sys", "volatile", "shell"] : ["user", "shell"],
    writes: windows ? (host.machineAllowed() ? ["user", "sys"] : ["user"]) : ["user"],
  };
}

/**
 * Directory that owns pre-write snapshots (R1) and scope locks (R3).
 * Prefers an injected deps value (hermetic tests), then the core service's
 * `dataDir`. Uses the owner context because Cordis rebinds `this.ctx` to
 * the caller when the service is invoked through another plugin.
 */
export function dataDir(host: SystemServiceHost): string | undefined {
  if (host.explicitDataDir !== undefined) return host.explicitDataDir;
  const core = (
    host.ownerContext as unknown as {
      get?: (name: string) => { dataDir?: string } | undefined;
    }
  ).get?.("envCore");
  return typeof core?.dataDir === "string" && core.dataDir.length > 0 ? core.dataDir : undefined;
}

/**
 * The registry is writable only when a human enabled the session-only panel
 * opt-in on the core service. The provider never turns this on by itself;
 * the legacy `allowSystemWrite` config key is accepted but ignored.
 */
export function machineAllowed(host: SystemServiceHost): boolean {
  const core = (
    host.ctx as unknown as {
      get?: (name: string) => { machineWriteAllowed?: () => boolean } | undefined;
    }
  ).get?.("envCore");
  return core?.machineWriteAllowed?.() === true;
}

/** Drop cached OS values after a write or a cross-process change. */
export function invalidate(host: SystemServiceHost): void {
  host.inventoryCache.invalidate();
}

/** Sanitized copy of the current process environment. */
export function childEnv(host: SystemServiceHost): NodeJS.ProcessEnv {
  return host.config.sanitizeEnv ? sanitizeEnv() : { ...process.env };
}

/** Values-free metadata of retained OS snapshots (optionally one scope). */
export async function osSnapshots(
  host: SystemServiceHost,
  scope?: "user" | "sys",
): Promise<OsSnapshotMeta[]> {
  const dataDir = host.dataDir();
  if (dataDir === undefined) return [];
  return listOsSnapshots(dataDir, scope);
}
