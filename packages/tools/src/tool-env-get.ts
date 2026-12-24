// R43: standalone tool definition split from env-core-tools.ts.
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { OUT, asJson, coreOf, renderJson } from "./helpers.js";
import { approveReveal, resolveVaultRef } from "./vault.js";
import { auditReveal, readScopeParam, type EnvToolOptions } from "./env-tool-support.js";

export function envGetTool(ctx: Context, options: EnvToolOptions): ToolDefinition {
  return defineTool({
    name: "env_get",
    description:
      "Read one resolved environment value with its provenance chain and one row per layer " +
      "showing value, strategy, priority and whether it wins, is shadowed, composes PATH or is masked. " +
      "A clear-text secret reveal is recorded in the audit journal by key name.",
    parameters: {
      key: { type: "string", description: "Variable name.", required: true },
      scope: readScopeParam,
      reveal: { type: "boolean", description: "Show a secret value in clear text." },
      confirmReveal: {
        type: "boolean",
        description: "Second confirmation required when the plugin protects secret reveal.",
      },
    },
    output: { schema: OUT, render: renderJson },
    async execute(args, exec) {
      const core = coreOf(ctx);
      const scope = args.scope ?? options.defaultScope;
      const wantsReveal = args.reveal === true;
      const approved =
        wantsReveal &&
        (await approveReveal(
          ctx,
          exec,
          {
            revealRequiresApproval: options.revealRequiresApproval,
            confirmReveal: args.confirmReveal,
          },
          "env_get",
          `reveal ${args.key}`,
        ));
      if (wantsReveal && !approved) {
        const value = await core.get(args.key, scope, { reveal: false });
        return asJson({
          ...value,
          hint: "Secret reveal was not approved. Use the approval prompt or confirmReveal.",
        });
      }
      const value = await core.get(args.key, scope, { reveal: wantsReveal });
      const revealed = wantsReveal && value.masked === false;
      if (value.kind === "ref" && wantsReveal) {
        const ref = value.value;
        if (!ref) return asJson({ ...value, secret: true, masked: true });
        const resolved = await resolveVaultRef(ctx, ref);
        if (!resolved) {
          return asJson({
            ...value,
            value: undefined,
            secret: true,
            masked: true,
            ref,
            warning: `vault reference ${ref} is not configured`,
          });
        }
        const warnings = await auditReveal(core, scope, [args.key], "tool:env_get");
        return asJson({
          ...value,
          value: resolved.value,
          secret: true,
          masked: false,
          ref,
          source: resolved.source,
          ...(warnings.length > 0 ? { warnings } : {}),
        });
      }
      const warnings = revealed ? await auditReveal(core, scope, [args.key], "tool:env_get") : [];
      return asJson(warnings.length > 0 ? { ...value, warnings } : value);
    },
  });
}
