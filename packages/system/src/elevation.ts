import { existsSync } from "node:fs";
import { posix, win32, type PlatformPath } from "node:path";

/** How the current DSH host was launched. */
export type ElevationMode = "desktop" | "cli" | "unsupported";

/** Why a guided elevated relaunch is not available. */
export type RelaunchBlock =
  | "already-elevated"
  | "not-windows"
  | "not-desktop"
  | "generic-process"
  | "missing-executable";

/** Values-free description of the host's elevation options. */
export interface ElevationStatus {
  platform: NodeJS.Platform;
  mode: ElevationMode;
  elevated: boolean;
  /** Desktop executable the user must relaunch elevated; desktop mode only. */
  appPath?: string;
  /** Process name shown for diagnostics (basename without `.exe`). */
  processName?: string;
  /** True when a concrete manual relaunch command can be offered. */
  canRelaunch: boolean;
  /** Manual PowerShell command; present only when {@link canRelaunch} is true. */
  command?: string;
  /** Machine-readable reason when `canRelaunch` is false. */
  reason?: RelaunchBlock;
}

/** Inputs for {@link describeElevation}; all injectable for tests. */
export interface ElevationInput {
  platform: NodeJS.Platform;
  elevated: boolean;
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  versions?: NodeJS.ProcessVersions;
  /** True only for the desktop's IPC-attached Node-mode child. */
  ipc?: boolean;
  exists?: (path: string) => boolean;
}

/**
 * Executable names that belong to generic runtimes rather than a stable
 * desktop application. Waiting for every `electron.exe` or `node.exe` to exit
 * would be ambiguous, so those hosts keep the manual path.
 */
const GENERIC_PROCESS_NAMES = new Set([
  "electron",
  "node",
  "node64",
  "powershell",
  "pwsh",
  "cmd",
  "bash",
  "sh",
  "java",
  "python",
  "python3",
]);

function fileExists(path: string, exists: (path: string) => boolean): boolean {
  try {
    return exists(path);
  } catch {
    return false;
  }
}

function pathFlavor(platform: NodeJS.Platform): PlatformPath {
  return platform === "win32" ? win32 : posix;
}

function processNameOf(appPath: string, platform: NodeJS.Platform): string {
  const name = pathFlavor(platform).basename(appPath);
  return name.toLowerCase().endsWith(".exe") ? name.slice(0, -4) : name;
}

function absoluteFor(value: string, platform: NodeJS.Platform): boolean {
  return pathFlavor(platform).isAbsolute(value);
}

/**
 * The desktop boot passes `DSH_DESKTOP_NODE_EXECUTABLE` to its Node-mode
 * child when a shell launcher is configured; the primary DSH child is spawned
 * without it, but it is attached to the main process over an IPC channel and
 * exposes `process.send`. A plain `dsh.cmd` launch reuses the same Electron
 * executable **without** IPC, so `ipc` is what separates a desktop host from
 * a CLI session running through the desktop's Node runtime.
 */
function desktopExecutable(input: ElevationInput): string | undefined {
  if (input.platform !== "win32") return undefined;
  const marker = input.env?.DSH_DESKTOP_NODE_EXECUTABLE?.trim();
  if (marker && absoluteFor(marker, input.platform)) return marker;
  if (
    input.versions?.electron &&
    input.execPath &&
    absoluteFor(input.execPath, input.platform) &&
    input.ipc === true
  ) {
    return input.execPath;
  }
  return undefined;
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** Describe the host without side effects. */
export function describeElevation(input: ElevationInput): ElevationStatus {
  const exists = input.exists ?? existsSync;
  const appPath = desktopExecutable(input);
  const base: ElevationStatus = {
    platform: input.platform,
    mode: appPath ? "desktop" : input.platform === "win32" ? "cli" : "unsupported",
    elevated: input.elevated,
    canRelaunch: false,
  };
  if (!appPath) {
    base.reason = input.platform === "win32" ? "not-desktop" : "not-windows";
    return base;
  }
  base.appPath = appPath;
  base.processName = processNameOf(appPath, input.platform);
  if (input.elevated) {
    base.reason = "already-elevated";
    return base;
  }
  if (!fileExists(appPath, exists)) {
    base.reason = "missing-executable";
    return base;
  }
  if (GENERIC_PROCESS_NAMES.has(base.processName?.toLowerCase() ?? "")) {
    base.reason = "generic-process";
    return base;
  }
  base.canRelaunch = true;
  base.command = `Start-Process -FilePath ${psQuote(appPath)} -Verb RunAs`;
  return base;
}
