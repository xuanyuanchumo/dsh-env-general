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
  FileStateStore,
  KvStateStore,
  MemoryStateStore,
  defaultDataDir,
  normalizeState,
  openKvStore,
} from "./store.js";
export type { StateStore } from "./store.js";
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

/** Mount the engine service. */
export function apply(ctx: Context, config: Config): Promise<void> {
  const service = new EnvService(ctx, config);
  ctx.effect(() => () => {
    void service.dispose();
  });
  return service.ready();
}
