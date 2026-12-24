// R43: internal host contract shared by EnvSystemService domain modules.
import type { Context } from "@deepseek-ai/cordis";
import type { SettingsWriteResult } from "dsh-env-core";
import type { OsDomain, OsDomainRead } from "./domains.js";
import type { ShellProfileRead as OsShellProfileRead } from "./shell-profiles.js";
import {
  OsInventoryCache,
  type OsInventory,
  type OsInventoryOptions,
  type OsScanView,
} from "./inventory.js";
import type { ShellSampleMode } from "./shell-sample.js";
import type { TerminalProfileInfo, TerminalShellInfo } from "./terminal.js";
import type { ElevationStatus } from "./elevation.js";
import type { StatPath, SystemSafetyReport } from "./safety.js";
import type { OsSnapshotMeta } from "./snapshot.js";
import type { ScopeLockOptions } from "./scope-lock.js";
import type { LivePathSyncReport } from "./host-env.js";
import {
  Config,
  type EnvSystemDeps,
  type SafetyReportOptions,
  type SystemRestoreOptions,
  type SystemRestoreReport,
  type SystemWrite,
  type SystemWriteReport,
  type TerminalReportView,
  type TerminalSampleSummary,
} from "./service-contract.js";

export interface SystemServiceHost {
  ctx: Context;
  readonly config: Config;
  readonly deps: Required<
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
  readonly hostEnv?: NodeJS.ProcessEnv;
  readonly readOtherScope?: (scope: "user" | "sys") => Promise<Record<string, string>>;
  readonly statPath?: StatPath;
  readonly explicitDataDir?: string;
  readonly lockOptions?: ScopeLockOptions;
  readonly elevationDeps: {
    env: NodeJS.ProcessEnv;
    execPath: string;
    versions: NodeJS.ProcessVersions;
    ipc: boolean;
    exists?: (path: string) => boolean;
  };
  readonly ownerContext: Context;
  readonly inventoryCache: OsInventoryCache;
  readonly terminalReader?: () => Promise<{
    shells: TerminalShellInfo[];
    profiles: TerminalProfileInfo[];
  }>;
  readonly sampleRunner?: (options: {
    platform: NodeJS.Platform;
    mode: ShellSampleMode;
  }) => Promise<{ shell: string; values: Record<string, string>; truncated: boolean }>;

  start(): () => void;
  elevation(): Promise<ElevationStatus>;
  dataDir(): string | undefined;
  machineAllowed(): boolean;
  isElevated(): Promise<boolean>;
  capabilities(): { platform: NodeJS.Platform; reads: string[]; writes: string[] };
  read(scope: "user" | "sys"): Promise<Record<string, string>>;
  domains(ids?: readonly OsDomain[]): Promise<OsDomainRead[]>;
  inventory(ids?: readonly OsDomain[], options?: OsInventoryOptions): Promise<OsInventory>;
  scanStatus(ids?: readonly OsDomain[]): Promise<OsScanView>;
  invalidate(): void;
  terminalInfo(): Promise<TerminalReportView>;
  sampleTerminal(): Promise<TerminalSampleSummary>;
  configureSampling(patch: {
    enabled?: boolean;
    mode?: ShellSampleMode;
  }): Promise<SettingsWriteResult>;
  readDomains(ids?: readonly OsDomain[]): Promise<OsDomainRead[]>;
  write(scope: "user" | "sys", changes: SystemWrite): Promise<void>;
  writeReport(scope: "user" | "sys", changes: SystemWrite): Promise<SystemWriteReport>;
  restoreOsSnapshot(
    scope: "user" | "sys",
    revision?: number,
    options?: SystemRestoreOptions,
  ): Promise<SystemRestoreReport>;
  reconcileHostPath(scope: "user" | "sys"): Promise<LivePathSyncReport | undefined>;
  otherScopeValues(scope: "user" | "sys"): Promise<Record<string, string> | undefined>;
  syncLivePathAfterWrite(
    scope: "user" | "sys",
    base: Record<string, string>,
    changes: SystemWrite,
  ): Promise<LivePathSyncReport | undefined>;
  osSnapshots(scope?: "user" | "sys"): Promise<OsSnapshotMeta[]>;
  commitWithRollback(
    scope: "user" | "sys",
    base: Record<string, string>,
    changes: SystemWrite,
  ): Promise<void>;
  writeRaw(scope: "user" | "sys", changes: SystemWrite): Promise<void>;
  childEnv(): NodeJS.ProcessEnv;
  safetyReport(options?: SafetyReportOptions): Promise<SystemSafetyReport>;
}
