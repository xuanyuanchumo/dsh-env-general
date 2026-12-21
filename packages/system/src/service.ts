import { Service, type Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import {
  EnvError,
  ErrorCode,
  isPathKey,
  liveConfig,
  updateOwnVolatileSettings,
  type SettingsWriteResult,
} from "dsh-env-core";
import { readPosixProfiles, writePosixProfiles } from "./posix.js";
import { sanitizeEnv } from "./sanitize.js";
import {
  readWindows,
  writeWindows,
  isElevatedWindows,
  type WindowsScope,
  type WindowsWriteScope,
} from "./windows.js";
import { readOsDomains, type OsDomain, type OsDomainRead } from "./domains.js";
import {
  readShellProfiles,
  readWindowsShellProfiles,
  type ShellProfileRead as OsShellProfileRead,
} from "./shell-profiles.js";
import {
  OsInventoryCache,
  type OsInventory,
  type OsInventoryOptions,
  type OsScanView,
} from "./inventory.js";
import { sampleShellEnvironment, type ShellSampleMode } from "./shell-sample.js";
import {
  countPathSegments,
  terminalInventory,
  type TerminalInventory,
  type TerminalProfileInfo,
  type TerminalShellInfo,
} from "./terminal.js";
import { describeElevation, type ElevationStatus } from "./elevation.js";
import {
  DEFAULT_SAFETY_LIMITS,
  guardSystemWrite,
  inspectPathValue,
  protectedKeys,
  type HardeningLayers,
  type PathRisk,
  type ScopePathReport,
  type SnapshotSummary,
  type StatPath,
  type SystemSafetyReport,
} from "./safety.js";
import {
  DEFAULT_SNAPSHOT_KEEP,
  listOsSnapshots,
  planOsRestore,
  readLatestOsSnapshot,
  readOsSnapshot,
  writeOsSnapshot,
  type OsSnapshotMeta,
} from "./snapshot.js";
import { withScopeLock, type ScopeLockOptions } from "./scope-lock.js";
import { syncHostPath, type LivePathSyncReport } from "./host-env.js";

/** Keep only bounded, non-empty string roots from config and per-call input. */
function normalizeExtraUserDirs(configured: unknown, requested: unknown): string[] {
  const roots: string[] = [];
  for (const source of [configured, requested]) {
    if (!Array.isArray(source)) continue;
    for (const value of source) {
      if (typeof value !== "string") continue;
      const trimmed = value.trim();
      if (!trimmed || trimmed.length > 4_096) continue;
      if (!roots.includes(trimmed)) roots.push(trimmed);
      if (roots.length >= 32) return roots;
    }
  }
  return roots;
}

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
export const Config: Schema<Config> = Schema.object({
  allowSystemWrite: Schema.boolean().default(false),
  pathLedger: Schema.boolean().default(true).volatile().description("Reconcile PATH while writing"),
  protectCriticalKeys: Schema.boolean()
    .default(true)
    .description("Refuse writes that would change system-critical variables"),
  sanitizeEnv: Schema.boolean()
    .default(true)
    .volatile()
    .description("Strip credentials from child-process environments"),
  sampleShell: Schema.boolean()
    .default(false)
    .volatile()
    .description("Resolve profile expansions through a fixed shell sample"),
  shellSampleMode: Schema.union(["clean", "login"])
    .default("clean")
    .volatile()
    .description("clean skips user rc files; login runs the shell's login startup files"),
  inventoryWarmup: Schema.boolean().default(true),
  inventoryCacheMs: Schema.natural()
    .default(30_000)
    .volatile()
    .description("Reuse a completed inventory for this many milliseconds"),
  snapshotKeep: Schema.natural()
    .default(DEFAULT_SNAPSHOT_KEEP)
    .description("Pre-write OS snapshots kept per scope (1-50)"),
  pathUserDirs: Schema.array(Schema.string())
    .default([])
    .description("Extra user-writable roots checked by the PATH risk report"),
}) as unknown as Schema<Config>;

/** Write request accepted by the provider. */
export interface SystemWrite {
  set: Record<string, string>;
  unset: readonly string[];
  /** Explicit opt-in for a large intentional PATH shrink (restore/replace). */
  allowPathShrink?: boolean;
}

/**
 * Invert a failed write against the pre-write snapshot. Keys that existed
 * before are restored; keys introduced by the failed write are removed.
 */
function restoreChanges(
  changes: SystemWrite,
  before: Record<string, string>,
  caseInsensitive = false,
): SystemWrite {
  const set: Record<string, string> = {};
  const unset: string[] = [];
  const find = (key: string): string | undefined => {
    if (key in before) return key;
    if (!caseInsensitive) return undefined;
    return Object.keys(before).find((name) => name.toLowerCase() === key.toLowerCase());
  };
  for (const key of Object.keys(changes.set)) {
    const old = find(key);
    if (old !== undefined) set[old] = before[old]!;
    else unset.push(key);
  }
  for (const key of changes.unset) {
    const old = find(key);
    if (old !== undefined && !(old in set)) set[old] = before[old]!;
  }
  return { set, unset };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
  }) => Promise<{ shell: string; values: Record<string, string>; truncated: boolean }>;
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
  snapshot?: { revision: number; createdAt: string };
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
  snapshot?: { revision: number; createdAt: string };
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
  capabilities: { platform: NodeJS.Platform; reads: string[]; writes: string[] };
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
export class EnvSystemService extends Service {
  readonly config: Config;
  private readonly deps: Required<
    Omit<
      EnvSystemDeps,
      | "readShell"
      | "readTerminal"
      | "runShellSample"
      | "statPath"
      | "dataDir"
      | "lockOptions"
      | "hostEnv"
      | "readOtherScope"
    >
  > & {
    readShell?: () => Promise<OsShellProfileRead>;
  };
  private readonly hostEnv?: NodeJS.ProcessEnv;
  private readonly readOtherScope?: (scope: "user" | "sys") => Promise<Record<string, string>>;
  private readonly statPath?: StatPath;
  private readonly explicitDataDir?: string;
  private readonly lockOptions?: ScopeLockOptions;
  private readonly elevationDeps: {
    env: NodeJS.ProcessEnv;
    execPath: string;
    versions: NodeJS.ProcessVersions;
    ipc: boolean;
    exists?: (path: string) => boolean;
  };
  private readonly ownerContext: Context;
  private readonly inventoryCache: OsInventoryCache;
  private readonly terminalReader?: () => Promise<{
    shells: TerminalShellInfo[];
    profiles: TerminalProfileInfo[];
  }>;
  private readonly sampleRunner?: (options: {
    platform: NodeJS.Platform;
    mode: ShellSampleMode;
  }) => Promise<{ shell: string; values: Record<string, string>; truncated: boolean }>;

