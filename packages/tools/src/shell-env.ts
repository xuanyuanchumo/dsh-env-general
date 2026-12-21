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
import {
  keyId,
  updateOwnVolatileSettings,
  type EnvService,
  type SettingsWriteResult,
} from "dsh-env-core";
import type { EnvRuntimeService } from "dsh-env-runtime";

/** Contributor name registered with `ctx.shellEnv`. */
export const SHELL_ENV_CONTRIBUTOR = "dsh-env-general";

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
export const RUNTIME_SHELL_ENV: readonly RuntimeShellEnvBinding[] = [
  {
    runtimeId: "go",
    key: "DSH_GO_HOME",
    description: "Active Go home managed by dsh-env-general (user scope)",
  },
  {
    runtimeId: "gradle",
    key: "DSH_GRADLE_HOME",
    description: "Active Gradle home managed by dsh-env-general (user scope)",
  },
  {
    runtimeId: "java",
    key: "DSH_JAVA_HOME",
    description: "Active Java home managed by dsh-env-general (user scope)",
  },
  {
    runtimeId: "maven",
    key: "DSH_MAVEN_HOME",
    description: "Active Maven home managed by dsh-env-general (user scope)",
  },
  {
    runtimeId: "node",
    key: "DSH_NODE_HOME",
    description: "Active Node.js home managed by dsh-env-general (user scope)",
  },
  {
    runtimeId: "npm",
    key: "DSH_NPM_HOME",
    description: "Active npm home managed by dsh-env-general (user scope)",
  },
  {
    runtimeId: "pnpm",
    key: "DSH_PNPM_HOME",
    description: "Active pnpm home managed by dsh-env-general (user scope)",
  },
  {
    runtimeId: "python",
    key: "DSH_PYTHON_HOME",
    description: "Active Python home managed by dsh-env-general (user scope)",
  },
  {
    runtimeId: "rust",
    key: "DSH_RUST_HOME",
    description: "Active Rust home managed by dsh-env-general (user scope)",
  },
];

/** Declared `variables` object passed to `ctx.shellEnv.register`. */
export const RUNTIME_SHELL_ENV_DECLARATIONS: Readonly<Record<string, { description: string }>> =
  Object.fromEntries(
    [...RUNTIME_SHELL_ENV]
      .sort((left, right) => left.key.localeCompare(right.key))
      .map((row) => [row.key, { description: row.description }]),
  );

/**
 * Documented boundary for PATH injection. Plain-language details are kept in
 * one place so the tool output, the terminal page and the docs agree.
 */
export const PATH_INJECTION_BOUNDARY = {
  key: "PATH",
  allowed: false,
  namespace: "DSH_*",
  reasonCode: "host_managed_namespace",
  reason:
    "DSH model shell tools pass only the managed DSH_* snapshot (ctx.shellEnv.collect) as dshEnv. " +
    "Contributor registration rejects any key that does not start with DSH_, PATH is not in that namespace, " +
    "and the bootstrap .env loader forbids PATH.",
  options: [
    "Write OS user/system PATH or a POSIX shell managed block: after a verified write the plugin incrementally syncs only PATH into the running DSH process (and reconciles an already-matching PATH on request), so model shells and subprocesses see it without waiting for a restart. ctx.shellEnv still rejects PATH.",
    "Select the shell binary through DSH Settings -> Shell when the host executor exposes a path field.",
    "Expose managed runtime homes as DSH_* facts through ctx.shellEnv instead of rewriting PATH.",
  ],
} as const;

