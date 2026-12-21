import { Service, type Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { type SettingsWriteResult } from "dsh-env-core";
import { type WindowsScope, type WindowsWriteScope } from "./windows.js";
import { type OsDomain, type OsDomainRead } from "./domains.js";
import { type ShellProfileRead as OsShellProfileRead } from "./shell-profiles.js";
import { type OsInventory, type OsInventoryOptions, type OsScanView } from "./inventory.js";
import { type ShellSampleMode } from "./shell-sample.js";
import { type TerminalInventory, type TerminalProfileInfo, type TerminalShellInfo } from "./terminal.js";
import { type ElevationStatus } from "./elevation.js";
import { type StatPath, type SystemSafetyReport } from "./safety.js";
import { type OsSnapshotMeta } from "./snapshot.js";
import { type ScopeLockOptions } from "./scope-lock.js";
import { type LivePathSyncReport } from "./host-env.js";
/** Plugin configuration for system providers. */
export interface Config {
    /**
     * Deprecated compatibility key. Machine writes are now enabled only from
     * the panel for the current session; this value is accepted but ignored.
     */
    allowSystemWrite: boolean;
    /** Reconcile PATH while writing. */
    pathLedger: boolean;
    /**
     * Refuse writes that would change variables Windows and POSIX shells rely
     * on (SystemRoot, ComSpec, HOME…). On by default; the guard cannot repair,
     * so a deliberate change must go through the OS tools directly.
     */
    protectCriticalKeys: boolean;
    /** Strip credentials from child-process environments. */
    sanitizeEnv: boolean;
    /**
     * Opt-in: run a fixed `env -0` under a shell to resolve profile expansions.
     * Off by default; `shellSampleMode` controls whether rc files are read.
     */
    sampleShell: boolean;
    /** `clean` skips user rc files; `login` preserves the old behavior. */
    shellSampleMode: "clean" | "login";
    /**
     * Warm the OS-domain inventory once after activation. The scan is deferred
     * and unref'd, so it never blocks host startup or keeps the process alive.
     */
    inventoryWarmup?: boolean;
    /** Reuse a completed inventory for this long; 0 disables reuse. */
    inventoryCacheMs?: number;
    /**
     * R1: pre-write OS snapshots kept per scope under `<dataDir>/os-snapshots`.
     * Older revisions are pruned after each write; set to 1 to keep only the
     * latest snapshot. Credential-like values are stored as digests.
     */
    snapshotKeep?: number;
    /**
     * R22: extra user-writable roots (for example `D:\\Tools`) checked by the
     * PATH risk report in addition to the home directory and environment roots.
     */
    pathUserDirs?: string[];
}
/** Optional read-only safety report inputs that never mutate configuration. */
export interface SafetyReportOptions {
    /** Extra user-writable roots for this report only (combined with config). */
    extraUserDirs?: readonly string[];
}
/** Schemastery schema of {@link Config}. */
export declare const Config: Schema<Config>;
/** Write request accepted by the provider. */
export interface SystemWrite {
    set: Record<string, string>;
    unset: readonly string[];
    /** Explicit opt-in for a large intentional PATH shrink (restore/replace). */
    allowPathShrink?: boolean;
}
/** Injectable OS adapters, primarily for hermetic tests. */
export interface EnvSystemDeps {
    platform?: NodeJS.Platform;
    readWindows?: (scope: WindowsScope) => Promise<Record<string, string>>;
    writeWindows?: (scope: WindowsWriteScope, changes: SystemWrite) => Promise<void>;
    readPosix?: () => Promise<Record<string, string>>;
    writePosix?: (changes: SystemWrite) => Promise<void>;
    /** Optional shell rc/profile reader; defaults by platform. */
    readShell?: () => Promise<OsShellProfileRead>;
    /** Optional terminal inventory reader; defaults to bounded read-only detection. */
    readTerminal?: () => Promise<{
        shells: TerminalShellInfo[];
        profiles: TerminalProfileInfo[];
    }>;
    /** Optional fixed shell-sampling runner; defaults to the bounded host sampler. */
    runShellSample?: (options: {
        platform: NodeJS.Platform;
        mode: ShellSampleMode;
    }) => Promise<{
        shell: string;
        values: Record<string, string>;
        truncated: boolean;
    }>;
    /** Injectable directory probe for the safety report. */
    statPath?: StatPath;
    /**
     * R1/R3 directory for pre-write snapshots and scope locks. Defaults to the
     * core service's `dataDir`; when neither exists (bare embedders, hermetic
     * tests) the guard still runs, but snapshots and the scope lock are skipped.
     */
    dataDir?: string;
    /** Tuning for the per-scope cross-process write lock (R3). */
    lockOptions?: ScopeLockOptions;
    isElevated?: () => Promise<boolean>;
    /**
     * R36: process environment to keep in step with successful OS PATH writes.
     * The mounted plugin passes `process.env`; library embedders and hermetic
     * tests leave it unset (or `false`) so no host environment is touched.
     */
    hostEnv?: NodeJS.ProcessEnv | false;
    /** Opposite-scope reader used for PATH expansion and removal protection. */
    readOtherScope?: (scope: "user" | "sys") => Promise<Record<string, string>>;
}
/** Report returned by {@link EnvSystemService.writeReport}. */
export interface SystemWriteReport {
    scope: "user" | "sys";
    /** Revision of the persisted pre-write snapshot, when one was written. */
    snapshot?: {
        revision: number;
        createdAt: string;
    };
    /** Guard warnings and non-fatal hardening notes for the caller to surface. */
    warnings: string[];
    /** R36: incremental PATH update applied to the running DSH process. */
    livePath?: LivePathSyncReport;
}
/** Keys touched by a restore plan, without values. */
export interface SystemRestoreChanges {
    set: string[];
    unset: string[];
}
/** Options for {@link EnvSystemService.restoreOsSnapshot}. */
export interface SystemRestoreOptions {
    /** Return the restore preview without writing the OS or a snapshot. */
    dryRun?: boolean;
}
/** Report returned by {@link EnvSystemService.restoreOsSnapshot}. */
export interface SystemRestoreReport {
    scope: "user" | "sys";
    /** True when the scope was actually changed; false for a no-op restore. */
    restored: boolean;
    /** Snapshot revision the restore plan was computed from. */
    restoredFrom: number;
    /** True when this report is a preview and nothing was written. */
    dryRun?: boolean;
    /** Keys the plan sets or unsets, without values. */
    changes?: SystemRestoreChanges;
    /** Revision of the pre-restore snapshot written before applying changes. */
    snapshot?: {
        revision: number;
        createdAt: string;
    };
    /** Warnings from the guard, skipped keys and non-fatal hardening notes. */
    warnings: string[];
    /** Credential-like keys whose redacted values could not be restored. */
    skippedRedacted: string[];
    /** R36: incremental PATH update applied to the running DSH process. */
    livePath?: LivePathSyncReport;
}
/** Read-only terminal management view returned by `envSystem.terminalInfo()`. */
export interface TerminalSamplingView {
    enabled: boolean;
    mode: ShellSampleMode;
    /** True when a shell on this machine supports the fixed sampling command. */
    capable: boolean;
    /** Shell the fixed sampler would pick first, when one exists. */
    shell?: string;
}
export interface TerminalReportView extends TerminalInventory {
    platform: NodeJS.Platform;
    sampling: TerminalSamplingView;
    capabilities: {
        platform: NodeJS.Platform;
        reads: string[];
        writes: string[];
    };
    /** True when this platform's terminal profiles receive the managed block. */
    profileWritable: boolean;
    error?: string;
}
/** Values-free summary of one explicit shell sample. */
export interface TerminalSampleSummary {
    sampled: boolean;
    reason?: "disabled";
    mode: ShellSampleMode;
    shell?: string;
    count?: number;
    truncated?: boolean;
    pathSegments?: number;
}
/** Injectable elevation inputs; never used by a normal read/write. */
export interface ElevationDeps {
    env?: NodeJS.ProcessEnv;
    execPath?: string;
    versions?: NodeJS.ProcessVersions;
    /** Defaults to whether this process is attached to a desktop IPC channel. */
    ipc?: boolean;
    exists?: (path: string) => boolean;
}
/** System provider API exposed as `ctx.envSystem`. */
export declare class EnvSystemService extends Service {
    readonly config: Config;
    private readonly deps;
    private readonly hostEnv?;
    private readonly readOtherScope?;
    private readonly statPath?;
    private readonly explicitDataDir?;
    private readonly lockOptions?;
    private readonly elevationDeps;
    private readonly ownerContext;
    private readonly inventoryCache;
    private readonly terminalReader?;
    private readonly sampleRunner?;
    constructor(ctx: Context, config: Config, deps?: EnvSystemDeps, elevationDeps?: ElevationDeps);
    /**
     * Kick the deferred startup scan and return a disposer. The timer is
     * intentionally short but asynchronous: service registration must finish
     * before the first registry query, and an unref'd timer cannot hold the host
     * process open during shutdown.
     */
    start(): () => void;
    /**
     * Values-free description of the host's elevation state. Desktop hosts get
     * an exact executable path and a manual PowerShell relaunch command; CLI
     * and non-Windows hosts keep the generic manual guidance.
     */
    elevation(): Promise<ElevationStatus>;
    /**
     * Directory that owns pre-write snapshots (R1) and scope locks (R3).
     * Prefers an injected deps value (hermetic tests), then the core service's
     * `dataDir`. Uses the owner context because Cordis rebinds `this.ctx` to
     * the caller when the service is invoked through another plugin.
     */
    private dataDir;
    /**
     * The registry is writable only when a human enabled the session-only panel
     * opt-in on the core service. The provider never turns this on by itself;
     * the legacy `allowSystemWrite` config key is accepted but ignored.
     */
    private machineAllowed;
    /** Whether this process has the OS privilege needed for machine writes. */
    isElevated(): Promise<boolean>;
    /** Platform and supported scopes. */
    capabilities(): {
        platform: NodeJS.Platform;
        reads: string[];
        writes: string[];
    };
    /** Read one OS scope. */
    read(scope: "user" | "sys"): Promise<Record<string, string>>;
    /**
     * Read the surrounding environment domains without writing anything. Each
     * row reports availability separately so one unreadable domain (an unelevated
     * machine store, a missing profile) never hides the others. Public callers go
     * through the inventory cache so a startup warm-up and a panel open share one
     * scan; `readDomains` is the uncached primitive used by that cache.
     */
    domains(ids?: readonly OsDomain[]): Promise<OsDomainRead[]>;
    /** Cached inventory with a values-free status projection. */
    inventory(ids?: readonly OsDomain[], options?: OsInventoryOptions): Promise<OsInventory>;
    /** Last scan status, starting a background scan when none is in flight. */
    scanStatus(ids?: readonly OsDomain[]): Promise<OsScanView>;
    /** Drop cached OS values after a write or a cross-process change. */
    invalidate(): void;
    /**
     * Read-only terminal management view: detected shells, startup-file metadata
     * and the current opt-in sampling configuration. Never returns profile
     * variable values and never spawns a process.
     */
    terminalInfo(): Promise<TerminalReportView>;
    /**
     * Run one explicit shell sample when the opt-in is enabled. Returns counts
     * and PATH segment metadata only; raw sampled values stay in memory for the
     * shell domain and never travel through this summary.
     */
    sampleTerminal(): Promise<TerminalSampleSummary>;
    /** Persist this plugin's own sampling fields through the host settings page. */
    configureSampling(patch: {
        enabled?: boolean;
        mode?: ShellSampleMode;
    }): Promise<SettingsWriteResult>;
    private readDomains;
    /** Apply changes to one OS scope and verify them. */
    write(scope: "user" | "sys", changes: SystemWrite): Promise<void>;
    /**
     * Apply changes to one OS scope with the full defence-in-depth chain and
     * return non-fatal details (snapshot revision, guard warnings).
     *
     * Order: scope policy → first guard pass (fail fast before waiting) →
     * scope lock (R3) → re-read inside the lock → second guard pass against the
     * locked read → persisted pre-write snapshot (R1) → provider write with
     * read-back → in-memory restore on failure.
     */
    writeReport(scope: "user" | "sys", changes: SystemWrite): Promise<SystemWriteReport>;
    /**
     * Restore one retained snapshot over the current scope (R9/R15).
     *
     * The restore is a normal guarded write: the plan is computed from the
     * decrypted snapshot and the locked current read, then passed through
     * `guardSystemWrite`, preceded by a `restore:<rev>` snapshot, and rolled back
     * on failure. Redacted credential values cannot be reconstructed and are
     * skipped; protected variables that drifted are skipped with a warning.
     * Snapshots recorded on another platform are refused. With `dryRun: true`
     * the same validation and guard run, but no OS value or snapshot is written.
     */
    restoreOsSnapshot(scope: "user" | "sys", revision?: number, options?: SystemRestoreOptions): Promise<SystemRestoreReport>;
    /**
     * R36: add any OS PATH segments missing from the running DSH process without
     * writing the OS. Called by `syncSystemScope` when a requested PATH change
     * already matches the registry/profile (so no OS write occurs) but the host
     * process still carries a stale launch-time PATH.
     */
    reconcileHostPath(scope: "user" | "sys"): Promise<LivePathSyncReport | undefined>;
    private otherScopeValues;
    private syncLivePathAfterWrite;
    /** Values-free metadata of retained OS snapshots (optionally one scope). */
    osSnapshots(scope?: "user" | "sys"): Promise<OsSnapshotMeta[]>;
    /** Provider write with read-back verification and in-memory rollback. */
    private commitWithRollback;
    private writeRaw;
    /** Sanitized copy of the current process environment. */
    childEnv(): NodeJS.ProcessEnv;
    /**
     * Read-only safety posture: which keys the guard protects, the limits it
     * enforces, and a values-free risk inspection of every writable PATH.
     *
     * The report never returns a full PATH value; findings name the segment that
     * triggered them, which is enough to act on in the panel.
     */
    safetyReport(options?: SafetyReportOptions): Promise<SystemSafetyReport>;
}
