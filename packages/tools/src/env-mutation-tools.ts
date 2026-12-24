import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { EnvError, ErrorCode, isPathKey, type SetOptions } from "dsh-env-core";
import { presentEnvCall } from "./present.js";
import { mergeScopePath } from "dsh-env-system";
import { OUT, asJson, coreOf, renderJson } from "./helpers.js";
import {
  applyPlan,
  dryRunParam,
  findOsValue,
  readScopeParam,
  scopeParam,
  syncEnabled,
  syncScope,
  systemOf,
  type EnvToolOptions,
} from "./env-tool-support.js";

export function envMutationTools(ctx: Context, options: EnvToolOptions): ToolDefinition[] {
  return [
    defineTool({
      name: "env_set",
      presentCall: (args) => presentEnvCall("env_set", args),
      description:
        "Set one environment variable. Returns a plan by default; apply it with env_apply. " +
        "strategy=mask hides every weaker definition of the key.",
      parameters: {
        scope: scopeParam,
        key: { type: "string", description: "Variable name.", required: true },
        value: {
          type: "string",
          description: "Variable value. Leave empty when strategy is mask.",
          required: true,
        },
        strategy: {
          type: "string",
          description:
            "replace, prepend, append or mask. prepend/append apply to PATH; mask hides lower layers.",
        },
        priority: { type: "integer", description: "Higher priority wins inside one scope." },
        secret: { type: "boolean", description: "Mark the value as a secret." },
        dryRun: dryRunParam,
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const windows = process.platform === "win32";
        const scopeKind = args.scope.split(":", 1)[0];
        let strategy = args.strategy as SetOptions["strategy"];
        let value = args.value;
        if (
          isPathKey(args.key, windows) &&
          (scopeKind === "user" || scopeKind === "sys") &&
          (await syncEnabled(ctx, args.scope, options))
        ) {
          const system = systemOf(ctx);
          if (system) {
            const requested = strategy ?? "replace";
            if (requested === "mask") {
              throw new EnvError(
                ErrorCode.strategyInvalid,
                "PATH cannot be masked in an OS-synced scope; use replace, prepend, or append",
              );
            }
            if (requested === "prepend" || requested === "append") {
              const caps = system.capabilities?.();
              const osWindows = (caps?.platform ?? process.platform) === "win32";
              const values = await system.read(scopeKind);
              const merged = mergeScopePath({
                current: findOsValue(values, args.key, osWindows),
                value: args.value,
                strategy: requested,
                windows: osWindows,
              });
              if (merged.value === undefined) {
                throw new EnvError(ErrorCode.valueInvalid, merged.warning ?? "PATH value is empty");
              }
              value = merged.value;
              strategy = "replace";
            } else {
              // Explicit replace stays whole-value, but the OS mirror opts in
              // to shrinking only for this user-confirmed plan.
              strategy = "replace";
            }
          }
        }
        const setOptions: SetOptions = {
          strategy,
          priority: args.priority,
          kind: args.secret === true ? "secret" : undefined,
          actor: "tool:env_set",
        };
        const plan = await core.planSet(args.scope, args.key, value, setOptions);
        const dryRun = args.dryRun ?? options.dryRunByDefault;
        if (dryRun)
          return asJson({
            planId: plan.id,
            scope: plan.scope,
            baseRevision: plan.baseRevision,
            diff: plan.diff,
            expiresAt: plan.expiresAt,
          });
        return asJson(await applyPlan(ctx, core, plan.id, "tool:env_set", options));
      },
    }),

    defineTool({
      name: "env_import",
      presentCall: (args) => presentEnvCall("env_import", args),
      description:
        "Parse a .env document and stage every KEY=VALUE record as one plan. " +
        "Supports comments, export prefixes and quoted values; values are never executed.",
      parameters: {
        scope: scopeParam,
        content: {
          type: "string",
          description: "Raw .env document text.",
          required: true,
        },
        secret: {
          type: "boolean",
          description: "Mark every imported value as a secret (masked in output).",
        },
        dryRun: dryRunParam,
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const imported = await core.importEnv(args.scope, args.content, {
          kind: args.secret === true ? "secret" : undefined,
          actor: "tool:env_import",
        });
        const dryRun = args.dryRun ?? options.dryRunByDefault;
        const planRow = {
          planId: imported.plan.id,
          scope: imported.plan.scope,
          baseRevision: imported.plan.baseRevision,
          diff: imported.plan.diff,
          expiresAt: imported.plan.expiresAt,
          count: imported.count,
          keys: imported.keys,
        };
        if (dryRun) return asJson(planRow);
        return asJson(await applyPlan(ctx, core, imported.plan.id, "tool:env_import", options));
      },
    }),

    defineTool({
      name: "env_unset",
      presentCall: (args) => presentEnvCall("env_unset", args),
      description: "Remove environment variables. Returns a plan by default.",
      parameters: {
        scope: scopeParam,
        keys: {
          type: "array",
          items: { type: "string" },
          description: "Variable names to remove.",
          required: true,
        },
        dryRun: dryRunParam,
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const plan = await core.planUnset(args.scope, args.keys, "tool:env_unset");
        const dryRun = args.dryRun ?? options.dryRunByDefault;
        if (dryRun)
          return asJson({
            planId: plan.id,
            scope: plan.scope,
            baseRevision: plan.baseRevision,
            diff: plan.diff,
            expiresAt: plan.expiresAt,
          });
        return asJson(await applyPlan(ctx, core, plan.id, "tool:env_unset", options));
      },
    }),

    defineTool({
      name: "env_diff",
      description:
        "Preview the diff of a patch without writing anything. Use null to remove a key.",
      parameters: {
        scope: readScopeParam,
        patch: {
          type: "object",
          additionalProperties: true,
          description: "Map of variable name to new value, or null to remove it.",
          required: true,
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const scope = args.scope ?? options.defaultScope;
        const patch = Object.fromEntries(
          Object.entries(args.patch as Record<string, unknown>).map(([key, value]) => [
            key,
            value === null ? null : String(value),
          ]),
        );
        const diff = await core.preview(scope, patch);
        return asJson({ scope, diff, changed: diff.length });
      },
    }),

    defineTool({
      name: "env_apply",
      presentCall: (args) => presentEnvCall("env_apply", args),
      description: "Apply a staged plan by id.",
      parameters: {
        planId: {
          type: "string",
          description: "Plan id returned by env_set or env_unset.",
          required: true,
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        return asJson(await applyPlan(ctx, core, args.planId, "tool:env_apply", options));
      },
    }),

    defineTool({
      name: "env_rollback",
      presentCall: (args) => presentEnvCall("env_rollback", args),
      description: "Restore a scope snapshot, or list available snapshots when no ref is given.",
      parameters: {
        snapshotRef: { type: "string", description: "Snapshot reference. Omit to list snapshots." },
        scope: { type: "string", description: "Filter snapshots by scope when listing." },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        if (!args.snapshotRef) {
          const snapshots = await core.snapshots(args.scope);
          return asJson({
            snapshots: snapshots.map((snapshot) => ({
              ref: snapshot.ref,
              scope: snapshot.scope,
              revision: snapshot.revision,
              createdAt: snapshot.createdAt,
              keys:
                snapshot.keyCount ?? (snapshot.entries ? Object.keys(snapshot.entries).length : 0),
            })),
          });
        }
        const result = await core.rollback(args.snapshotRef);
        const mirror = (await syncEnabled(ctx, result.scope, options))
          ? await syncScope(
              ctx,
              core,
              result.scope,
              result.diff
                .filter((row) => row.action !== "unchanged" && row.action !== "remove")
                .map((row) => row.key),
              options,
              result.diff.filter((row) => row.action === "remove").map((row) => row.key),
              { allowPathShrink: true },
            )
          : undefined;
        return asJson(mirror ? { ...result, system: mirror } : result);
      },
    }),
  ];
}
