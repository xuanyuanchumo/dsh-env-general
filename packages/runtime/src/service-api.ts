// R43: runtime service public facade signatures (declaration-merged onto EnvRuntimeService).
// Implementations live in the service-*.ts domain modules; service.ts wires delegation.
import type { ApplyResult } from "dsh-env-core";
import type { ScopeSyncResult, SystemTarget } from "dsh-env-system";
import type {
  ConfigConflictChoices,
  RuntimeConfig,
  VersionFileApplyResult,
  VersionFilePreview,
} from "./config.js";
import type {
  AdapterId,
  InstallResult,
  PathResolution,
  PathScanSettings,
  PathScope,
  RuntimeConfigurePatch,
  RuntimeDoc,
  RuntimeInstallRecord,
  RuntimeLauncher,
  RuntimeLockApplyResult,
  RuntimeLockChecksum,
  RuntimeLockEntry,
  RuntimeLockExportResult,
  RuntimeLockFile,
  RuntimeLockRow,
  RuntimeLockVerifyResult,
  RuntimeScan,
  RuntimeSpec,
  RuntimeView,
  RuntimeVersionsResult,
  SourceProbe,
  SourceSpec,
  SourceView,
  UpdateCheck,
  UpdateReport,
  UpdateResult,
  UseResult,
} from "./types.js";
import type { RuntimeJobView } from "./jobs.js";
import type { MetricAuditRow, RuntimeMetrics } from "./metrics.js";
import type { PathProbeResult, PathValue, VersionRunner } from "./pathprobe.js";

