import type { Context } from "@deepseek-ai/cordis";
import { ErrorCode, isEnvError } from "./errors.js";
import { runWithSession } from "./session.js";
import { configureSettings } from "./live-config.js";
import { assertHostContract, probeHostContract } from "./host-contract.js";
import { Config, EnvService } from "./service.js";

declare module "@deepseek-ai/cordis" {
  interface Context {
    envCore: EnvService;
  }
}

export { Config, EnvService, CHANGE_MARKER } from "./service.js";
export {
  configureSettings,
  liveConfig,
  ownSettingsNamespace,
  updateOwnVolatileSettings,
} from "./live-config.js";
export type {
  SettingsFace,
  SettingsMutationFace,
  SettingsWriteResult,
  VolatileValue,
} from "./live-config.js";
export {
  assertHostContract,
  FORWARD_HOST_LINES,
  HOST_FLOOR,
  hostContractSummary,
  hostTierOf,
  probeHostContract,
  readHostVersion,
  VERIFIED_HOSTS,
} from "./host-contract.js";
export type { HostCapability, HostContractReport, HostTier } from "./host-contract.js";
export { describeLaunchEnvironment } from "./launch-env.js";
export type {
  DescribeLaunchEnvironmentOptions,
  LaunchEnvironmentKeyView,
  LaunchEnvironmentSnapshotLike,
  LaunchEnvironmentSource,
  LaunchEnvironmentUnavailableReason,
  LaunchEnvironmentView,
} from "./launch-env.js";
export { currentSession, runWithSession } from "./session.js";
export type {
  Config as EnvConfig,
  CoreHealthStatus,
  CoreHealthView,
  EnvServiceDeps,
  ProjectWatchView,
  ResolveView,
} from "./service.js";
export {
  CoreDiagnostics,
  FileDiagnosticSink,
  createTraceId,
  isTraceId,
  normalizeTraceId,
  sanitizeDiagnosticText,
} from "./diagnostics.js";
export type {
  DiagnosticEntry,
  DiagnosticInput,
  DiagnosticLevel,
  DiagnosticsFileSink,
  DiagnosticsOptions,
  DiagnosticsSummary,
  FailureAuditInput,
  FailureAuditRecord,
} from "./diagnostics.js";
export { EnvError, ErrorCode, isEnvError } from "./errors.js";
export type { EnvErrorOptions } from "./errors.js";
export { DIAGNOSTIC_CODES } from "./types.js";
export {
  SCOPE_ORDER,
  createState,
  ensureScope,
  normalizeScopeId,
  parseScopeId,
  resolveScopeId,
  scopeChain,
  scopeRank,
} from "./scopes.js";
export { resolveLayers, mergeLayers } from "./merge.js";
export { MAX_EXPANDED_CHARS, interpolateValues } from "./interpolate.js";
export { globToRegExp, matchProjectScope, projectMatches } from "./project.js";
export { discoverProjectFile, parseProjectFile } from "./project-file.js";
export { watchProjectDirs } from "./project-watch.js";
export type { ProjectFileInfo } from "./project-file.js";
export type { ProjectWatchHandle, ProjectWatchOptions } from "./project-watch.js";
export type { MergeLayer, MergeResult } from "./merge.js";
export {
  applyOps,
  createEntry,
  createPlan,
  diffValues,
  ENV_KINDS,
  isEnvKind,
  isStrategy,
  isValidKey,
  isValidValue,
  STRATEGIES,
  validateKey,
  validateValue,
} from "./plan.js";
export { diagnoseAll, diagnoseScope } from "./diagnose.js";
export { comparableValue, diffScopeWithOs } from "./osdiff.js";
export type { OsDiffResult, OsDiffRow, OsDiffStatus } from "./osdiff.js";
export { formatEnvExport, parseEnvFile, toDotenv, toYaml } from "./envfile.js";
export type { EnvFileFormat, EnvFileRecord } from "./envfile.js";
export {
  isPathKey,
  isWindowsPlatform,
  joinPath,
  keyId,
  normalizeSegment,
  previewPath,
  reconcilePath,
  splitPath,
} from "./path.js";
export {
  FileBlobStore,
  FileStateStore,
  KvStateStore,
  MemoryBlobStore,
  MemoryStateStore,
  defaultDataDir,
  normalizeState,
  openKvStore,
} from "./store.js";
export type { BlobStore, StateStore } from "./store.js";
export type {
  ApplyResult,
  ChangePlan,
  Diagnostic,
  DiagnosticCode,
  DiffItem,
  EntryDetail,
  EntryView,
  EnvEntry,
  EnvKind,
  EnvOp,
  EnvState,
  JournalRecord,
  JournalSegment,
  LayerValue,
  PathLedger,
  ProjectActivation,
  ProjectActivationPreview,
  ResolvedValue,
  ScopeId,
  ScopeKind,
  ScopeNode,
  SetOptions,
  Severity,
  Snapshot,
  Strategy,
} from "./types.js";

/** Plugin name used in logs. */
export const name = "dsh-env-core";

/** Structural view of the host working-directory service. */
export interface WorkingDirectoryFace {
  get(session: object): string | undefined;
}

