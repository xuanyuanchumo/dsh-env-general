// R43: EnvSystemService state and constructor shell.
import { Service, type Context } from "@deepseek-ai/cordis";
import { liveConfig } from "dsh-env-core";
import { readPosixProfiles, writePosixProfiles } from "./posix.js";
import { readWindows, writeWindows, isElevatedWindows } from "./windows.js";
import type { OsDomain } from "./domains.js";
import type { ShellProfileRead as OsShellProfileRead } from "./shell-profiles.js";
import { OsInventoryCache } from "./inventory.js";
import type { ShellSampleMode } from "./shell-sample.js";
import type { TerminalProfileInfo, TerminalShellInfo } from "./terminal.js";
import type { StatPath } from "./safety.js";
import type { ScopeLockOptions } from "./scope-lock.js";
import { Config, type ElevationDeps, type EnvSystemDeps } from "./service-contract.js";
import type { SystemServiceHost } from "./system-service-host.js";

export abstract class SystemServiceBase extends Service {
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
    const host = this as unknown as SystemServiceHost;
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
      (realWindowsAdapters && platform === "win32" ? (scope) => host.read(scope) : undefined);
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
      read: (ids) => host.readDomains(ids),
      defaultDomains: () => host.capabilities().reads as OsDomain[],
      // Resolve on every read: `inventoryCacheMs` is a volatile settings field.
      cacheMs: () => this.config.inventoryCacheMs,
    });
  }
}
