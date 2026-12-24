import Schema from "@deepseek-ai/schemastery";
import type { LivePathSyncReport } from "./host-env.js";
import type { ShellSampleMode } from "./shell-sample.js";
import type { StatPath } from "./safety.js";
import type { ScopeLockOptions } from "./scope-lock.js";
import type { ShellProfileRead as OsShellProfileRead } from "./shell-profiles.js";
import { DEFAULT_SNAPSHOT_KEEP } from "./snapshot.js";
import type { TerminalInventory, TerminalProfileInfo, TerminalShellInfo } from "./terminal.js";
import type { WindowsScope, WindowsWriteScope } from "./windows.js";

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