/** Minimal context surface used by the optional host bridge. */
interface HostBridgeContext {
  get?(name: string, strict?: boolean): unknown;
  on?(name: string, listener: unknown): unknown;
  logger?: { warn(message: string): void };
}

/**
 * Follow the host session working directory through `agent/pre-step`. The
 * bridge is optional: hosts without `workingDirectory` keep the explicit
 * `env_project activate` workflow. Listener failures are warned and never
 * block the model step.
 */
export function mountProjectAutoActivation(
  ctx: Context,
  service: EnvService,
  options: { enabled?: boolean } = {},
): boolean {
  if (options.enabled === false) return false;
  const host = ctx as unknown as HostBridgeContext;
  const directory = host.get?.("workingDirectory", false) as WorkingDirectoryFace | undefined;
  if (!directory || typeof directory.get !== "function" || typeof host.on !== "function")
    return false;
  const seen = new WeakMap<object, string>();
  const pending = new WeakMap<object, string>();
  const queues = new WeakMap<object, Promise<void>>();
  const handler = (payload: unknown, next: () => unknown): unknown => {
    const session = (payload as { agent?: { session?: object } }).agent?.session;
    if (!session || typeof session !== "object") return next();
    let cwd: string | undefined;
    try {
      cwd = directory.get(session);
    } catch (error) {
      host.logger?.warn(`dsh-env: working directory read failed: ${String(error)}`);
      (service as Partial<Pick<EnvService, "recordDiagnostic">>).recordDiagnostic?.({
        level: "warn",
        event: "project.working_directory_read_failed",
        source: "host",
        message: error instanceof Error ? error.message : String(error),
      });
      return next();
    }
    if (!cwd) return next();
    if (seen.get(session) === cwd && !pending.has(session)) return next();
    if (pending.get(session) === cwd) return next();
    const target = cwd;
    pending.set(session, target);
    const previous = queues.get(session) ?? Promise.resolve();
    const job = previous
      .catch(() => undefined)
      .then(async () => {
        try {
          await runWithSession(session, () => service.syncProjectDirectory(target));
          // Only remember a successful sync. A transient failure must retry on
          // the next pre-step instead of disabling auto activation for the
          // rest of the session.
          seen.set(session, target);
        } catch (error) {
          host.logger?.warn(
            `dsh-env: project auto activation failed for ${target}: ${String(error)}`,
          );
          (service as Partial<Pick<EnvService, "recordDiagnostic">>).recordDiagnostic?.({
            level: "warn",
            event: "project.auto_activation_failed",
            source: "host",
            message: error instanceof Error ? error.message : String(error),
          });
        } finally {
          if (pending.get(session) === target) pending.delete(session);
        }
      });
    queues.set(session, job);
    return job.then(() => {
      // A later pre-step may already have queued another cwd; only the last
      // job owns cleanup.
      if (queues.get(session) === job) queues.delete(session);
      return next();
    });
  };
  host.on("agent/pre-step", handler);
  return true;
}

/**
 * Release a session's project pointer and watcher interest when the host
 * disposes that agent. Without this hook a session that closes without an
 * explicit `env_project deactivate` would keep the shared watcher and its
 * owner entry alive until the whole process exits.
 */
export function mountProjectDisposal(
  ctx: Context,
  service: EnvService,
  options: { enabled?: boolean } = {},
): boolean {
  if (options.enabled === false) return false;
  const host = ctx as unknown as HostBridgeContext;
  if (typeof host.on !== "function") return false;
  host.on("agent/disposed", (payload: unknown) => {
    const session = (payload as { agent?: { session?: object } }).agent?.session;
    if (!session || typeof session !== "object") return;
    void runWithSession(session, () => service.deactivateProject()).catch((error: unknown) => {
      host.logger?.warn(`dsh-env: project release on session disposal failed: ${String(error)}`);
      (service as Partial<Pick<EnvService, "recordDiagnostic">>).recordDiagnostic?.({
        level: "warn",
        event: "project.dispose_release_failed",
        source: "host",
        message: error instanceof Error ? error.message : String(error),
      });
    });
  });
  return true;
}

/**
 * Mount the engine service. A live single-writer owner in another DSH window
 * is a normal multi-window state, not a fatal mount error: keep this host
 * alive in idle mode so its own tools/panel report `E_STATE_LOCKED` on use
 * instead of making the whole DSH application fail to start.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  configureSettings(ctx, "dsh-env-core: settings page");
  // Fail fast only when a primitive every package depends on is gone. Optional
  // services are reported, never asserted: their absence must degrade features
  // instead of blocking the mount.
  assertHostContract(probeHostContract(ctx));
  const service = new EnvService(ctx, config);
  mountProjectAutoActivation(ctx, service, { enabled: config.autoProjectActivation !== false });
  mountProjectDisposal(ctx, service);
  ctx.effect(() => () => {
    void service.dispose();
  });
  try {
    await service.ready();
  } catch (error) {
    if (isEnvError(error) && error.code === ErrorCode.stateLocked) {
      const host = ctx as unknown as HostBridgeContext;
      host.logger?.warn(`dsh-env: host stays idle; ${error.message}`);
      return;
    }
    throw error;
  }
}