  constructor(
    ctx: Context,
    config: Config,
    deps: EnvSystemDeps = {},
    elevationDeps: ElevationDeps = {},
  ) {
    super(ctx, "envSystem");
    // Cordis rebinds `this.ctx` to the caller context when a service is
    // invoked through another plugin; settings must stay in this plugin's own
    // namespace, so capture the owner context once at construction.
    this.ownerContext = ctx;
    this.config = liveConfig(config);
    this.terminalReader = deps.readTerminal;
    this.sampleRunner = deps.runShellSample;
    this.statPath = deps.statPath;
    this.explicitDataDir = deps.dataDir;
    this.lockOptions = deps.lockOptions;
    this.hostEnv = deps.hostEnv === false || deps.hostEnv === undefined ? undefined : deps.hostEnv;
    const platform = deps.platform ?? process.platform;
    const realWindowsAdapters = deps.readWindows === undefined;
    this.readOtherScope =
      deps.readOtherScope ??
      (realWindowsAdapters && platform === "win32" ? (scope) => this.read(scope) : undefined);
    this.deps = {
      platform,
      readWindows: deps.readWindows ?? readWindows,
      writeWindows: deps.writeWindows ?? writeWindows,
      readPosix: deps.readPosix ?? readPosixProfiles,
      writePosix: deps.writePosix ?? writePosixProfiles,
      ...(deps.readShell ? { readShell: deps.readShell } : {}),
      isElevated: deps.isElevated ?? isElevatedWindows,
    };
    this.elevationDeps = {
      env: elevationDeps.env ?? process.env,
      execPath: elevationDeps.execPath ?? process.execPath,
      versions: elevationDeps.versions ?? process.versions,
      ipc: elevationDeps.ipc ?? typeof process.send === "function",
      exists: elevationDeps.exists,
    };
    this.inventoryCache = new OsInventoryCache({
      read: (ids) => this.readDomains(ids),
      defaultDomains: () => this.capabilities().reads as OsDomain[],
      // Resolve on every read: `inventoryCacheMs` is a volatile settings field.
      cacheMs: () => this.config.inventoryCacheMs,
    });
  }

