import { Service, type Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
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
    readWindows?: (scope: "user" | "sys") => Promise<Record<string, string>>;
    writeWindows?: (scope: "user" | "sys", changes: SystemWrite) => Promise<void>;
    readPosix?: () => Promise<Record<string, string>>;
    writePosix?: (changes: SystemWrite) => Promise<void>;
    isElevated?: () => Promise<boolean>;
}
/** System provider API exposed as `ctx.envSystem`. */
export declare class EnvSystemService extends Service {
    readonly config: Config;
    private readonly deps;
    constructor(ctx: Context, config: Config, deps?: EnvSystemDeps);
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
    /** Apply changes to one OS scope and verify them. */
    write(scope: "user" | "sys", changes: SystemWrite): Promise<void>;
    private writeRaw;
    /** Sanitized copy of the current process environment. */
    childEnv(): NodeJS.ProcessEnv;
}
