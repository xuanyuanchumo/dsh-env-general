import type { Context } from "@deepseek-ai/cordis";
import type { ToolDefinition, ToolRunContext } from "@deepseek-ai/dsh-tools";
import Schema from "@deepseek-ai/schemastery";
import { runWithSession } from "dsh-env-core";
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
  dryRunByDefault: Schema.boolean().default(true),
  revealRequiresApproval: Schema.boolean().default(true),
  defaultScope: Schema.string().default("project"),
  syncUserScope: Schema.boolean().default(true),
  allowSystemWrite: Schema.boolean().default(false),
  vaultMaxAgeDays: Schema.natural().default(90),
});

/** Plugin name used in logs. */
export const name = "dsh-env-tools";

/** Wait for the tool registry and the services the tools call. */
export const inject = ["tools", "envCore", "envRuntime"];

/** Register the 43 model-facing tools. */
export function apply(ctx: Context, config: Config): void {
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
  const definitions = [
    ...envTools(ctx, {
      dryRunByDefault: config.dryRunByDefault,
      revealRequiresApproval: config.revealRequiresApproval,
      defaultScope: config.defaultScope,
      syncUserScope: config.syncUserScope,
      allowSystemWrite: config.allowSystemWrite,
      vaultMaxAgeDays: config.vaultMaxAgeDays,
    }),
    ...runtimeTools(ctx),
  ].map(bindSession);
  ctx.effect(() => {
    const disposers = definitions.map((definition) => ctx.tools.register(definition));
    return () => {
      for (const dispose of disposers) dispose();
    };
  });
}
