/**
 * Host model-shell integration through the official `ctx.shellEnv` registry.
 *
 * DSH model shell tools (`bash`, `pwsh`) run profile-free and receive only a
 * per-execution managed snapshot whose keys must start with `DSH_`. This
 * bridge contributes the active user-scope runtime homes as `DSH_*` facts so
 * model shells can locate managed toolchains without touching PATH. PATH
 * itself is a process-bootstrap variable and is intentionally outside the
 * managed namespace; see {@link PATH_INJECTION_BOUNDARY}.
 *
 * The contributor resolver is synchronous by host contract, while runtime
 * state is stored asynchronously. Values therefore come from a single-flight
 * cached snapshot refreshed on runtime/environment events and lazily when the
 * snapshot is older than one second. The host is optional: a missing
 * `ctx.shellEnv` service leaves the plugin fully functional.
 * @module dsh-env-tools/shell-env
 */
import type { Context } from "@deepseek-ai/cordis";
import { type EnvService, type SettingsWriteResult } from "dsh-env-core";
import type { EnvRuntimeService } from "dsh-env-runtime";
/** Contributor name registered with `ctx.shellEnv`. */
export declare const SHELL_ENV_CONTRIBUTOR = "dsh-env-general";
/** One managed runtime home mapping. */
export interface RuntimeShellEnvBinding {
    runtimeId: string;
    key: string;
    description: string;
}
/**
 * Built-in runtime homes exposed to model shells. The keys are fixed at
 * registration because the host requires every contributor to declare its
 * complete key set before the first command. Java/Maven/Gradle use a `DSH_*`
 * mirror because their conventional homes (`JAVA_HOME`, ...) are outside the
 * managed namespace and cannot be contributed.
 */
export declare const RUNTIME_SHELL_ENV: readonly RuntimeShellEnvBinding[];
/** Declared `variables` object passed to `ctx.shellEnv.register`. */
export declare const RUNTIME_SHELL_ENV_DECLARATIONS: Readonly<Record<string, {
    description: string;
}>>;
/**
 * Documented boundary for PATH injection. Plain-language details are kept in
 * one place so the tool output, the terminal page and the docs agree.
 */
export declare const PATH_INJECTION_BOUNDARY: {
    readonly key: "PATH";
    readonly allowed: false;
    readonly namespace: "DSH_*";
    readonly reasonCode: "host_managed_namespace";
    readonly reason: string;
    readonly options: readonly ["Write OS user/system PATH or a POSIX shell managed block: after a verified write the plugin incrementally syncs only PATH into the running DSH process (and reconciles an already-matching PATH on request), so model shells and subprocesses see it without waiting for a restart. ctx.shellEnv still rejects PATH.", "Select the shell binary through DSH Settings -> Shell when the host executor exposes a path field.", "Expose managed runtime homes as DSH_* facts through ctx.shellEnv instead of rewriting PATH."];
};
/** Structural view of the host `ctx.shellEnv` registry used by this plugin. */
export interface ShellEnvRegistryFace {
    register?: (contributor: {
        name: string;
        variables: Readonly<Record<string, {
            description: string;
        }>>;
        resolve: (execution: unknown) => Readonly<Record<string, string>>;
    }) => (() => void) | void;
    list?: () => unknown;
}
/** Host settings mutation face, structurally typed for optional injection. */
export interface ShellEnvHostContext {
    get?: (name: string, required?: boolean) => unknown;
    on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
    shellEnv?: ShellEnvRegistryFace;
}
/** Report shown by `env_terminal` and the terminal page. */
export interface ShellEnvReport {
    available: boolean;
    registered: boolean;
    enabled: boolean;
    contributor: string;
    namespace: "DSH_*";
    declared: Array<{
        key: string;
        description: string;
        value?: string;
    }>;
    /** Active values injected for the next model shell call. */
    values: Record<string, string>;
    updatedAt?: string;
    lastError?: string;
    reason?: string;
    pathInjection: typeof PATH_INJECTION_BOUNDARY;
}
/** Dependencies of {@link RuntimeShellEnvBridge}. */
export interface ShellEnvBridgeOptions {
    core: () => EnvService;
    runtime: () => EnvRuntimeService;
    /** Live `shellEnvContribution` setting; disabled means resolvers return `{}`. */
    isEnabled: () => boolean;
    platform?: NodeJS.Platform;
    /** How long a snapshot is considered fresh before a lazy refresh starts. */
    refreshTtlMs?: number;
    now?: () => number;
}
/** Resolved value row shape from `EnvService.resolve`. */
export interface RuntimeResolvedValue {
    value?: string;
    kind?: string;
    secret?: boolean;
}
/**
 * Pick the injectable `DSH_*` runtime home values from a resolved user scope.
 *
 * For each built-in runtime the spec's current `envKey` is preferred (so a
 * user override such as `NODE_HOME` is still honored) with the canonical
 * `DSH_*` key as fallback. Secret, ref and empty entries are never copied.
 */
export declare function pickRuntimeShellEnv(values: Readonly<Record<string, RuntimeResolvedValue | undefined>>, specOf: (runtimeId: string) => {
    envKey?: string;
} | undefined, platform?: NodeJS.Platform): Record<string, string>;
/**
 * Cached, event-refreshed contributor for the host managed shell environment.
 */
export declare class RuntimeShellEnvBridge {
    private readonly ctx;
    private readonly options;
    private readonly platform;
    private readonly refreshTtlMs;
    private readonly now;
    private snapshot;
    private updatedAt;
    private lastRefreshAt;
    private refreshing;
    private disposed;
    private available;
    private registered;
    private reason;
    private lastError;
    private disposeRegistration;
    private readonly unsubscribers;
    constructor(ctx: Context, options: ShellEnvBridgeOptions);
    /** Register the contributor and listeners; returns a disposer for the effect. */
    start(): () => void;
    private subscribe;
    /** Synchronous resolver called by `ctx.shellEnv.collect` per shell call. */
    resolve(): Record<string, string>;
    /** Recompute the snapshot from the user scope; never rejects. */
    refresh(): Promise<void>;
    /** Current values-free status plus the active non-secret homes. */
    report(): ShellEnvReport;
}
/** Persist the `shellEnvContribution` switch through the host settings page. */
export declare function configureShellEnvContribution(ctx: Context, enabled: boolean): Promise<SettingsWriteResult>;
/** Build the bridge for one plugin mount. */
export declare function createShellEnvBridge(ctx: Context, options: ShellEnvBridgeOptions): RuntimeShellEnvBridge;
