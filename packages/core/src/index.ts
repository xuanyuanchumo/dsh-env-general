import type { Context } from "@deepseek-ai/cordis";
import { Config, EnvService } from "./service.js";

declare module "@deepseek-ai/cordis" {
  interface Context {
    envCore: EnvService;
  }
}

export { Config, EnvService } from "./service.js";
export type {
  Config as EnvConfig,
  EnvServiceDeps,
  ProjectWatchView,
  ResolveView,
} from "./service.js";
export { EnvError, ErrorCode, isEnvError } from "./errors.js";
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
export { interpolateValues } from "./interpolate.js";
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
  validateKey,
  validateValue,
} from "./plan.js";
export { diagnoseAll, diagnoseScope } from "./diagnose.js";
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
  EntryView,
  EnvEntry,
  EnvKind,
  EnvOp,
  EnvState,
  JournalRecord,
  JournalSegment,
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
  const handler = (payload: unknown, next: () => unknown): unknown => {
    const session = (payload as { agent?: { session?: object } }).agent?.session;
    if (!session || typeof session !== "object") return next();
    let cwd: string | undefined;
    try {
      cwd = directory.get(session);
    } catch (error) {
      host.logger?.warn(`dsh-env: working directory read failed: ${String(error)}`);
      return next();
    }
    if (!cwd || seen.get(session) === cwd) return next();
    seen.set(session, cwd);
    return Promise.resolve()
      .then(() => service.syncProjectDirectory(cwd))
      .catch((error: unknown) => {
        host.logger?.warn(`dsh-env: project auto activation failed for ${cwd}: ${String(error)}`);
      })
      .then(() => next());
  };
  host.on("agent/pre-step", handler);
  return true;
}

/** Mount the engine service. */
export function apply(ctx: Context, config: Config): Promise<void> {
  const service = new EnvService(ctx, config);
  mountProjectAutoActivation(ctx, service, { enabled: config.autoProjectActivation !== false });
  ctx.effect(() => () => {
    void service.dispose();
  });
  return service.ready();
}