export interface RuntimeServiceFacade {
  normalizeDoc(parsed: RuntimeDoc): RuntimeDoc;
  saveDoc(): Promise<void>;
  persistRuntimeConfig(value: RuntimeConfig): Promise<void>;
  resolveConfigConflict(choices: ConfigConflictChoices): Promise<{ resolved: string[] }>;
  discardConfigChanges(): Promise<void>;
  persistenceWarning(): string | undefined;
  healthSnapshot(): {
    status: "ok" | "degraded";
    persistenceFailure?: string;
    jobs: { total: number; running: number; failed: number; interrupted: number };
  };
  cancelSaveRetry(): void;
  scheduleSaveRetry(epoch: number): void;
  readDiskDoc(): Promise<RuntimeDoc | undefined>;
  mergeJobsWithDisk(memory: readonly RuntimeJobView[]): Promise<RuntimeJobView[]>;
  runCommand(
    command: string,
    args: string[],
    options: { timeoutMs: number; signal?: AbortSignal },
  ): Promise<{ stdout: string; stderr: string }>;
  preferredAdapters(spec: RuntimeSpec): AdapterId[];
  adapter(spec: RuntimeSpec): Promise<AdapterId>;
  root(spec: RuntimeSpec): Promise<string>;
  list(): Promise<RuntimeView[]>;
  allSpecs(): RuntimeSpec[];
  isSelected(id: string): boolean;
  chosen(): Promise<string[]>;
  select(ids: string[]): Promise<RuntimeView[]>;
  spec(id: string): RuntimeSpec;
  configureRuntime(id: string, patch: RuntimeConfigurePatch): Promise<RuntimeView>;
  setInstallRoot(id: string, root: string | null): Promise<RuntimeView>;
  addInstallRoot(id: string, root: string): Promise<RuntimeView>;
  removeInstallRoot(id: string, root: string): Promise<RuntimeView>;
  addRuntime(spec: RuntimeSpec): Promise<RuntimeView>;
  removeRuntime(
    id: string,
    options?: { force?: boolean },
  ): Promise<{ runtimeId: string; removed: boolean }>;
  sourcesFor(spec: RuntimeSpec): SourceSpec[];
  sourceViews(spec: RuntimeSpec): SourceView[];
  metrics(): RuntimeMetrics;
  metricsAudit(): { generatedAt: string; rows: MetricAuditRow[] };
  sources(runtimeId: string): Promise<SourceView[]>;
  nativeLocations(spec: RuntimeSpec, force?: boolean): Promise<Map<string, string>>;
  installedVersions(spec: RuntimeSpec, force?: boolean): Promise<string[]>;
  invalidateRuntime(id: string): void;
  canonicalVersion(spec: RuntimeSpec, version: string): Promise<string>;
  versionPath(spec: RuntimeSpec, version: string): Promise<string>;
  binaryPath(spec: RuntimeSpec, version: string): Promise<string>;
  versionOfSegment(segment: string): string;
  addSource(runtimeId: string, source: SourceSpec): Promise<SourceSpec>;
  removeSource(
    runtimeId: string,
    sourceId: string,
  ): Promise<{ runtimeId: string; sourceId: string; removed: boolean }>;
  testSources(runtimeId: string, sourceId?: string): Promise<SourceProbe[]>;
  active(
    spec: RuntimeSpec,
    preloaded?: { sys?: Record<string, string>; user?: Record<string, string> },
  ): Promise<string | undefined>;
  versions(
    id: string,
    options?: { prerelease?: boolean; force?: boolean },
  ): Promise<RuntimeVersionsResult>;
  previewVersionFiles(cwd: string, scope?: string): Promise<VersionFilePreview>;
  applyVersionFiles(
    cwd: string,
    scope: string,
    options?: { apply?: boolean; runtimes?: string[]; force?: boolean },
  ): Promise<VersionFileApplyResult>;
  checkUpdates(options?: {
    runtimeIds?: string[];
    prerelease?: boolean;
    concurrency?: number;
  }): Promise<UpdateReport>;
  update(
    id: string,
    options: {
      scope: string;
      apply?: boolean;
      allowMajor?: boolean;
      force?: boolean;
      prerelease?: boolean;
      sourceId?: string;
      signal?: AbortSignal;
      onProgress?: (line: string) => void;
    },
  ): Promise<UpdateResult>;
  updateOf(id: string, prerelease: boolean): Promise<UpdateCheck>;
  install(
    id: string,
    version: string,
    sourceId?: string,
    signal?: AbortSignal,
    onProgress?: (line: string) => void,
    expected?: { sourceId?: string; sha256?: string; sha512?: string },
  ): Promise<InstallResult>;
  launchersFor(entry: { bin?: Record<string, string> }, spec: RuntimeSpec): RuntimeLauncher[];
  materializeLaunchers(target: string, launchers: readonly RuntimeLauncher[]): Promise<void>;
  installBackground(id: string, version: string, sourceId?: string): string;
  refreshJobsFromDisk(): void;
  jobList(): RuntimeJobView[];
  jobGet(id: string): RuntimeJobView | undefined;
  jobCancel(id: string, reason?: string): boolean;
  jobRetry(id: string): string;
  remove(id: string, version: string, options?: { allowExternal?: boolean }): Promise<void>;
  use(
    id: string,
    version: string,
    scope: string,
    options?: { force?: boolean; verify?: boolean; dryRun?: boolean; actor?: string },
  ): Promise<UseResult>;
  usePath(
    id: string,
    dir: string,
    scope: string,
    options?: { force?: boolean; home?: string; verify?: boolean; dryRun?: boolean },
  ): Promise<
    ApplyResult & {
      verified: boolean;
      reported?: string;
      warnings: string[];
      planId?: string;
      dryRun?: boolean;
    }
  >;
  runtimeEnv(spec: RuntimeSpec, home: string, version: string): Record<string, string>;
  activate(
    spec: RuntimeSpec,
    scope: string,
    options: {
      home: string;
      segment: string;
      version: string;
      actor: string;
      kind: AdapterId;
      extra: Record<string, string>;
      verifyVersion?: boolean;
      dryRun?: boolean;
    },
  ): Promise<
    ApplyResult & {
      verified: boolean;
      reported?: string;
      warnings: string[];
      planId?: string;
      dryRun?: boolean;
    }
  >;
  withNotes(error: unknown, notes: readonly string[]): unknown;
  undoActivation(
    scope: string,
    before: readonly string[],
    keys: readonly string[],
    osPathBefore?: string,
  ): Promise<string[]>;
  managedSegments(
    managed: Record<string, string>,
    env: Record<string, string | undefined>,
  ): string[];
  companionSegments(
    managed: Record<string, string>,
    env: Record<string, string | undefined>,
  ): Record<string, string[]>;
  exeSubdir(spec: RuntimeSpec, kind: AdapterId): string;
  activationEnv(
    values: Record<string, { value?: string } | undefined>,
    managed: Record<string, string>,
    spec: RuntimeSpec,
    home: string,
    extra: Record<string, string>,
  ): Record<string, string | undefined>;
  composePath(
    current: string,
    next: readonly string[],
    own: readonly string[],
    env: Record<string, string | undefined>,
  ): string;
  orderPath(
    current: string,
    spec: RuntimeSpec,
    managed: Record<string, string>,
    env: Record<string, string | undefined>,
  ): string;
  pathSegmentsFor(
    spec: RuntimeSpec,
    kind: AdapterId,
    home: string,
    segment: string,
    env: Record<string, string | undefined>,
  ): Promise<{ segments: string[]; warnings: string[] }>;
  syncScopeKeys(
    scope: string,
    keys: readonly string[],
    syncOptions?: { allowPathShrink?: boolean },
  ): Promise<ScopeSyncResult | undefined>;
  snapshotRefs(scope: string): Promise<string[]>;
  newestSnapshot(scope: string, before: readonly string[]): Promise<string | undefined>;
  verifyActivation(
    spec: RuntimeSpec,
    scope: string,
    options: {
      home: string;
      segment: string;
      version: string;
      extra?: Record<string, string>;
      verifyVersion?: boolean;
      segments?: readonly string[];
      expectedPath?: string;
    },
  ): Promise<{ reported?: string; warnings: string[] }>;
  tryVersion(
    binary: string,
    args: readonly string[],
    hidden?: boolean,
  ): Promise<string | undefined>;
  pathProbe(options?: {
    sources?: readonly string[];
    roots?: readonly string[];
    verify?: boolean;
    runtimeIds?: readonly string[];
    scope?: string;
    timeoutMs?: number;
    budgetMs?: number;
    maxVerifyRuns?: number;
    runner?: VersionRunner;
  }): Promise<PathProbeResult>;
  pathSettings(): Promise<PathScanSettings>;
  pathSettingsNow(): PathScanSettings;
  normalizeSources(sources: readonly string[]): PathScope[];
  cleanRoots(roots: readonly string[]): string[];
  setPathSettings(patch?: {
    sources?: readonly string[];
    roots?: readonly string[];
    verify?: boolean;
    addRoot?: string;
    removeRoot?: string;
  }): Promise<PathScanSettings>;
  systemTarget(): SystemTarget | undefined;
  readOsScopeValues(scope: "user" | "sys"): Promise<Record<string, string> | undefined>;
  readScopeOsPath(scope: "user" | "sys"): Promise<string | undefined>;
  mergePathBaseline(pluginPath: string, osPath: string | undefined): string;
  versionFromEnvValues(
    spec: RuntimeSpec,
    values: Record<string, string>,
  ): Promise<string | undefined>;
  readOsVersion(spec: RuntimeSpec, scope: "user" | "sys"): Promise<string | undefined>;
  readPathScopes(
    sources: readonly PathScope[],
    scope?: string,
  ): Promise<{ values: PathValue[]; env: Record<string, string | undefined>; warnings: string[] }>;
  scanVersions(
    id: string,
    options?: {
      verify?: boolean;
      sources?: readonly string[];
      includePath?: boolean;
      scope?: string;
    },
  ): Promise<RuntimeScan>;
  resolveOnPath(
    id: string,
    options?: { sources?: readonly string[]; scope?: string; verify?: boolean },
  ): Promise<PathResolution>;
  safeReaddir(dir: string): Promise<string[]>;
  isDirectory(path: string): Promise<boolean>;
  detect(id: string): Promise<{ version: string; path: string; raw: string } | undefined>;
  currentWithOs(
    id: string,
    scope: string,
    preloaded?: Record<string, string>,
  ): Promise<string | undefined>;
  current(id: string, scope: string): Promise<string | undefined>;
  currentMany(ids: readonly string[], scope: string): Promise<Record<string, string | undefined>>;
  lockVersion(id: string, version: string | null): Promise<{ runtimeId: string; locked?: string }>;
  listLocks(): Promise<Record<string, string>>;
  lockPath(cwd: string, file?: string): string;
  readRuntimeLock(
    file: string,
  ): Promise<{ found: boolean; lock?: RuntimeLockFile; warnings: string[] }>;
  recordInstall(
    id: string,
    version: string,
    record: RuntimeInstallRecord,
    onProgress?: (line: string) => void,
  ): Promise<void>;
  lockChecksum(entry: RuntimeLockEntry, record?: RuntimeInstallRecord): RuntimeLockChecksum;
  exportRuntimeLock(options: {
    cwd: string;
    file?: string;
    runtimes?: string[];
    scope?: string;
    write?: boolean;
  }): Promise<RuntimeLockExportResult>;
  lockRow(entry: RuntimeLockEntry, scope: string): Promise<RuntimeLockRow>;
  verifyRuntimeLock(options: {
    cwd: string;
    file?: string;
    scope?: string;
  }): Promise<RuntimeLockVerifyResult>;
  applyRuntimeLock(options: {
    cwd: string;
    file?: string;
    scope?: string;
    apply?: boolean;
    force?: boolean;
    strict?: boolean;
  }): Promise<RuntimeLockApplyResult>;
}