  /**
   * Kick the deferred startup scan and return a disposer. The timer is
   * intentionally short but asynchronous: service registration must finish
   * before the first registry query, and an unref'd timer cannot hold the host
   * process open during shutdown.
   */
  start(): () => void {
    // Schema default is true; treating an explicit `false` as the only opt-out
    // also keeps embedders that construct the service directly consistent.
    const cleanup = () => {
      this.inventoryCache.dispose();
    };
    if (this.config.inventoryWarmup === false) return cleanup;
    let disposed = false;
    const timer = setTimeout(() => {
      if (disposed) return;
      void this.inventory(undefined, { trigger: "startup" }).catch(() => undefined);
    }, 50);
    timer.unref?.();
    return () => {
      disposed = true;
      clearTimeout(timer);
      cleanup();
    };
  }

  /**
   * Values-free description of the host's elevation state. Desktop hosts get
   * an exact executable path and a manual PowerShell relaunch command; CLI
   * and non-Windows hosts keep the generic manual guidance.
   */
  async elevation(): Promise<ElevationStatus> {
    const elevated = await this.isElevated();
    return describeElevation({
      platform: this.deps.platform,
      elevated,
      env: this.elevationDeps.env,
      execPath: this.elevationDeps.execPath,
      versions: this.elevationDeps.versions,
      ipc: this.elevationDeps.ipc,
      exists: this.elevationDeps.exists,
    });
  }

  /**
   * Directory that owns pre-write snapshots (R1) and scope locks (R3).
   * Prefers an injected deps value (hermetic tests), then the core service's
   * `dataDir`. Uses the owner context because Cordis rebinds `this.ctx` to
   * the caller when the service is invoked through another plugin.
   */
  private dataDir(): string | undefined {
    if (this.explicitDataDir !== undefined) return this.explicitDataDir;
    const core = (
      this.ownerContext as unknown as {
        get?: (name: string) => { dataDir?: string } | undefined;
      }
    ).get?.("envCore");
    return typeof core?.dataDir === "string" && core.dataDir.length > 0 ? core.dataDir : undefined;
  }

  /**
   * The registry is writable only when a human enabled the session-only panel
   * opt-in on the core service. The provider never turns this on by itself;
   * the legacy `allowSystemWrite` config key is accepted but ignored.
   */
  private machineAllowed(): boolean {
    const core = (
      this.ctx as unknown as {
        get?: (name: string) => { machineWriteAllowed?: () => boolean } | undefined;
      }
    ).get?.("envCore");
    return core?.machineWriteAllowed?.() === true;
  }

  /** Whether this process has the OS privilege needed for machine writes. */
  async isElevated(): Promise<boolean> {
    if (this.deps.platform !== "win32") {
      return typeof process.getuid === "function" && process.getuid() === 0;
    }
    return this.deps.isElevated();
  }

  /** Platform and supported scopes. */
  capabilities(): { platform: NodeJS.Platform; reads: string[]; writes: string[] } {
    const windows = this.deps.platform === "win32";
    return {
      platform: this.deps.platform,
      // Windows exposes the machine store, the session's volatile store and the
      // PowerShell/Git Bash profile inventory as read-only domains; POSIX keeps
      // user values in shell rc files.
      reads: windows ? ["user", "sys", "volatile", "shell"] : ["user", "shell"],
      writes: windows ? (this.machineAllowed() ? ["user", "sys"] : ["user"]) : ["user"],
    };
  }

