import type { Context } from "@deepseek-ai/cordis";
import type { ToolDefinition, ToolRunContext } from "@deepseek-ai/dsh-tools";
import Schema from "@deepseek-ai/schemastery";
import {
  runWithSession,
  configureSettings,
  liveConfig,
  ErrorCode,
  isEnvError,
  type EnvService,
} from "dsh-env-core";
import type { EnvRuntimeService } from "dsh-env-runtime";
import { envTools } from "./env-tools.js";
import { runtimeTools } from "./runtime-tools.js";
import { createShellEnvBridge, type RuntimeShellEnvBridge } from "./shell-env.js";
import { attachTraceId, failureFields, traceIdForCall } from "./helpers.js";

/** Plugin configuration for the tool surface. */
export interface Config {
  dryRunByDefault: boolean;
  revealRequiresApproval: boolean;
  defaultScope: string;
  syncUserScope: boolean;
  /** Deprecated compatibility key; machine sync follows the panel opt-in. */
  allowSystemWrite: boolean;
  /** Warn when a vault secret has not been rotated for this many days (0 disables). */
  vaultMaxAgeDays: number;
  /** Contribute active runtime homes to host model shells as DSH_* facts. */
  shellEnvContribution: boolean;
}

/** Schemastery schema of {@link Config}. */
export const Config: Schema<Config> = Schema.object({
  dryRunByDefault: Schema.boolean()
    .default(true)
    .volatile()
    .description("Default tools to a preview unless the caller passes dryRun:false"),
  revealRequiresApproval: Schema.boolean()
    .default(true)
    .volatile()
    .description("Require approval before revealing secret values"),
  defaultScope: Schema.string()
    .default("project")
    .volatile()
    .description("Scope used when a tool call omits one"),
  syncUserScope: Schema.boolean()
    .default(true)
    .volatile()
    .description("Mirror user-scope changes into the OS environment"),
  allowSystemWrite: Schema.boolean().default(false),
  vaultMaxAgeDays: Schema.natural()
    .default(90)
    .volatile()
    .description("Warn when a vault secret is older than this many days (0 disables)"),
  shellEnvContribution: Schema.boolean()
    .default(true)
    .volatile()
    .description(
      "Expose active user-scope runtime homes to host model shells as managed DSH_* facts " +
        "(the host namespace allows DSH_* only; PATH is never injected)",
    ),
}) as unknown as Schema<Config>;

/** Plugin name used in logs. */
export const name = "dsh-env-tools";

/** Wait for the tool registry and the services the tools call. */
export const inject = ["tools", "envCore", "envRuntime"];

/** Register the 44 model-facing tools. */
export function apply(ctx: Context, config: Config): void {
  configureSettings(ctx, "dsh-env-tools: settings page");
  const live = liveConfig(config);
  const shellEnv: RuntimeShellEnvBridge = createShellEnvBridge(ctx, {
    core: () => liveCore(ctx),
    runtime: () => liveRuntime(ctx),
    isEnabled: () => live.shellEnvContribution !== false,
  });
  const bindSession = (definition: ToolDefinition): ToolDefinition => {
    const execute = definition.execute.bind(definition);
    return {
      ...definition,
      execute(args: unknown, exec: ToolRunContext) {
        const session = (exec as { agent?: { session?: unknown } }).agent?.session;
        const traceId = traceIdForCall(exec);
        return runWithSession(
          session && typeof session === "object" ? session : undefined,
          async () => {
            try {
              return await execute(args, exec);
            } catch (error) {
              const code = isEnvError(error)
                ? error.code
                : typeof (error as { code?: unknown } | null)?.code === "string"
                  ? String((error as { code: string }).code)
                  : ErrorCode.providerFailed;
              const message = error instanceof Error ? error.message : String(error);
              const fields = failureFields(args);
              try {
                const core = optionalCore(ctx);
                core?.recordFailure?.({
                  traceId,
                  source: "tool",
                  op: definition.name,
                  code,
                  message,
                  ...(fields.scope !== undefined ? { scope: fields.scope } : {}),
                  ...(fields.keys ? { keys: fields.keys } : {}),
                  level: code === ErrorCode.aborted ? "info" : "warn",
                });
              } catch {
                // Diagnostics must never mask the original tool failure.
              }
              throw attachTraceId(error, traceId);
            }
          },
        );
      },
    };
  };
  const definitions = [...envTools(ctx, live, shellEnv), ...runtimeTools(ctx)].map(bindSession);
  ctx.effect(() => {
    const disposers = [
      ...definitions.map((definition) => ctx.tools.register(definition)),
      shellEnv.start(),
    ];
    return () => {
      for (const dispose of disposers) dispose();
    };
  });
}

function optionalCore(ctx: Context): EnvService | undefined {
  const host = ctx as unknown as { get?: (name: string) => unknown; envCore?: unknown };
  return (host.envCore ?? host.get?.("envCore")) as EnvService | undefined;
}

function liveCore(ctx: Context): EnvService {
  const host = ctx as unknown as { get?: (name: string) => unknown; envCore?: unknown };
  const core = host.envCore ?? host.get?.("envCore");
  if (!core) throw new Error("envCore service is not available");
  return core as EnvService;
}

function liveRuntime(ctx: Context): EnvRuntimeService {
  const host = ctx as unknown as { get?: (name: string) => unknown; envRuntime?: unknown };
  const runtime = host.envRuntime ?? host.get?.("envRuntime");
  if (!runtime) throw new Error("envRuntime service is not available");
  return runtime as EnvRuntimeService;
}
