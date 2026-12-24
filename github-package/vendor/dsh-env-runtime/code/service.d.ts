import { Service, type Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { type ApplyResult } from "dsh-env-core";
import { type RuntimeJobView } from "./jobs.js";
import { type PathProbeResult, type VersionRunner } from "./pathprobe.js";
import { type AdapterId, type InstallResult, type PathResolution, type PathScanSettings, type RuntimeConfigurePatch, type RuntimeLockApplyResult, type RuntimeLockExportResult, type RuntimeLockVerifyResult, type RuntimeScan, type RuntimeSpec, type RuntimeView, type RuntimeVersionsResult, type SourceProbe, type SourceSpec, type SourceView, type UpdateReport, type UpdateResult, type UseResult } from "./types.js";
import { type VersionPin } from "./version-files.js";
import { type MetricAuditRow, type RuntimeMetrics } from "./metrics.js";
/** Plugin configuration. */
export interface Config {
    runtimes: RuntimeSpec[];
    defaultMirror: "official" | "custom";
    offline: boolean;
    dataDir?: string;
    downloadTimeoutMs: number;
    /** Delete a `.part` older than this before resuming; 0 disables the age check. */
    partialMaxAgeMs: number;
    /** Delete a `.part` larger than this before resuming; 0 disables the size check. */
    partialMaxBytes: number;
    /** Hard cap on one archive download; 0 disables. */
    downloadMaxBytes: number;
    /** Extra attempts after a retryable network failure. */
    downloadRetries: number;
    /** Total bytes kept in one runtime's download cache; 0 disables eviction. */
    cacheMaxBytes: number;
    indexTimeoutMs: number;
    /** Timeout for one version probe, in milliseconds. */
    probeTimeoutMs: number;
    /** Wall-clock budget of one PATH probe, in milliseconds. */
    probeBudgetMs: number;
    /** What to do when an index row has no SHA-256. */
    checksumPolicy: "off" | "warn" | "require";
    /** TTL of the installed-version cache, in milliseconds. */
    runtimeCacheMs: number;
    /** Total wait for the runtime.json cross-process lock, in milliseconds. */
    lockTimeoutMs: number;
    /** Age after which an abandoned runtime.json lock may be removed. */
    lockStaleMs: number;
    /** Poll interval while another process holds the runtime.json lock. */
    lockRetryMs: number;
    /** TTL of remote index cache, in milliseconds. */
    indexCacheMs: number;
}
/** Schemastery schema of {@link Config}. */
export declare const Config: Schema<Config>;
/** What importing one pin would do to a scope. */
export type VersionFileAction = "current" | "use" | "install" | "range-unmatched" | "missing-runtime" | "shadowed";
/** One version pin enriched with local install state. */
export interface VersionFilePreviewRow extends VersionPin {
    installed: boolean;
    resolved?: string;
    current?: string;
    action: VersionFileAction;
    note?: string;
}
/** Read-only result of scanning a project's ecosystem version files. */
export interface VersionFilePreview {
    root: string;
    scope: string;
    files: Array<{
        file: string;
        format: string;
    }>;
    pins: VersionFilePreviewRow[];
    warnings: string[];
}
/** Result of applying the applicable pins. */
export interface VersionFileApplyResult extends VersionFilePreview {
    applied: Array<{
        runtimeId: string;
        version: string;
        scope: string;
    }>;
    skipped: Array<{
        runtimeId: string;
        requested: string;
        reason: string;
    }>;
}
/** One overlapping field that needs a human decision after a concurrent save. */
export interface ConfigConflictField {
    /** Dot/bracket path, e.g. `sources.node[mirror].url`. */
    path: string;
    /** JSON preview of the loaded baseline, the in-memory value and disk value. */
    base: string;
    mine: string;
    disk: string;
}
/** Error details returned with `E_STATE_INCONSISTENT` for a config conflict. */
export interface ConfigConflictDetails {
    conflicts: ConfigConflictField[];
}
/** Per-field resolution supplied by the panel. */
export type ConfigConflictChoices = Record<string, "mine" | "disk">;
/** Runtime version manager exposed as `ctx.envRuntime`. */
export declare class EnvRuntimeService extends Service {
    readonly config: Config;
    private readonly specs;
    private doc;
    /** Canonical configuration seen at load or last successful save. */
    private configBaseline?;
    private readonly docPath;
    private readonly loaded;
    private readonly locks;
    private readonly adapterCache;
    private readonly rootCache;
    private readonly installedCache;
    private readonly locationCache;
    private readonly versionPathCache;
    private readonly indexCache;
    /**
     * Concurrent no-signal reads of one source share a single fetch. Signals are
     * caller-owned, so a caller that can abort never joins another caller's
     * request.
     */
    private readonly indexInflight;
    private readonly sourceHealth;
    private readonly jobs;
    private persistenceFailure?;
    private saveRetryTimer?;
    private saveRetryAttempts;
    /** Incremented by explicit conflict actions to invalidate queued/in-flight retries. */
    private saveRetryEpoch;
    private jobsRefreshAt;
    private jobsRefresh?;
    /** True after the plugin fiber unloaded; blocks timers and late document writes. */
    private disposed;
    /**
     * Effective data directory. Public so the panel can watch `runtime.json`
     * even when `config.dataDir` is left to the service default.
     */
    get dataDir(): string;
    constructor(ctx: Context, config: Config);
    /**
     * Release plugin-owned work when the cordis fiber unloads or hot-reloads:
     * cancel the persistence retry timer, interrupt running background jobs and
     * refuse further document writes so a stale service instance cannot overwrite
     * the next instance's runtime.json. Synchronous and idempotent.
     */
    dispose(): void;
    /**
     * Normalize a parsed document the same way for load, disk merge and save.
     * Persisted `envKeyOverrides` that now equal the built-in default are
     * leftovers from an earlier default suggestion (for example an override to
     * `NODE_HOME` from v0.9.64–v0.9.79); dropping them prevents a stale
     * "variable overridden" badge after the R27 default rename.
     */
    private normalizeDoc;
    private loadDoc;
    private saveDoc;
    /**
     * Persist one already-merged configuration plus the freshest job projection.
     * The caller holds both the in-process `doc-save` lock and the file lock.
     */
    private persistRuntimeConfig;
    /**
     * Resolve a concurrent `runtime.json` edit field by field. The in-memory
     * document still holds the rejected write, so choosing `mine` keeps it while
     * `disk` adopts the other window's value. Missing choices are reported again
     * instead of silently choosing one side.
     */
    resolveConfigConflict(choices: ConfigConflictChoices): Promise<{
        resolved: string[];
    }>;
    /**
     * Drop the rejected in-memory configuration and adopt the disk document.
     * Used by the panel's "reload configuration" action; job history stays live.
     */
    discardConfigChanges(): Promise<void>;
    /** Last persistence failure, surfaced through `runtime_job list`. */
    persistenceWarning(): string | undefined;
    /** Values-free runtime health snapshot consumed by the panel `/health` route. */
    healthSnapshot(): {
        status: "ok" | "degraded";
        persistenceFailure?: string;
        jobs: {
            total: number;
            running: number;
            failed: number;
            interrupted: number;
        };
    };
    /** Cancel any pending or in-flight save retry chain before conflict actions. */
    private cancelSaveRetry;
    /** Retry a transient save failure with bounded exponential backoff. */
    private scheduleSaveRetry;
    /** Read the on-disk document under the save lock; malformed files are absent. */
    private readDiskDoc;
    /**
     * Union this process's job projection with whatever is on disk. A settled
     * record wins over a stale `running` one; otherwise the later `finishedAt`
     * wins. Configuration fields are not merged.
     */
    private mergeJobsWithDisk;
    private runCommand;
    /** Candidate adapters for an `auto` runtime, in detection order. */
    private preferredAdapters;
    /** Concrete adapter for one runtime, resolving `auto` by probing the host. */
    adapter(spec: RuntimeSpec): Promise<AdapterId>;
    /** Root that holds installed versions for the resolved adapter. */
    root(spec: RuntimeSpec): Promise<string>;
    /** Configured runtime families. */
    list(): Promise<RuntimeView[]>;
    private allSpecs;
    private isSelected;
    /** Runtime ids currently chosen by the user; undefined selection means all. */
    chosen(): Promise<string[]>;
    /**
     * Replace the user-selected runtime set. Selection only changes what the panel
     * treats as managed; it never installs a missing version.
     */
    select(ids: string[]): Promise<RuntimeView[]>;
    /** Resolve one runtime spec. */
    spec(id: string): RuntimeSpec;
    /**
     * Persist configuration patches for a built-in family: install root,
     * additional scan roots, home environment variable and adapter mode.
     * Validation happens before the document is touched, so a rejected patch
     * never leaves a half-written runtime.json.
     */
    configureRuntime(id: string, patch: RuntimeConfigurePatch): Promise<RuntimeView>;
    /** Persist an install-root override for a built-in family. */
    setInstallRoot(id: string, root: string | null): Promise<RuntimeView>;
    /**
     * Add a read-only scan root to one built-in family. This works regardless of
     * the active adapter: versions in the extra root remain visible beside nvm,
     * rustup or other manager-owned installations.
     */
    addInstallRoot(id: string, root: string): Promise<RuntimeView>;
    /** Remove one user-added scan root; configured roots are never removed. */
    removeInstallRoot(id: string, root: string): Promise<RuntimeView>;
    /** Add or replace a user-defined runtime family without editing plugin code. */
    addRuntime(spec: RuntimeSpec): Promise<RuntimeView>;
    /**
     * Forget one user-defined family. Built-ins belong to Config, and a family
     * with installed versions needs `force` so the caller acknowledges the
     * leftover directories.
     */
    removeRuntime(id: string, options?: {
        force?: boolean;
    }): Promise<{
        runtimeId: string;
        removed: boolean;
    }>;
    private sourcesFor;
    private sourceKey;
    /** Drop manifest sequence records that can no longer match any source. */
    private forgetIndexSequences;
    /** Fetch one index through the TTL cache. Errors are not cached. */
    private indexFor;
    /** A signed index cache entry is only fresh until its manifest expires. */
    private indexCacheFresh;
    /** Aggregate trust/index counters; never carries URLs or key material. */
    metrics(): RuntimeMetrics;
    /** Canonical audit export of the counters with a generation timestamp. */
    metricsAudit(): {
        generatedAt: string;
        rows: MetricAuditRow[];
    };
    /** Run one index request and update the cache and source health. */
    private loadIndex;
    /**
     * Accept a signed manifest only when its sequence advances, or repeats the
     * exact digest already accepted. The record is persisted before the index is
     * cached, so a restart cannot forget the last seen sequence.
     */
    private acceptIndexSequence;
    /** Drop cached indexes of one family. */
    private invalidateIndexes;
    private sourceViews;
    /** Exponential moving average of successful index fetches. */
    private nextConfidence;
    /**
     * Health-aware source ordering. A failed index drops below an untested one,
     * a stale cache sits between them, and `defaultMirror` breaks ties between
     * official and custom sources. Priority remains an explicit multiplier so
     * operators can still force a preference. A latency probe adds a bounded
     * bonus (full 5 points at or below 100 ms, fading linearly to 0 at 2 s) only
     * after `source_test` measured it, so unprobed ordering is unchanged and
     * priority (10 points per level) still dominates.
     */
    private sourceScore;
    /** Exponential moving average of probe latencies, rounded to whole ms. */
    private nextLatency;
    /** Configured plus user-added sources of one runtime. */
    /** Effective sources, with built-in rows marked read-only for callers. */
    sources(runtimeId: string): Promise<SourceView[]>;
    /**
     * Read-only locations of native versions in the primary root and configured
     * extra install roots. A directory only counts when its executable exists, so
     * an empty or partial download never shows up as installed.
     */
    private nativeLocations;
    /** Installed versions found through the resolved adapter. */
    installedVersions(spec: RuntimeSpec, force?: boolean): Promise<string[]>;
    /** Drop cached installed versions and paths for one family. */
    private invalidateRuntime;
    /** Canonical installed id for a requested version. */
    private canonicalVersion;
    /** Version directory of one installed runtime. */
    versionPath(spec: RuntimeSpec, version: string): Promise<string>;
    /** Executable path of one installed version. */
    binaryPath(spec: RuntimeSpec, version: string): Promise<string>;
    /** Version encoded in a managed segment, or its parent for `bin` folders. */
    private versionOfSegment;
    /** Active version: live OS environment first, then recorded scope ledgers. */
    active(spec: RuntimeSpec, preloaded?: {
        sys?: Record<string, string>;
        user?: Record<string, string>;
    }): Promise<string | undefined>;
    /** Merge installed versions with remote index rows. */
    versions(id: string, options?: {
        prerelease?: boolean;
        force?: boolean;
    }): Promise<RuntimeVersionsResult>;
    /**
     * Scan a project's ecosystem version files and resolve each pin against the
     * versions already installed for this plugin. This is read-only: it does not
     * install, activate or edit the source files.
     */
    previewVersionFiles(cwd: string, scope?: string): Promise<VersionFilePreview>;
    /**
     * Apply the installed pins from {@link previewVersionFiles}. `apply:false`
     * returns the preview unchanged. Missing versions are reported, never
     * installed implicitly; source files are never edited.
     */
    applyVersionFiles(cwd: string, scope: string, options?: {
        apply?: boolean;
        runtimes?: string[];
        force?: boolean;
    }): Promise<VersionFileApplyResult>;
    /**
     * Check several runtime families for newer remote versions. Checks run with a
     * small concurrency limit so a panel action does not fan out every index at
     * once, and one failing family never hides the other results.
     */
    checkUpdates(options?: {
        runtimeIds?: string[];
        prerelease?: boolean;
        concurrency?: number;
    }): Promise<UpdateReport>;
    /**
     * Preview or apply a same-major update. `apply` installs the target when
     * needed, then switches the requested scope; the current version stays
     * installed so the user can switch back at any time. A newer major is
     * reported as `major-available` unless `allowMajor` is set.
     */
    update(id: string, options: {
        scope: string;
        apply?: boolean;
        allowMajor?: boolean;
        force?: boolean;
        prerelease?: boolean;
        sourceId?: string;
        signal?: AbortSignal;
        onProgress?: (line: string) => void;
    }): Promise<UpdateResult>;
    private updateOf;
    private lock;
    /**
     * Write package-manager launchers after extraction. npm and pnpm tarballs
     * contain Node entry points, not native executables, so the version root
     * needs a small `npm.cmd` / `npm` shim before PATH and binary probes work.
     */
    /** Prefer the package's own `bin` map when it points at JavaScript entry points. */
    private launchersFor;
    /** Create command shims that call the package's JavaScript entry points. */
    private materializeLaunchers;
    /** Install one version through its adapter. */
    install(id: string, version: string, sourceId?: string, signal?: AbortSignal, onProgress?: (line: string) => void, expected?: {
        sourceId?: string;
        sha256?: string;
        sha512?: string;
    }): Promise<InstallResult>;
    /** Start an install in the background and return a pollable job id. */
    installBackground(id: string, version: string, sourceId?: string): string;
    /**
     * Lazily pull foreign job history from disk. Reads are throttled and never
     * awaited by the caller: a poll renders the current projection and the next
     * poll sees the refreshed one. Refreshing never writes, so two hosts cannot
     * ping-pong saves just by looking at the job list.
     */
    private refreshJobsFromDisk;
    /** Background jobs, newest first. */
    jobList(): RuntimeJobView[];
    /** One background job projection. */
    jobGet(id: string): RuntimeJobView | undefined;
    /** Cancel one background job. */
    jobCancel(id: string, reason?: string): boolean;
    /**
     * Start a fresh install job from the recorded request of a failed or
     * interrupted job. Completed, running and request-less jobs are rejected:
     * retrying them would either duplicate work or guess parameters.
     */
    jobRetry(id: string): string;
    /** Remove one installed version. */
    remove(id: string, version: string, options?: {
        allowExternal?: boolean;
    }): Promise<void>;
    /** Point a scope at one installed version. */
    use(id: string, version: string, scope: string, options?: {
        force?: boolean;
        verify?: boolean;
        dryRun?: boolean;
        actor?: string;
    }): Promise<UseResult>;
    /**
     * Point a scope at a directory discovered outside the install root, for
     * example a JDK that `PATH` already exposes. The directory itself becomes the
     * managed PATH segment; the home variable points at its parent when the user
     * picked a `bin` folder.
     */
    usePath(id: string, dir: string, scope: string, options?: {
        force?: boolean;
        home?: string;
        verify?: boolean;
        dryRun?: boolean;
    }): Promise<ApplyResult & {
        verified: boolean;
        reported?: string;
        warnings: string[];
        planId?: string;
        dryRun?: boolean;
    }>;
    /** Render auxiliary variables declared by the runtime spec. */
    private runtimeEnv;
    /**
     * Transactional activation shared by `use` and `usePath`: reconcile PATH,
     * write the home variable, push user/sys scopes to the OS, then read back the
     * resolved state and run the binary. A mismatch rolls the revision back.
     */
    private activate;
    /** Append rollback notes to an error without losing its code. */
    private withNotes;
    /** Best-effort rollback and OS resync; every failure becomes a visible note. */
    private undoActivation;
    /**
     * Managed PATH segments of every runtime: the literal home, the executable
     * directory and every rendered reference (primary plus secondary segments
     * such as CARGO_HOME/bin). Callers expand these against the activation env.
     */
    private managedSegments;
    /** Expanded secondary segments (Rust cargo bin, Python Scripts) per family. */
    private companionSegments;
    /** Executable subdirectory of one runtime on this platform. */
    private exeSubdir;
    /**
     * Environment used to expand PATH references: process env first, then every
     * managed home as a fallback, then the authoritative scope view, then adapter
     * extras and the activation home. The scope wins over stale ledger homes so
     * `%VAR%\bin` expands to the value the user actually has.
     */
    private activationEnv;
    /** Drop managed/duplicate entries, then prepend every new segment in order. */
    private composePath;
    /**
     * Keep package-manager shims ahead of the Node segment and keep ordinary
     * runtimes behind higher-priority managed segments. Unmanaged PATH entries
     * always stay after the managed block.
     */
    private orderPath;
    /**
     * PATH segments to write for one activation. The primary segment keeps the
     * variable reference (`%JAVA_HOME%\bin`) and must expand to the executable
     * directory; secondary segments (Rust `CARGO_HOME/bin`, Python `Scripts`)
     * are kept only when their variables resolve and the directory exists.
     */
    private pathSegmentsFor;
    /** Push changed keys of a user or sys scope into the operating system. */
    private syncScopeKeys;
    private snapshotRefs;
    /** Snapshot created by the last apply, or the newest one when nothing is new. */
    private newestSnapshot;
    /**
     * Verify an activation from the plugin's own resolved state: the target
     * directory must be the first PATH segment that provides the executable, the
     * home variable must read back, and the binary must report the expected
     * version. Failures are raised so the caller can roll back.
     */
    private verifyActivation;
    private tryVersion;
    /** Read the selected PATH scopes plus manual roots and probe every segment. */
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
    /** Manual PATH selection persisted in `runtime.json`. */
    pathSettings(): Promise<PathScanSettings>;
    private pathSettingsNow;
    private normalizeSources;
    /** Trim, absolutize and dedupe manual roots; the list stays bounded. */
    private cleanRoots;
    /**
     * Update the manual probe selection. `addRoot` and `removeRoot` mutate the
     * directory list, everything else replaces the given field.
     */
    setPathSettings(patch?: {
        sources?: readonly string[];
        roots?: readonly string[];
        verify?: boolean;
        addRoot?: string;
        removeRoot?: string;
    }): Promise<PathScanSettings>;
    private systemTarget;
    /** Read one writable OS domain without caching; undefined when unavailable. */
    private readOsScopeValues;
    /** Live OS PATH of one scope, when the host exposes the system provider. */
    private readScopeOsPath;
    /**
     * Union a plugin PATH with the live OS PATH. Plugin order stays first so
     * runtime ordering still works, while OS-only entries are appended once.
     */
    private mergePathBaseline;
    /**
     * Infer a runtime version from real OS environment values: the family env
     * key first, then PATH entries under a configured runtime root or named after
     * the family. This is what makes the panel report the version the system
     * environment actually exposes instead of a stale plugin ledger.
     */
    private versionFromEnvValues;
    private readOsVersion;
    /** Read the chosen PATH scopes without writing anything. */
    private readPathScopes;
    /**
     * Merge root installs, manual roots and PATH hits into one version table.
     * Rows carry their origin, the reported version and whether they win on PATH.
     */
    scanVersions(id: string, options?: {
        verify?: boolean;
        sources?: readonly string[];
        includePath?: boolean;
        scope?: string;
    }): Promise<RuntimeScan>;
    /** Directory that wins for one runtime on the effective PATH. */
    resolveOnPath(id: string, options?: {
        sources?: readonly string[];
        scope?: string;
        verify?: boolean;
    }): Promise<PathResolution>;
    private safeReaddir;
    private isDirectory;
    /** Detect the version that a binary reports. */
    detect(id: string): Promise<{
        version: string;
        path: string;
        raw: string;
    } | undefined>;
    /** Current version of a scope: live OS env for user/sys, then ledger/env key. */
    private currentWithOs;
    /** Current version of a scope: live OS env for user/sys, then ledger/env key. */
    current(id: string, scope: string): Promise<string | undefined>;
    /** Resolve several runtime ids in one scope while reading the OS env once. */
    currentMany(ids: readonly string[], scope: string): Promise<Record<string, string | undefined>>;
    /** Pin one runtime to an installed version; pass null to unlock. */
    lockVersion(id: string, version: string | null): Promise<{
        runtimeId: string;
        locked?: string;
    }>;
    /** Current locks of every runtime. */
    listLocks(): Promise<Record<string, string>>;
    /** Resolve the portable lock path for a project directory. */
    private lockPath;
    /** Read and parse a lock file; a missing file is a normal preview state. */
    private readRuntimeLock;
    /** Persist install provenance; failure is a warning, never an install failure. */
    private recordInstall;
    /** Compare a lock entry with the recorded local install. */
    private lockChecksum;
    /**
     * Export a portable lock for the versions currently selected in one scope.
     * Checksums come from the install provenance, so the result stays usable
     * offline; missing provenance is reported instead of silently fabricated.
     */
    exportRuntimeLock(options: {
        cwd: string;
        file?: string;
        runtimes?: string[];
        scope?: string;
        write?: boolean;
    }): Promise<RuntimeLockExportResult>;
    /** Resolve one lock entry against installed versions and the install ledger. */
    private lockRow;
    /** Verify a lock file without changing any runtime or scope. */
    verifyRuntimeLock(options: {
        cwd: string;
        file?: string;
        scope?: string;
    }): Promise<RuntimeLockVerifyResult>;
    /**
     * Apply a lock file. `apply:false` is a preview. Exact installs use the
     * recorded source and checksum; `strict` refuses any row that cannot be
     * verified before the first write.
     */
    applyRuntimeLock(options: {
        cwd: string;
        file?: string;
        scope?: string;
        apply?: boolean;
        force?: boolean;
        strict?: boolean;
    }): Promise<RuntimeLockApplyResult>;
    /** Add a custom source and persist it. */
    addSource(runtimeId: string, source: SourceSpec): Promise<SourceSpec>;
    /** Remove one user-added source; built-in sources must be changed in Config. */
    removeSource(runtimeId: string, sourceId: string): Promise<{
        runtimeId: string;
        sourceId: string;
        removed: boolean;
    }>;
    /**
     * Probe every source of one runtime and record each successful index
     * round-trip latency (EMA) for the latency-aware source score.
     */
    testSources(runtimeId: string, sourceId?: string): Promise<SourceProbe[]>;
    private core;
    private exists;
    private emit;
}
