// R43: EnvSystemService read domain operations.
import {
  EnvError,
  ErrorCode,
  updateOwnVolatileSettings,
  type SettingsWriteResult,
} from "dsh-env-core";
import { readOsDomains, type OsDomain, type OsDomainRead } from "./domains.js";
import { readShellProfiles, readWindowsShellProfiles } from "./shell-profiles.js";
import type { OsInventory, OsInventoryOptions, OsScanView } from "./inventory.js";
import { sampleShellEnvironment, type ShellSampleMode } from "./shell-sample.js";
import { countPathSegments, terminalInventory, type TerminalInventory } from "./terminal.js";
import type { TerminalReportView, TerminalSampleSummary } from "./service-contract.js";
import type { SystemServiceHost } from "./system-service-host.js";
import { messageOf } from "./system-service-helpers.js";

/** Read one OS scope. */
export async function read(
  host: SystemServiceHost,
  scope: "user" | "sys",
): Promise<Record<string, string>> {
  if (host.deps.platform === "win32") return host.deps.readWindows(scope);
  if (scope === "sys") {
    throw new EnvError(
      ErrorCode.scopeNotWritable,
      "system scope is not supported on this platform",
    );
  }
  return host.deps.readPosix();
}

/**
 * Read the surrounding environment domains without writing anything. Each
 * row reports availability separately so one unreadable domain (an unelevated
 * machine store, a missing profile) never hides the others. Public callers go
 * through the inventory cache so a startup warm-up and a panel open share one
 * scan; `readDomains` is the uncached primitive used by that cache.
 */
export async function domains(
  host: SystemServiceHost,
  ids?: readonly OsDomain[],
): Promise<OsDomainRead[]> {
  return (await host.inventory(ids)).domains;
}

/** Cached inventory with a values-free status projection. */
export async function inventory(
  host: SystemServiceHost,
  ids?: readonly OsDomain[],
  options: OsInventoryOptions = {},
): Promise<OsInventory> {
  return host.inventoryCache.get(ids, options);
}

/** Last scan status, starting a background scan when none is in flight. */
export async function scanStatus(
  host: SystemServiceHost,
  ids?: readonly OsDomain[],
): Promise<OsScanView> {
  const current = host.inventoryCache.status(ids);
  // `stale` also covers a failed scan. A later status request (a page reload,
  // for example) gets one background retry instead of pinning the error
  // forever; single-flight keeps concurrent callers from stampeding the OS.
  if (current.state === "idle" || current.stale) {
    // Never await here: the overview asks for a tiny status while the panel is
    // still painting. The scan itself is single-flight and reports `scanning`
    // on the next poll.
    void host.inventory(ids, { trigger: "request" }).catch(() => undefined);
  }
  return host.inventoryCache.status(ids);
}

export async function readDomains(
  host: SystemServiceHost,
  ids?: readonly OsDomain[],
): Promise<OsDomainRead[]> {
  let elevated = false;
  try {
    elevated = await host.isElevated();
  } catch {
    elevated = false;
  }
  return readOsDomains(ids, {
    platform: host.deps.platform,
    readRegistry: (scope) => host.deps.readWindows(scope),
    readProfile: () => host.deps.readPosix(),
    readShell: () =>
      host.deps.readShell
        ? host.deps.readShell()
        : host.deps.platform === "win32"
          ? readWindowsShellProfiles()
          : readShellProfiles(),
    ...(host.config.sampleShell
      ? {
          sampleShell: async () => {
            const sampled = await sampleShellEnvironment({
              platform: host.deps.platform,
              mode: host.config.shellSampleMode,
            });
            return { files: [sampled.shell], values: sampled.values, unresolved: [] };
          },
        }
      : {}),
    machineWritable: host.machineAllowed(),
    elevated,
  });
}

/**
 * Read-only terminal management view: detected shells, startup-file metadata
 * and the current opt-in sampling configuration. Never returns profile
 * variable values and never spawns a process.
 */
export async function terminalInfo(host: SystemServiceHost): Promise<TerminalReportView> {
  let inventory: TerminalInventory = { shells: [], profiles: [] };
  let error: string | undefined;
  try {
    inventory = host.terminalReader
      ? await host.terminalReader()
      : await terminalInventory({ platform: host.deps.platform });
  } catch (reason) {
    error = messageOf(reason);
  }
  const shells = Array.isArray(inventory.shells) ? inventory.shells : [];
  const profiles = Array.isArray(inventory.profiles) ? inventory.profiles : [];
  const sampleShell = shells.find((row) => row.sampleCapable)?.path;
  return {
    platform: host.deps.platform,
    shells,
    profiles,
    sampling: {
      enabled: host.config.sampleShell === true,
      mode: host.config.shellSampleMode === "login" ? "login" : "clean",
      capable: sampleShell !== undefined,
      ...(sampleShell !== undefined ? { shell: sampleShell } : {}),
    },
    capabilities: host.capabilities(),
    profileWritable: host.deps.platform !== "win32",
    ...(error !== undefined ? { error } : {}),
  };
}

/**
 * Run one explicit shell sample when the opt-in is enabled. Returns counts
 * and PATH segment metadata only; raw sampled values stay in memory for the
 * shell domain and never travel through this summary.
 */
export async function sampleTerminal(host: SystemServiceHost): Promise<TerminalSampleSummary> {
  const mode: ShellSampleMode = host.config.shellSampleMode === "login" ? "login" : "clean";
  if (host.config.sampleShell !== true) {
    return { sampled: false, reason: "disabled", mode };
  }
  const sampled = await (host.sampleRunner ?? sampleShellEnvironment)({
    platform: host.deps.platform,
    mode,
  });
  const windows = host.deps.platform === "win32";
  const pathEntry = Object.entries(sampled.values).find(([key]) => key.toLowerCase() === "path");
  return {
    sampled: true,
    mode,
    shell: sampled.shell,
    count: Object.keys(sampled.values).length,
    truncated: sampled.truncated,
    pathSegments: countPathSegments(pathEntry?.[1] ?? "", windows),
  };
}

/** Persist this plugin's own sampling fields through the host settings page. */
export async function configureSampling(
  host: SystemServiceHost,
  patch: {
    enabled?: boolean;
    mode?: ShellSampleMode;
  },
): Promise<SettingsWriteResult> {
  const next: Record<string, unknown> = {};
  if (typeof patch.enabled === "boolean") next.sampleShell = patch.enabled;
  if (patch.mode === "clean" || patch.mode === "login") next.shellSampleMode = patch.mode;
  if (Object.keys(next).length === 0) return { updated: false, reason: "empty_patch" };
  const result = await updateOwnVolatileSettings(host.ownerContext, next);
  if (result.updated) host.invalidate();
  return result;
}