  /** Read one OS scope. */
  async read(scope: "user" | "sys"): Promise<Record<string, string>> {
    if (this.deps.platform === "win32") return this.deps.readWindows(scope);
    if (scope === "sys") {
      throw new EnvError(
        ErrorCode.scopeNotWritable,
        "system scope is not supported on this platform",
      );
    }
    return this.deps.readPosix();
  }

  /**
   * Read the surrounding environment domains without writing anything. Each
   * row reports availability separately so one unreadable domain (an unelevated
   * machine store, a missing profile) never hides the others. Public callers go
   * through the inventory cache so a startup warm-up and a panel open share one
   * scan; `readDomains` is the uncached primitive used by that cache.
   */
  async domains(ids?: readonly OsDomain[]): Promise<OsDomainRead[]> {
    return (await this.inventory(ids)).domains;
  }

  /** Cached inventory with a values-free status projection. */
  async inventory(
    ids?: readonly OsDomain[],
    options: OsInventoryOptions = {},
  ): Promise<OsInventory> {
    return this.inventoryCache.get(ids, options);
  }

  /** Last scan status, starting a background scan when none is in flight. */
  async scanStatus(ids?: readonly OsDomain[]): Promise<OsScanView> {
    const current = this.inventoryCache.status(ids);
    // `stale` also covers a failed scan. A later status request (a page reload,
    // for example) gets one background retry instead of pinning the error
    // forever; single-flight keeps concurrent callers from stampeding the OS.
    if (current.state === "idle" || current.stale) {
      // Never await here: the overview asks for a tiny status while the panel is
      // still painting. The scan itself is single-flight and reports `scanning`
      // on the next poll.
      void this.inventory(ids, { trigger: "request" }).catch(() => undefined);
    }
    return this.inventoryCache.status(ids);
  }

  /** Drop cached OS values after a write or a cross-process change. */
  invalidate(): void {
    this.inventoryCache.invalidate();
  }

  /**
   * Read-only terminal management view: detected shells, startup-file metadata
   * and the current opt-in sampling configuration. Never returns profile
   * variable values and never spawns a process.
   */
  async terminalInfo(): Promise<TerminalReportView> {
    let inventory: TerminalInventory = { shells: [], profiles: [] };
    let error: string | undefined;
    try {
      inventory = this.terminalReader
        ? await this.terminalReader()
        : await terminalInventory({ platform: this.deps.platform });
    } catch (reason) {
      error = messageOf(reason);
    }
    const shells = Array.isArray(inventory.shells) ? inventory.shells : [];
    const profiles = Array.isArray(inventory.profiles) ? inventory.profiles : [];
    const sampleShell = shells.find((row) => row.sampleCapable)?.path;
    return {
      platform: this.deps.platform,
      shells,
      profiles,
      sampling: {
        enabled: this.config.sampleShell === true,
        mode: this.config.shellSampleMode === "login" ? "login" : "clean",
        capable: sampleShell !== undefined,
        ...(sampleShell !== undefined ? { shell: sampleShell } : {}),
      },
      capabilities: this.capabilities(),
      profileWritable: this.deps.platform !== "win32",
      ...(error !== undefined ? { error } : {}),
    };
  }

  /**
   * Run one explicit shell sample when the opt-in is enabled. Returns counts
   * and PATH segment metadata only; raw sampled values stay in memory for the
   * shell domain and never travel through this summary.
   */
  async sampleTerminal(): Promise<TerminalSampleSummary> {
    const mode: ShellSampleMode = this.config.shellSampleMode === "login" ? "login" : "clean";
    if (this.config.sampleShell !== true) {
      return { sampled: false, reason: "disabled", mode };
    }
    const sampled = await (this.sampleRunner ?? sampleShellEnvironment)({
      platform: this.deps.platform,
      mode,
    });
    const windows = this.deps.platform === "win32";
    const pathEntry = Object.entries(sampled.values).find(([key]) => key.toLowerCase() === "path");
    return {
      sampled: true,
      mode,
      shell: sampled.shell,
      count: Object.keys(sampled.values).length,
      truncated: sampled.truncated,
      pathSegments: countPathSegments(pathEntry?.[1] ?? "", windows),
    };
  }

