import type { Context } from "@deepseek-ai/cordis";
import { configureSettings } from "dsh-env-core";
import { Config, EnvSystemService } from "./service.js";
import { broadcastWindowsEnvironment, writeWindows } from "./windows.js";

export { Config, EnvSystemService } from "./service.js";
export type {
  ElevationDeps,
  EnvSystemDeps,
  SafetyReportOptions,
  SystemRestoreChanges,
  SystemRestoreOptions,
  SystemRestoreReport,
  SystemWrite,
  SystemWriteReport,
  TerminalReportView,
  TerminalSampleSummary,
  TerminalSamplingView,
} from "./service.js";
export { describeElevation } from "./elevation.js";
export type { ElevationInput, ElevationMode, ElevationStatus, RelaunchBlock } from "./elevation.js";
export {
  posixProfilePath,
  posixProfileTargets,
  POSIX_PROFILE_CANDIDATES,
  readPosix,
  readPosixProfiles,
  writePosix,
  writePosixProfiles,
} from "./posix.js";
export type { PosixProfileDialect, PosixProfileTarget, PosixWriteOptions } from "./posix.js";
export {
  OS_SNAPSHOT_DIR,
  OS_SNAPSHOT_KEY_FILE,
  OS_SNAPSHOT_VERSION,
  LEGACY_OS_SNAPSHOT_VERSION,
  DEFAULT_SNAPSHOT_KEEP,
  MAX_SNAPSHOT_KEEP,
  MAX_SNAPSHOT_BYTES,
  MAX_SNAPSHOT_KEY_BYTES,
  snapshotDir,
  snapshotKeyPath,
  snapshotFileName,
  redactSnapshotBefore,
  loadOrCreateSnapshotKey,
  migrateLegacySnapshots,
  parseOsSnapshot,
  writeOsSnapshot,
  pruneOsSnapshots,
  listOsSnapshots,
  readOsSnapshot,
  readLatestOsSnapshot,
  planOsRestore,
} from "./snapshot.js";
export type {
  OsRestorePlan,
  OsSnapshotChanges,
  OsSnapshotInput,
  OsSnapshotMeta,
  OsSnapshotOptions,
  OsSnapshotRecord,
  OsSnapshotScope,
} from "./snapshot.js";
export {
  OS_LOCK_DIR,
  DEFAULT_SCOPE_LOCK_OPTIONS,
  evictAbandonedFile,
  releaseOwnedFile,
  scopeLockPath,
  scopeReclaimPath,
  withScopeLock,
} from "./scope-lock.js";
export type { ScopeLockEviction, ScopeLockObservation, ScopeLockOptions } from "./scope-lock.js";
export {
  countPathSegments,
  detectTerminalShells,
  inspectManagedBlock,
  inspectTerminalProfiles,
  sampleShellCandidates,
  terminalInventory,
} from "./terminal.js";
export type {
  TerminalInventory,
  TerminalInventoryOptions,
  TerminalProfileDeps,
  TerminalProfileGroup,
  TerminalProfileInfo,
  TerminalShellInfo,
  TerminalShellKind,
} from "./terminal.js";
export {
  POWERSHELL_SAMPLE_COMMAND,
  SHELL_SAMPLE_CANDIDATES,
  SHELL_SAMPLE_COMMAND,
  SHELL_SAMPLE_DEFAULTS,
  parseShellSample,
  runShellCommand,
  sampleShellEnvironment,
  shellSampleArgs,
  shellSampleChildEnv,
  windowsShellSampleCandidates,
} from "./shell-sample.js";
export type { ShellSample, ShellSampleMode, ShellSampleOptions } from "./shell-sample.js";
export {
  ENVIRONMENT_BROADCAST_CHANNEL,
  REGISTRY_PATHS,
  broadcastWindowsEnvironment,
  classifyRegistryError,
  decodeRegistryOutput,
  isElevatedWindows,
  parseRegQuery,
  parseRegQueryEntries,
  readWindows,
  registryValueType,
  writeWindows,
} from "./windows.js";
export type {
  BroadcastRunner,
  RegistryEntry,
  RegistryRunner,
  RegistryValueType,
  WindowsScope,
} from "./windows.js";
export { isSecretName, sanitizeEnv } from "./sanitize.js";
export {
  DEFAULT_SAFETY_LIMITS,
  MAX_OS_VALUE_BYTES,
  MAX_PATH_BYTES,
  WARN_PATH_BYTES,
  WINDOWS_EXPANDABLE_KEYS,
  guardSystemWrite,
  inspectPathValue,
  isExpandableWindowsKey,
  isProtectedKey,
  protectedKeys,
} from "./safety.js";
export type {
  GuardOptions,
  GuardedWrite,
  HardeningLayers,
  PathFinding,
  PathFindingCode,
  PathInspection,
  PathRisk,
  SafetyLimits,
  ScopePathReport,
  SnapshotSummary,
  StatPath,
  SystemSafetyReport,
} from "./safety.js";
export {
  OS_DOMAINS,
  OS_MERGE_ORDER,
  mergeDomains,
  parsePowerShellProfile,
  parseShellProfile,
  powershellProfileFiles,
  readOsDomains,
  readShellProfiles,
  readWindowsShellProfiles,
  shellProfileFiles,
} from "./domains.js";
export type { OsDomain, OsDomainDeps, OsDomainRead, ShellProfileRead } from "./domains.js";
export {
  OsInventoryCache,
  type OsInventory,
  type OsInventoryDeps,
  type OsInventoryOptions,
  type OsScanDomainView,
  type OsScanState,
  type OsScanTrigger,
  type OsScanView,
} from "./inventory.js";
export { mergeScopePath, syncSystemScope, syncUserScope } from "./sync.js";
export type {
  PathMergeInput,
  PathMergeResult,
  ScopeChange,
  ScopePathStrategy,
  ScopeSyncResult,
  SystemDomainRead,
  SystemScope,
  SystemTarget,
} from "./sync.js";
export { applyHostPathPlan, planHostPathSync, syncHostPath } from "./host-env.js";
export type {
  HostPathPlan,
  HostPathPlanInput,
  LivePathScope,
  LivePathSyncReport,
} from "./host-env.js";

/** Plugin name used in logs. */
export const name = "dsh-env-system";

/**
 * Write adapter used by the mounted plugin. Kept as a named export so the
 * wiring can be exercised without constructing a full host context; the
 * library default stays silent for embedders and unit tests.
 */
export function writeWindowsWithBroadcast(
  scope: "user" | "sys",
  changes: { set: Record<string, string>; unset: readonly string[] },
): Promise<void> {
  return writeWindows(scope, changes, undefined, broadcastWindowsEnvironment);
}

/** Mount the system provider service. */
export function apply(ctx: Context, config: Config): void {
  configureSettings(ctx, "dsh-env-system: settings page");
  const service = new EnvSystemService(ctx, config, {
    writeWindows: writeWindowsWithBroadcast,
    hostEnv: process.env,
  });
  // Deferred and unref'd: registration returns before any registry query, and
  // an idle host can still exit without waiting for the inventory.
  ctx.effect(() => service.start(), "dsh-env-system: inventory warmup");
}
