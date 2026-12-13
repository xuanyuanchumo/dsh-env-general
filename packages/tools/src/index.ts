import type { Context } from "@deepseek-ai/cordis";
import type { ToolDefinition, ToolRunContext } from "@deepseek-ai/dsh-tools";
import Schema from "@deepseek-ai/schemastery";
import { runWithSession, configureSettings, liveConfig } from "dsh-env-core";
import { envTools } from "./env-tools.js";
import { runtimeTools } from "./runtime-tools.js";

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
}) as unknown as Schema<Config>;

/** Plugin name used in logs. */
export const name = "dsh-env-tools";

/** Wait for the tool registry and the services the tools call. */
export const inject = ["tools", "envCore", "envRuntime"];

/** Register the 43 model-facing tools. */
export function apply(ctx: Context, config: Config): void {
  configureSettings(ctx, "dsh-env-tools: settings page");
  const live = liveConfig(config);
  const bindSession = (definition: ToolDefinition): ToolDefinition => {
    const execute = definition.execute.bind(definition);
    return {
      ...definition,
      execute(args: unknown, exec: ToolRunContext) {
        const session = (exec as { agent?: { session?: unknown } }).agent?.session;
        return runWithSession(session && typeof session === "object" ? session : undefined, () =>
          execute(args, exec),
        );
      },
    };
  };
  const definitions = [...envTools(ctx, live), ...runtimeTools(ctx)].map(bindSession);
  ctx.effect(() => {
    const disposers = definitions.map((definition) => ctx.tools.register(definition));
    return () => {
      for (const dispose of disposers) dispose();
    };
  });
}