  /** Persist this plugin's own sampling fields through the host settings page. */
  async configureSampling(patch: {
    enabled?: boolean;
    mode?: ShellSampleMode;
  }): Promise<SettingsWriteResult> {
    const next: Record<string, unknown> = {};
    if (typeof patch.enabled === "boolean") next.sampleShell = patch.enabled;
    if (patch.mode === "clean" || patch.mode === "login") next.shellSampleMode = patch.mode;
    if (Object.keys(next).length === 0) return { updated: false, reason: "empty_patch" };
    const result = await updateOwnVolatileSettings(this.ownerContext, next);
    if (result.updated) this.invalidate();
    return result;
  }

  private async readDomains(ids?: readonly OsDomain[]): Promise<OsDomainRead[]> {
    let elevated = false;
    try {
      elevated = await this.isElevated();
    } catch {
      elevated = false;
    }
    return readOsDomains(ids, {
      platform: this.deps.platform,
      readRegistry: (scope) => this.deps.readWindows(scope),
      readProfile: () => this.deps.readPosix(),
      readShell: () =>
        this.deps.readShell
          ? this.deps.readShell()
          : this.deps.platform === "win32"
            ? readWindowsShellProfiles()
            : readShellProfiles(),
      ...(this.config.sampleShell
        ? {
            sampleShell: async () => {
              const sampled = await sampleShellEnvironment({
                platform: this.deps.platform,
                mode: this.config.shellSampleMode,
              });
              return { files: [sampled.shell], values: sampled.values, unresolved: [] };
            },
          }
        : {}),
      machineWritable: this.machineAllowed(),
      elevated,
    });
  }

  /** Apply changes to one OS scope and verify them. */
  async write(scope: "user" | "sys", changes: SystemWrite): Promise<void> {
    await this.writeReport(scope, changes);
  }

