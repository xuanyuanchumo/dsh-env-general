// R43: standalone tool definition split from env-core-tools.ts.
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { OUT, asJson, coreOf, renderJson } from "./helpers.js";
import { approveReveal } from "./vault.js";
import {
  auditReveal,
  readScopeParam,
  revealedSecretKeys,
  type EnvToolOptions,
} from "./env-tool-support.js";

export function envListTool(ctx: Context, options: EnvToolOptions): ToolDefinition {
  return defineTool({
    name: "env_list",
    description:
      "List entries owned by one environment scope, with secrets masked by default. Revealed clear-text secrets are recorded in the audit journal by key name.",
    parameters: {
      scope: readScopeParam,
      prefix: { type: "string", description: "Only keys that start with this prefix." },
      limit: { type: "integer", description: "Maximum rows to return, default 200." },
      reveal: { type: "boolean", description: "Show secret values in clear text." },
      confirmReveal: {
        type: "boolean",
        description: "Second confirmation required when the plugin protects secret reveal.",
      },
    },
    output: { schema: OUT, render: renderJson },
    async execute(args, exec) {
      const core = coreOf(ctx);
      const scope = args.scope ?? options.defaultScope;
      const approved =
        args.reveal !== true ||
        (await approveReveal(
          ctx,
          exec,
          {
            revealRequiresApproval: options.revealRequiresApproval,
            confirmReveal: args.confirmReveal,
          },
          "env_list",
          `reveal secrets in ${scope}`,
        ));
      const revealed = args.reveal === true && approved;
      const data = await core.list(scope, {
        prefix: args.prefix,
        limit: args.limit,
        reveal: revealed,
      });
      const warnings = revealed
        ? await auditReveal(core, scope, revealedSecretKeys(data.entries), "tool:env_list")
        : [];
      return asJson(warnings.length > 0 ? { ...data, warnings } : data);
    },
  });
}
