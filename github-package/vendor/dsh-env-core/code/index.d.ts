import type { Context } from "@deepseek-ai/cordis";
import { Config, EnvService } from "./service.js";
declare module "@deepseek-ai/cordis" {
    interface Context {
        envCore: EnvService;
    }
}
export { Config, EnvService, CHANGE_MARKER } from "./service.js";
export { configureSettings, liveConfig, ownSettingsNamespace, updateOwnVolatileSettings, } from "./live-config.js";
export type { SettingsFace, SettingsMutationFace, SettingsWriteResult, VolatileValue, } from "./live-config.js";
export { assertHostContract, FORWARD_HOST_LINES, HOST_FLOOR, hostContractSummary, hostTierOf, probeHostContract, readHostVersion, VERIFIED_HOSTS, } from "./host-contract.js";
export type { HostCapability, HostContractReport, HostTier } from "./host-contract.js";
export { describeLaunchEnvironment } from "./launch-env.js";
export type { DescribeLaunchEnvironmentOptions, LaunchEnvironmentKeyView, LaunchEnvironmentSnapshotLike, LaunchEnvironmentSource, LaunchEnvironmentUnavailableReason, LaunchEnvironmentView, } from "./launch-env.js";
export { currentSession, runWithSession } from "./session.js";
export type { Config as EnvConfig, CoreHealthStatus, CoreHealthView, EnvServiceDeps, ProjectWatchView, ResolveView, } from "./service.js";
export { CoreDiagnostics, FileDiagnosticSink, createTraceId, isTraceId, normalizeTraceId, sanitizeDiagnosticText, } from "./diagnostics.js";
export type { DiagnosticEntry, DiagnosticInput, DiagnosticLevel, DiagnosticsFileSink, DiagnosticsOptions, DiagnosticsSummary, FailureAuditInput, FailureAuditRecord, } from "./diagnostics.js";
export { EnvError, ErrorCode, isEnvError } from "./errors.js";
export type { EnvErrorOptions } from "./errors.js";
export { DIAGNOSTIC_CODES } from "./types.js";
export { SCOPE_ORDER, createState, ensureScope, normalizeScopeId, parseScopeId, resolveScopeId, scopeChain, scopeRank, } from "./scopes.js";
export { resolveLayers, mergeLayers } from "./merge.js";
export { MAX_EXPANDED_CHARS, interpolateValues } from "./interpolate.js";
export { globToRegExp, matchProjectScope, projectMatches } from "./project.js";
export { discoverProjectFile, parseProjectFile } from "./project-file.js";
export { watchProjectDirs } from "./project-watch.js";
export type { ProjectFileInfo } from "./project-file.js";
export type { ProjectWatchHandle, ProjectWatchOptions } from "./project-watch.js";
export type { MergeLayer, MergeResult } from "./merge.js";
export { applyOps, createEntry, createPlan, diffValues, ENV_KINDS, isEnvKind, isStrategy, isValidKey, isValidValue, STRATEGIES, validateKey, validateValue, } from "./plan.js";
export { diagnoseAll, diagnoseScope } from "./diagnose.js";
export { comparableValue, diffScopeWithOs } from "./osdiff.js";
export type { OsDiffResult, OsDiffRow, OsDiffStatus } from "./osdiff.js";
export { formatEnvExport, parseEnvFile, toDotenv, toYaml } from "./envfile.js";
export type { EnvFileFormat, EnvFileRecord } from "./envfile.js";
export { isPathKey, isWindowsPlatform, joinPath, keyId, normalizeSegment, previewPath, reconcilePath, splitPath, } from "./path.js";
export { FileBlobStore, FileStateStore, KvStateStore, MemoryBlobStore, MemoryStateStore, defaultDataDir, normalizeState, openKvStore, } from "./store.js";
export type { BlobStore, StateStore } from "./store.js";
export type { ApplyResult, ChangePlan, Diagnostic, DiagnosticCode, DiffItem, EntryDetail, EntryView, EnvEntry, EnvKind, EnvOp, EnvState, JournalRecord, JournalSegment, LayerValue, PathLedger, ProjectActivation, ProjectActivationPreview, ResolvedValue, ScopeId, ScopeKind, ScopeNode, SetOptions, Severity, Snapshot, Strategy, } from "./types.js";
/** Plugin name used in logs. */
export declare const name = "dsh-env-core";
/** Structural view of the host working-directory service. */
export interface WorkingDirectoryFace {
    get(session: object): string | undefined;
}
/**
 * Follow the host session working directory through `agent/pre-step`. The
 * bridge is optional: hosts without `workingDirectory` keep the explicit
 * `env_project activate` workflow. Listener failures are warned and never
 * block the model step.
 */
export declare function mountProjectAutoActivation(ctx: Context, service: EnvService, options?: {
    enabled?: boolean;
}): boolean;
/**
 * Release a session's project pointer and watcher interest when the host
 * disposes that agent. Without this hook a session that closes without an
 * explicit `env_project deactivate` would keep the shared watcher and its
 * owner entry alive until the whole process exits.
 */
export declare function mountProjectDisposal(ctx: Context, service: EnvService, options?: {
    enabled?: boolean;
}): boolean;
/**
 * Mount the engine service. A live single-writer owner in another DSH window
 * is a normal multi-window state, not a fatal mount error: keep this host
 * alive in idle mode so its own tools/panel report `E_STATE_LOCKED` on use
 * instead of making the whole DSH application fail to start.
 */
export declare function apply(ctx: Context, config: Config): Promise<void>;