  /**
   * Apply changes to one OS scope with the full defence-in-depth chain and
   * return non-fatal details (snapshot revision, guard warnings).
   *
   * Order: scope policy → first guard pass (fail fast before waiting) →
   * scope lock (R3) → re-read inside the lock → second guard pass against the
   * locked read → persisted pre-write snapshot (R1) → provider write with
   * read-back → in-memory restore on failure.
   */
  async writeReport(scope: "user" | "sys", changes: SystemWrite): Promise<SystemWriteReport> {
    if (scope === "sys" && !this.machineAllowed()) {
      throw new EnvError(
        ErrorCode.scopeNotWritable,
        "system scope is disabled; enable machine writes from the panel in an elevated DSH process (or use the user scope to edit the current-user environment without administrator rights)",
      );
    }
    if (this.deps.platform !== "win32" && scope === "sys") {
      throw new EnvError(
        ErrorCode.scopeNotWritable,
        "system scope is not supported on this platform",
      );
    }
    const guardOptions = {
      protectCriticalKeys: this.config.protectCriticalKeys,
      allowPathShrink: changes.allowPathShrink === true,
    };
    const before = await this.read(scope);
    // One policy for every provider: critical variables, single-line values,
    // size limits, and PATH invariants. The guard reads `before` so an
    // idempotent rewrite of a protected key stays allowed.
    guardSystemWrite(this.deps.platform, changes, before, guardOptions);

    const dataDir = this.dataDir();
    const perform = async (): Promise<SystemWriteReport> => {
      // Re-read once the lock is held: another process may have written
      // between the first read and lock acquisition, and both the guard and
      // the rollback restore must compare against the latest value.
      const base = dataDir !== undefined ? await this.read(scope) : before;
      const warnings =
        dataDir !== undefined
          ? guardSystemWrite(this.deps.platform, changes, base, guardOptions)
          : [];
      let snapshot: SystemWriteReport["snapshot"];
      if (dataDir !== undefined) {
        try {
          const record = await writeOsSnapshot(
            dataDir,
            {
              scope,
              platform: this.deps.platform,
              before: base,
              changes: { set: Object.keys(changes.set), unset: [...changes.unset] },
              reason: "write",
            },
            { keep: this.config.snapshotKeep ?? DEFAULT_SNAPSHOT_KEEP },
          );
          snapshot = { revision: record.revision, createdAt: record.createdAt };
        } catch (error) {
          // A snapshot is advisory: never block a guarded write because the
          // snapshot directory is full or read-only. The in-memory restore
          // still protects the current process.
          warnings.push(`pre-write snapshot failed: ${messageOf(error)}`);
        }
      }
      await this.commitWithRollback(scope, base, changes);
      const livePath = await this.syncLivePathAfterWrite(scope, base, changes);
      return {
        scope,
        ...(snapshot !== undefined ? { snapshot } : {}),
        warnings,
        ...(livePath !== undefined ? { livePath } : {}),
      };
    };
    if (dataDir === undefined) return perform();
    return withScopeLock(dataDir, scope, perform, this.lockOptions ?? {});
  }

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
  async restoreOsSnapshot(
    scope: "user" | "sys",
    revision?: number,
    options: SystemRestoreOptions = {},
  ): Promise<SystemRestoreReport> {
    const dryRun = options.dryRun === true;
    if (scope === "sys" && !this.machineAllowed()) {
      throw new EnvError(
        ErrorCode.scopeNotWritable,
        "system scope is disabled; enable machine writes from the panel in an elevated DSH process (or use the user scope to edit the current-user environment without administrator rights)",
      );
    }
    if (this.deps.platform !== "win32" && scope === "sys") {
      throw new EnvError(
        ErrorCode.scopeNotWritable,
        "system scope is not supported on this platform",
      );
    }
    if (revision !== undefined && (!Number.isInteger(revision) || revision <= 0)) {
      throw new EnvError(ErrorCode.valueInvalid, "snapshot revision must be a positive integer", {
        details: { reason: "invalid-revision", revision: String(revision) },
      });
    }
    const dataDir = this.dataDir();
    if (dataDir === undefined) {
      throw new EnvError(
        ErrorCode.providerFailed,
        "OS snapshot storage is unavailable on this host",
      );
    }
    const guardOptions = {
      protectCriticalKeys: this.config.protectCriticalKeys,
      allowPathShrink: true,
    };
    const perform = async (): Promise<SystemRestoreReport> => {
      const record =
        revision === undefined
          ? await readLatestOsSnapshot(dataDir, scope)
          : await readOsSnapshot(dataDir, scope, revision);
      if (record === undefined) {
        throw new EnvError(
          ErrorCode.snapshotMissing,
          revision === undefined
            ? `no OS snapshot is available for ${scope}`
            : `OS snapshot #${revision} for ${scope} was not found or could not be decrypted`,
        );
      }
      if (record.platform !== this.deps.platform) {
        throw new EnvError(
          ErrorCode.valueInvalid,
          `OS snapshot #${record.revision} was recorded on ${record.platform} and cannot be restored on ${this.deps.platform}`,
          {
            details: {
              reason: "snapshot-platform",
              snapshot: record.platform,
              platform: this.deps.platform,
            },
          },
        );
      }
      const base = await this.read(scope);
      const plan = planOsRestore(record, base, this.deps.platform);
      const warnings = [...plan.warnings];
      const changes: SystemWrite = {
        set: plan.set,
        unset: plan.unset,
        allowPathShrink: true,
      };
      const planned: SystemRestoreChanges = {
        set: Object.keys(changes.set).sort(),
        unset: [...changes.unset].sort(),
      };
      if (planned.set.length === 0 && planned.unset.length === 0) {
        return {
          scope,
          restored: false,
          restoredFrom: record.revision,
          ...(dryRun ? { dryRun: true } : {}),
          changes: planned,
          warnings,
          skippedRedacted: plan.skippedRedacted,
        };
      }
      warnings.push(...guardSystemWrite(this.deps.platform, changes, base, guardOptions));
      if (dryRun) {
        return {
          scope,
          restored: false,
          restoredFrom: record.revision,
          dryRun: true,
          changes: planned,
          warnings,
          skippedRedacted: plan.skippedRedacted,
        };
      }
      let snapshot: SystemRestoreReport["snapshot"];
      try {
        const pre = await writeOsSnapshot(
          dataDir,
          {
            scope,
            platform: this.deps.platform,
            before: base,
            changes: { set: Object.keys(changes.set), unset: [...changes.unset] },
            reason: `restore:${record.revision}`,
          },
          { keep: this.config.snapshotKeep ?? DEFAULT_SNAPSHOT_KEEP },
        );
        snapshot = { revision: pre.revision, createdAt: pre.createdAt };
      } catch (error) {
        warnings.push(`pre-restore snapshot failed: ${messageOf(error)}`);
      }
      await this.commitWithRollback(scope, base, changes);
      const livePath = await this.syncLivePathAfterWrite(scope, base, changes);
      return {
        scope,
        restored: true,
        restoredFrom: record.revision,
        ...(snapshot !== undefined ? { snapshot } : {}),
        changes: planned,
        warnings,
        skippedRedacted: plan.skippedRedacted,
        ...(livePath !== undefined ? { livePath } : {}),
      };
    };
    return withScopeLock(dataDir, scope, perform, this.lockOptions ?? {});
  }

