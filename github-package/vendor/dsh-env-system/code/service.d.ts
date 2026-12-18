import { Service, type Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { type WindowsScope, type WindowsWriteScope } from "./windows.js";
import { type OsDomain, type OsDomainRead } from "./domains.js";
import { type ShellProfileRead as OsShellProfileRead } from "./shell-profiles.js";
import { type OsInventory, type OsInventoryOptions, type OsScanView } from "./inventory.js";
import { type ElevationStatus } from "./elevation.js";
/** Plugin configuration for system providers. */
export interface Config {
    /**
     * Deprecated compatibility key. Machine writes are now enabled only from
     * the panel for the current session; this value is accepted but ignored.
     */
    allowSystemWrite: boolean;
    /** Reconcile PATH while writing. */
    pathLedger: boolean;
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
}
/** Schemastery schema of {@link Config}. */
export declare const Config: Schema<Config>;
/** Write request accepted by the provider. */
export interface SystemWrite {
    set: Record<string, string>;
    unset: readonly string[];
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
    isElevated?: () => Promise<boolean>;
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
    private readonly elevationDeps;
    private readonly inventoryCache;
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
    private readDomains;
    /** Apply changes to one OS scope and verify them. */
    write(scope: "user" | "sys", changes: SystemWrite): Promise<void>;
    private writeRaw;
    /** Sanitized copy of the current process environment. */
    childEnv(): NodeJS.ProcessEnv;
}