/** Domain module alias -> exported function names delegated through EnvRuntimeService.prototype. */
export const RUNTIME_SERVICE_DELEGATES: Readonly<Record<string, readonly string[]>> = {
  persistence: [
    "normalizeDoc",
    "saveDoc",
    "persistRuntimeConfig",
    "resolveConfigConflict",
    "discardConfigChanges",
    "persistenceWarning",
    "healthSnapshot",
    "cancelSaveRetry",
    "scheduleSaveRetry",
    "readDiskDoc",
    "mergeJobsWithDisk",
    "runCommand",
  ],
  config: [
    "preferredAdapters",
    "adapter",
    "root",
    "list",
    "allSpecs",
    "isSelected",
    "chosen",
    "select",
    "spec",
    "configureRuntime",
    "setInstallRoot",
    "addInstallRoot",
    "removeInstallRoot",
    "addRuntime",
    "removeRuntime",
  ],
  sourceDomain: [
    "sourcesFor",
    "sourceViews",
    "metrics",
    "metricsAudit",
    "sources",
    "nativeLocations",
    "installedVersions",
    "invalidateRuntime",
    "canonicalVersion",
    "versionPath",
    "binaryPath",
    "versionOfSegment",
    "addSource",
    "removeSource",
    "testSources",
  ],
  versions: ["active", "versions", "previewVersionFiles", "applyVersionFiles"],
  updates: ["checkUpdates", "update", "updateOf"],
  install: ["install"],
  jobs: [
    "launchersFor",
    "materializeLaunchers",
    "installBackground",
    "refreshJobsFromDisk",
    "jobList",
    "jobGet",
    "jobCancel",
    "jobRetry",
  ],
  activation: [
    "remove",
    "use",
    "usePath",
    "runtimeEnv",
    "activate",
    "withNotes",
    "undoActivation",
    "managedSegments",
    "companionSegments",
    "exeSubdir",
    "activationEnv",
    "composePath",
    "orderPath",
  ],
  pathActivation: [
    "pathSegmentsFor",
    "syncScopeKeys",
    "snapshotRefs",
    "newestSnapshot",
    "verifyActivation",
    "tryVersion",
  ],
  pathSettings: [
    "pathProbe",
    "pathSettings",
    "pathSettingsNow",
    "normalizeSources",
    "cleanRoots",
    "setPathSettings",
    "systemTarget",
    "readOsScopeValues",
    "readScopeOsPath",
    "mergePathBaseline",
  ],
  pathScan: [
    "versionFromEnvValues",
    "readOsVersion",
    "readPathScopes",
    "scanVersions",
    "resolveOnPath",
  ],
  runtimeDetect: [
    "safeReaddir",
    "isDirectory",
    "detect",
    "currentWithOs",
    "current",
    "currentMany",
  ],
  lock: [
    "lockVersion",
    "listLocks",
    "lockPath",
    "readRuntimeLock",
    "recordInstall",
    "lockChecksum",
    "exportRuntimeLock",
    "lockRow",
    "verifyRuntimeLock",
    "applyRuntimeLock",
  ],
};