  /**
   * R36: add any OS PATH segments missing from the running DSH process without
   * writing the OS. Called by `syncSystemScope` when a requested PATH change
   * already matches the registry/profile (so no OS write occurs) but the host
   * process still carries a stale launch-time PATH.
   */
  async reconcileHostPath(scope: "user" | "sys"): Promise<LivePathSyncReport | undefined> {
    if (!this.hostEnv) return undefined;
    const windows = this.deps.platform === "win32";
    try {
      const current = await this.read(scope);
      const entry = Object.entries(current).find(([key]) => isPathKey(key, windows));
      if (!entry) {
        return { updated: false, added: 0, removed: 0, reason: "empty-target" };
      }
      const other = await this.otherScopeValues(scope);
      return syncHostPath({
        platform: this.deps.platform,
        scope,
        before: {},
        set: { [entry[0]]: entry[1] },
        unset: [],
        hostEnv: this.hostEnv,
        ...(other !== undefined ? { otherScope: other } : {}),
      });
    } catch (error) {
      return {
        updated: false,
        added: 0,
        removed: 0,
        reason: "apply-failed",
        warnings: [`当前 DSH 进程 PATH 同步失败：${messageOf(error)}`],
      };
    }
  }

  private async otherScopeValues(
    scope: "user" | "sys",
  ): Promise<Record<string, string> | undefined> {
    if (!this.readOtherScope || this.deps.platform !== "win32") return undefined;
    try {
      return await this.readOtherScope(scope === "user" ? "sys" : "user");
    } catch {
      return undefined;
    }
  }

  private async syncLivePathAfterWrite(
    scope: "user" | "sys",
    base: Record<string, string>,
    changes: SystemWrite,
  ): Promise<LivePathSyncReport | undefined> {
    if (!this.hostEnv) return undefined;
    const windows = this.deps.platform === "win32";
    const touchesPath =
      Object.keys(changes.set).some((key) => isPathKey(key, windows)) ||
      changes.unset.some((key) => isPathKey(key, windows));
    if (!touchesPath) return undefined;
    try {
      const hasPathSet = Object.keys(changes.set).some((key) => isPathKey(key, windows));
      const other = hasPathSet ? await this.otherScopeValues(scope) : undefined;
      return syncHostPath({
        platform: this.deps.platform,
        scope,
        before: base,
        set: changes.set,
        unset: changes.unset,
        hostEnv: this.hostEnv,
        ...(other !== undefined ? { otherScope: other } : {}),
      });
    } catch (error) {
      return {
        updated: false,
        added: 0,
        removed: 0,
        reason: "apply-failed",
        warnings: [`当前 DSH 进程 PATH 同步失败：${messageOf(error)}`],
      };
    }
  }

  /** Values-free metadata of retained OS snapshots (optionally one scope). */
  async osSnapshots(scope?: "user" | "sys"): Promise<OsSnapshotMeta[]> {
    const dataDir = this.dataDir();
    if (dataDir === undefined) return [];
    return listOsSnapshots(dataDir, scope);
  }

