// R43: public EnvSystemService method signatures and prototype delegate map.
import type { SettingsWriteResult } from "dsh-env-core";
import type { OsDomain, OsDomainRead } from "./domains.js";
import type { OsInventory, OsInventoryOptions, OsScanView } from "./inventory.js";
import type { ShellSampleMode } from "./shell-sample.js";
import type { ElevationStatus } from "./elevation.js";
import type { SystemSafetyReport } from "./safety.js";
import type { OsSnapshotMeta } from "./snapshot.js";
import type { LivePathSyncReport } from "./host-env.js";
import type {
  SafetyReportOptions,
  SystemRestoreOptions,
  SystemRestoreReport,
  SystemWrite,
  SystemWriteReport,
  TerminalReportView,
  TerminalSampleSummary,
} from "./service-contract.js";

export interface SystemServiceFacade {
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
  /** Whether this process has the OS privilege needed for machine writes. */
  isElevated(): Promise<boolean>;
  /** Platform and supported scopes. */
  capabilities(): { platform: NodeJS.Platform; reads: string[]; writes: string[] };
  /** Drop cached OS values after a write or a cross-process change. */
  invalidate(): void;
  /** Sanitized copy of the current process environment. */
  childEnv(): NodeJS.ProcessEnv;
  /** Values-free metadata of retained OS snapshots (optionally one scope). */
  osSnapshots(scope?: "user" | "sys"): Promise<OsSnapshotMeta[]>;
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
  restoreOsSnapshot(
    scope: "user" | "sys",
    revision?: number,
    options?: SystemRestoreOptions,
  ): Promise<SystemRestoreReport>;
  /**
   * R36: add any OS PATH segments missing from the running DSH process without
   * writing the OS. Called by `syncSystemScope` when a requested PATH change
   * already matches the registry/profile (so no OS write occurs) but the host
   * process still carries a stale launch-time PATH.
   */
  reconcileHostPath(scope: "user" | "sys"): Promise<LivePathSyncReport | undefined>;
  /**
   * Read-only safety posture: which keys the guard protects, the limits it
   * enforces, and a values-free risk inspection of every writable PATH.
   *
   * The report never returns a full PATH value; findings name the segment that
   * triggered them, which is enough to act on in the panel.
   */
  safetyReport(options?: SafetyReportOptions): Promise<SystemSafetyReport>;
}

export const SYSTEM_SERVICE_DELEGATES: Readonly<
  Record<string, readonly (readonly [string, string])[]>
> = {
  lifecycle: [
    ["start", "start"],
    ["elevation", "elevation"],
    ["isElevated", "isElevated"],
    ["capabilities", "capabilities"],
    ["dataDir", "dataDir"],
    ["machineAllowed", "machineAllowed"],
    ["invalidate", "invalidate"],
    ["childEnv", "childEnv"],
    ["osSnapshots", "osSnapshots"],
  ],
  read: [
    ["read", "read"],
    ["domains", "domains"],
    ["inventory", "inventory"],
    ["scanStatus", "scanStatus"],
    ["readDomains", "readDomains"],
    ["terminalInfo", "terminalInfo"],
    ["sampleTerminal", "sampleTerminal"],
    ["configureSampling", "configureSampling"],
  ],
  write: [
    ["write", "write"],
    ["writeReport", "writeReport"],
    ["restoreOsSnapshot", "restoreOsSnapshot"],
    ["reconcileHostPath", "reconcileHostPath"],
    ["otherScopeValues", "otherScopeValues"],
    ["syncLivePathAfterWrite", "syncLivePathAfterWrite"],
    ["commitWithRollback", "commitWithRollback"],
    ["writeRaw", "writeRaw"],
  ],
  safety: [["safetyReport", "safetyReport"]],
};