/** Structural view of the host `ctx.shellEnv` registry used by this plugin. */
export interface ShellEnvRegistryFace {
  register?: (contributor: {
    name: string;
    variables: Readonly<Record<string, { description: string }>>;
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
  declared: Array<{ key: string; description: string; value?: string }>;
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
export function pickRuntimeShellEnv(
  values: Readonly<Record<string, RuntimeResolvedValue | undefined>>,
  specOf: (runtimeId: string) => { envKey?: string } | undefined,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const windows = platform === "win32";
  const index = new Map<string, RuntimeResolvedValue>();
  for (const [key, row] of Object.entries(values)) {
    if (row && typeof row === "object") index.set(keyId(key, windows), row);
  }
  const out: Record<string, string> = {};
  for (const binding of RUNTIME_SHELL_ENV) {
    const specKey = specOf(binding.runtimeId)?.envKey;
    const candidates = [...new Set([...(specKey ? [specKey] : []), binding.key])];
    for (const candidate of candidates) {
      const row = index.get(keyId(candidate, windows));
      if (!row || row.secret === true || row.kind === "secret" || row.kind === "ref") continue;
      if (typeof row.value === "string" && row.value.length > 0) {
        out[binding.key] = row.value;
        break;
      }
    }
  }
  return out;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function shellEnvOf(ctx: Context): ShellEnvRegistryFace | undefined {
  const host = ctx as unknown as ShellEnvHostContext;
  try {
    const resolved = host.get?.("shellEnv", false);
    if (resolved && typeof resolved === "object") return resolved as ShellEnvRegistryFace;
  } catch {
    // Fall through to a direct property for older embeddings.
  }
  return host.shellEnv;
}

/**
 * Cached, event-refreshed contributor for the host managed shell environment.
 */
export class RuntimeShellEnvBridge {
  private readonly ctx: Context;
  private readonly options: ShellEnvBridgeOptions;
  private readonly platform: NodeJS.Platform;
  private readonly refreshTtlMs: number;
  private readonly now: () => number;
  private snapshot: Record<string, string> = {};
  private updatedAt: string | undefined;
  private lastRefreshAt = 0;
  private refreshing: Promise<void> | undefined;
  private disposed = false;
  private available = false;
  private registered = false;
  private reason: string | undefined;
  private lastError: string | undefined;
  private disposeRegistration: (() => void) | undefined;
  private readonly unsubscribers: Array<() => void> = [];

  constructor(ctx: Context, options: ShellEnvBridgeOptions) {
    this.ctx = ctx;
    this.options = options;
    this.platform = options.platform ?? process.platform;
    this.refreshTtlMs = Math.max(0, options.refreshTtlMs ?? 1_000);
    this.now = options.now ?? (() => Date.now());
  }

  /** Register the contributor and listeners; returns a disposer for the effect. */
  start(): () => void {
    if (this.disposed) return () => {};
    const service = shellEnvOf(this.ctx);
    if (!service || typeof service.register !== "function") {
      this.available = false;
      this.reason = "host_unavailable";
      return () => {};
    }
    this.available = true;
    try {
      const dispose = service.register({
        name: SHELL_ENV_CONTRIBUTOR,
        variables: RUNTIME_SHELL_ENV_DECLARATIONS,
        resolve: () => this.resolve(),
      });
      this.disposeRegistration = typeof dispose === "function" ? dispose : () => {};
      this.registered = true;
      this.reason = undefined;
    } catch (error) {
      this.registered = false;
      this.lastError = messageOf(error);
      this.reason = /already registered/u.test(this.lastError)
        ? "name_conflict"
        : /already owned/u.test(this.lastError)
          ? "key_conflict"
          : "registration_failed";
      return () => {};
    }
    this.subscribe();
    void this.refresh();
    return () => {
      this.disposed = true;
      for (const off of this.unsubscribers.splice(0)) {
        try {
          off();
        } catch {
          // The owning fiber may already have removed the listener.
        }
      }
      try {
        this.disposeRegistration?.();
      } catch {
        // Registration was already released by the host fiber.
      }
      this.disposeRegistration = undefined;
      this.registered = false;
    };
  }

  private subscribe(): void {
    const host = this.ctx as unknown as ShellEnvHostContext;
    if (typeof host.on !== "function") return;
    for (const event of [
      "env/changed",
      "runtime/activated",
      "runtime/installed",
      "runtime/removed",
      "runtime/removed-family",
      "runtime/path-settings",
    ]) {
      try {
        const off = host.on(event, () => {
          void this.refresh();
        });
        if (typeof off === "function") this.unsubscribers.push(off as () => void);
      } catch {
        // Older hosts may not accept this event name; lazy refresh still works.
      }
    }
  }

  /** Synchronous resolver called by `ctx.shellEnv.collect` per shell call. */
  resolve(): Record<string, string> {
    if (this.disposed || !this.options.isEnabled()) return {};
    if (this.now() - this.lastRefreshAt > this.refreshTtlMs) void this.refresh();
    const out: Record<string, string> = {};
    for (const binding of RUNTIME_SHELL_ENV) {
      const value = this.snapshot[binding.key];
      if (typeof value === "string" && value.length > 0) out[binding.key] = value;
    }
    return out;
  }

  /** Recompute the snapshot from the user scope; never rejects. */
  refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = Promise.resolve().then(async () => {
      try {
        const resolved = await this.options.core().resolve("user");
        const values = pickRuntimeShellEnv(
          resolved.values as Readonly<Record<string, RuntimeResolvedValue | undefined>>,
          (runtimeId) => {
            try {
              const spec = this.options.runtime().spec(runtimeId);
              return { envKey: typeof spec?.envKey === "string" ? spec.envKey : undefined };
            } catch {
              return undefined;
            }
          },
          this.platform,
        );
        if (this.disposed) return;
        this.snapshot = values;
        this.updatedAt = new Date().toISOString();
        this.lastError = undefined;
      } catch (error) {
        this.lastError = messageOf(error);
      } finally {
        this.lastRefreshAt = this.now();
        this.refreshing = undefined;
      }
    });
    return this.refreshing;
  }

  /** Current values-free status plus the active non-secret homes. */
  report(): ShellEnvReport {
    const enabled = this.options.isEnabled();
    const declared = RUNTIME_SHELL_ENV.map((binding) => {
      const value = this.snapshot[binding.key];
      return {
        key: binding.key,
        description: binding.description,
        ...(typeof value === "string" && value.length > 0 ? { value } : {}),
      };
    });
    return {
      available: this.available,
      registered: this.registered,
      enabled,
      contributor: SHELL_ENV_CONTRIBUTOR,
      namespace: "DSH_*",
      declared,
      values: enabled && this.registered ? { ...this.snapshot } : {},
      ...(this.updatedAt ? { updatedAt: this.updatedAt } : {}),
      ...(this.lastError ? { lastError: this.lastError } : {}),
      ...(this.reason ? { reason: this.reason } : {}),
      pathInjection: PATH_INJECTION_BOUNDARY,
    };
  }
}

/** Persist the `shellEnvContribution` switch through the host settings page. */
export function configureShellEnvContribution(
  ctx: Context,
  enabled: boolean,
): Promise<SettingsWriteResult> {
  return updateOwnVolatileSettings(ctx, { shellEnvContribution: enabled });
}

/** Build the bridge for one plugin mount. */
export function createShellEnvBridge(
  ctx: Context,
  options: ShellEnvBridgeOptions,
): RuntimeShellEnvBridge {
  return new RuntimeShellEnvBridge(ctx, options);
}
