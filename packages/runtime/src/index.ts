import type { Context } from "@deepseek-ai/cordis";
import { Config, EnvRuntimeService } from "./service.js";

declare module "@deepseek-ai/cordis" {
  interface Context {
    envRuntime: EnvRuntimeService;
  }
}

export { Config, EnvRuntimeService } from "./service.js";
export type { Config as RuntimeConfig } from "./service.js";
export {
  assertSafeEntryName,
  download,
  extractArchive,
  partialPath,
  sha256File,
  sweepPartials,
} from "./download.js";
export { fetchIndex, parseIndex } from "./sources.js";
export type { IndexEntry } from "./sources.js";
export { RuntimeJobs } from "./jobs.js";
export type { RuntimeJobContext, RuntimeJobStatus, RuntimeJobView } from "./jobs.js";
export {
  compareVersions,
  parseVersion,
  parseVersionName,
  selectVersion,
  sortVersions,
} from "./versions.js";
export type { VersionCandidate, VersionMatch } from "./versions.js";
export {
  PATH_SCOPES,
  cleanPathSegment,
  exeDirOf,
  exeNames,
  exeSubdirOf,
  expandPathValue,
  folderVersion,
  matchExecutables,
  probeDirectory,
  probePath,
  renderPathSegment,
  runVersionCommand,
} from "./pathprobe.js";
export type {
  PathConflict,
  PathOrigin,
  PathProbeResult,
  PathScopeId,
  PathSegmentView,
  PathValue,
  ProbeInput,
  RuntimeHit,
  VersionRunner,
} from "./pathprobe.js";
export type {
  AdapterId,
  AdapterKind,
  InstallResult,
  PathResolution,
  PathScanSettings,
  PathScope,
  RuntimeDoc,
  RuntimeEnvVar,
  RuntimeScan,
  RuntimeScanRow,
  RuntimeSpec,
  RuntimeView,
  ScanOrigin,
  SourceFormat,
  SourceKind,
  SourceProbe,
  SourceHealth,
  SourceSpec,
  SourceView,
  UpdateCheck,
  UpdateReport,
  UpdateResult,
  UpdateStatus,
  UseResult,
  VersionInfo,
} from "./types.js";

/** Plugin name used in logs. */
export const name = "dsh-env-runtime";

/** The runtime manager writes through the engine. */
export const inject = ["envCore"];

/** Mount the runtime manager service. */
export function apply(ctx: Context, config: Config): void {
  new EnvRuntimeService(ctx, config);
}