  /** Provider write with read-back verification and in-memory rollback. */
  private async commitWithRollback(
    scope: "user" | "sys",
    base: Record<string, string>,
    changes: SystemWrite,
  ): Promise<void> {
    try {
      await this.writeRaw(scope, changes);
    } catch (error) {
      const restore = restoreChanges(changes, base, this.deps.platform === "win32");
      try {
        await this.writeRaw(scope, restore);
      } catch (rollbackError) {
        const first = messageOf(error);
        const second = messageOf(rollbackError);
        throw new EnvError(
          ErrorCode.providerFailed,
          `OS write failed (${first}); automatic restore also failed (${second}). ` +
            "Inspect the scope before retrying.",
          { cause: error },
        );
      }
      const code = error instanceof EnvError ? error.code : ErrorCode.providerFailed;
      throw new EnvError(code, `${messageOf(error)}; previous values were restored`, {
        cause: error,
      });
    } finally {
      // A write (including a rollback) can change the registry or profile
      // even when it reports failure. Never let a pre-write snapshot survive it.
      this.inventoryCache.invalidate();
    }
  }

  private async writeRaw(scope: "user" | "sys", changes: SystemWrite): Promise<void> {
    if (this.deps.platform === "win32") {
      await this.deps.writeWindows(scope, changes);
      return;
    }
    await this.deps.writePosix(changes);
  }

  /** Sanitized copy of the current process environment. */
  childEnv(): NodeJS.ProcessEnv {
    return this.config.sanitizeEnv ? sanitizeEnv() : { ...process.env };
  }

  /**
   * Read-only safety posture: which keys the guard protects, the limits it
   * enforces, and a values-free risk inspection of every writable PATH.
   *
   * The report never returns a full PATH value; findings name the segment that
   * triggered them, which is enough to act on in the panel.
   */
  async safetyReport(options: SafetyReportOptions = {}): Promise<SystemSafetyReport> {
    const platform = this.deps.platform;
    const windows = platform === "win32";
    const extraUserDirs = normalizeExtraUserDirs(this.config.pathUserDirs, options.extraUserDirs);
    const scopes: readonly ("user" | "sys")[] = windows ? ["user", "sys"] : ["user"];
    const paths: ScopePathReport[] = [];
    for (const scope of scopes) {
      try {
        const values = await this.read(scope);
        const key = Object.keys(values).find((name) => isPathKey(name, windows));
        if (key === undefined) {
          paths.push({
            scope,
            present: false,
            segments: 0,
            bytes: 0,
            risk: "ok",
            findings: [],
          });
          continue;
        }
        const inspection = await inspectPathValue(platform, values[key]!, {
          limits: DEFAULT_SAFETY_LIMITS,
          ...(this.statPath ? { statPath: this.statPath } : {}),
          ...(extraUserDirs.length > 0 ? { extraUserDirs } : {}),
        });
        paths.push({ scope, present: true, ...inspection });
      } catch {
        paths.push({ scope, present: false, segments: 0, bytes: 0, risk: "ok", findings: [] });
      }
    }
    let elevated = false;
    try {
      elevated = await this.isElevated();
    } catch {
      elevated = false;
    }
    const order: Record<PathRisk, number> = { ok: 0, warn: 1, high: 2 };
    const risk = paths.reduce<PathRisk>(
      (worst, item) => (order[item.risk] > order[worst] ? item.risk : worst),
      "ok",
    );
    const dataDir = this.dataDir();
    const snapshots: SnapshotSummary[] = [];
    if (dataDir !== undefined) {
      for (const scope of scopes) {
        try {
          const metas = await listOsSnapshots(dataDir, scope);
          const latest = metas[0];
          snapshots.push({
            scope,
            count: metas.length,
            ...(latest !== undefined
              ? { latestAt: latest.createdAt, latestRevision: latest.revision }
              : {}),
          });
        } catch {
          snapshots.push({ scope, count: 0 });
        }
      }
    }
    const hardening: HardeningLayers = {
      snapshots: dataDir !== undefined,
      snapshotEncryption: dataDir !== undefined,
      snapshotRestore: dataDir !== undefined,
      scopeLock: dataDir !== undefined,
      linkDetection: true,
      valueTypeWhitelist: true,
      hijackOrder: true,
    };
    return {
      platform,
      guard: "strict",
      protectedKeys: protectedKeys(platform),
      limits: DEFAULT_SAFETY_LIMITS,
      machineWritable: this.machineAllowed(),
      elevated,
      risk,
      paths,
      hardening,
      snapshots,
    };
  }
}
