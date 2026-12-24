import type { Context } from "@deepseek-ai/cordis";
import { configureSettings } from "dsh-env-core";
import { Config, EnvRuntimeService } from "./service.js";

declare module "@deepseek-ai/cordis" {
  interface Context {
    envRuntime: EnvRuntimeService;
  }
}

export { Config, EnvRuntimeService } from "./service.js";
export { ADAPTER_COMMAND_ENV_KEYS } from "./adapters.js";
export type {
  ConfigConflictChoices,
  ConfigConflictDetails,
  ConfigConflictField,
} from "./service.js";
export type { Config as RuntimeConfig } from "./service.js";
export type {
  VersionFileAction,
  VersionFileApplyResult,
  VersionFilePreview,
  VersionFilePreviewRow,
} from "./service.js";
export {
  VERSION_FILE_FORMATS,
  VERSION_FILE_PREVIEW_BYTES,
  parseVersionFile,
  scanVersionFiles,
} from "./version-files.js";
export type { VersionFileFormat, VersionFileScan, VersionPin } from "./version-files.js";
export {
  RUNTIME_LOCK_FILE,
  RUNTIME_LOCK_SCHEMA,
  RUNTIME_LOCK_VERSION,
  parseRuntimeLock,
  serializeRuntimeLock,
} from "./lockfile.js";
export {
  assertContainedSymlinks,
  assertSafeEntryName,
  download,
  extractArchive,
  isDiskFullError,
  isFatalTransferError,
  localWriteError,
  partialPath,
  pipeResponseToFile,
  publishPartial,
  sha256File,
  sweepCache,
  sweepPartials,
  symlinkEscapes,
} from "./download.js";
export type { CacheSweepResult } from "./download.js";
export {
  REMOVE_RETRIES,
  REMOVE_RETRY_DELAY_MS,
  removeFile,
  removeTree,
  type Remover,
} from "./fsx.js";
export {
  INDEX_MANIFEST_SCHEMA,
  INDEX_MANIFEST_VERSION,
  indexManifestMessage,
  activeSignatureKeys,
  MANIFEST_MAX_VALIDITY_MS,
  MAX_SIGNATURE_KEYS,
  MAX_SOURCE_SIGNATURE_BYTES,
  parseSignaturePublicKey,
  signatureKeyList,
  signatureUrlFor,
  verifySourceSignature,
  verifySourceSignatureBytes,
} from "./signature.js";
export type {
  IndexManifestFields,
  ParsedSignatureKey,
  SourceSignatureMetadata,
  GpgRunner,
} from "./signature.js";
export {
  METRIC_NAMES,
  metricsAuditRows,
  metricsSnapshot,
  recordMetric,
  resetMetrics,
  type MetricAuditRow,
  type RuntimeMetrics,
} from "./metrics.js";
export {
  fetchIndex,
  isSourceFormat,
  MAX_HTML_INDEX_ANCHORS,
  MAX_SOURCE_INDEX_BYTES,
  MAX_SOURCE_INDEX_ROWS,
  parseIndex,
} from "./sources.js";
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
  RuntimeConfigurePatch,
  RuntimeDoc,
  RuntimeInstallRecord,
  RuntimeLockAction,
  RuntimeLockApplyResult,
  RuntimeLockChecksum,
  RuntimeLockEntry,
  RuntimeLockExportResult,
  RuntimeLockFile,
  RuntimeLockRow,
  RuntimeLockVerifyResult,
  RuntimeEnvVar,
  RuntimeScan,
  RuntimeScanRow,
  RuntimeSpec,
  RuntimeView,
  RuntimeVersionsResult,
  ScanOrigin,
  SourceFormat,
  SourceChecksumPolicy,
  SourceKind,
  SourceProbe,
  SourceHealth,
  SourceSignatureAlgorithm,
  SourceSignatureFormat,
  SourceSignatureKey,
  SourceSignatureSpec,
  SourceIndexSequence,
  SourceSpec,
  SourceView,
  UpdateCheck,
  UpdateReport,
  UpdateResult,
  UpdateStatus,
  UseResult,
  VersionInfo,
} from "./types.js";
export {
  ADAPTER_IDS,
  ADAPTER_KINDS,
  SOURCE_FORMATS,
  SOURCE_SIGNATURE_ALGORITHMS,
  SOURCE_SIGNATURE_FORMATS,
} from "./types.js";

/** Plugin name used in logs. */
export const name = "dsh-env-runtime";

/** The runtime manager writes through the engine. */
export const inject = ["envCore"];

/** Mount the runtime manager service. */
export function apply(ctx: Context, config: Config): void {
  configureSettings(ctx, "dsh-env-runtime: settings page");
  const service = new EnvRuntimeService(ctx, config);
  ctx.effect(
    () => () => {
      service.dispose();
    },
    "dsh-env-runtime: lifecycle",
  );
}
