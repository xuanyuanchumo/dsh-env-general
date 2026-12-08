import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { defaultDataDir, keyId, type SetOptions } from "dsh-env-core";
import { syncUserScope, type ScopeChange, type SystemTarget } from "dsh-env-system";
import { OUT, asJson, coreOf, renderJson } from "./helpers.js";

/** Behaviour switches shared by the env tools. */
export interface EnvToolOptions {
  dryRunByDefault: boolean;
  revealRequiresApproval: boolean;
  defaultScope: string;
  /** Mirror user-scope changes into the OS environment. */
  syncUserScope: boolean;
}

function systemOf(ctx: Context): SystemTarget | undefined {
  return (ctx as unknown as { get?: (name: string) => SystemTarget | undefined }).get?.(
    "envSystem",
  );
}

async function syncScope(
  ctx: Context,
  core: ReturnType<typeof coreOf>,
  scope: string,
  keys: readonly string[],
): Promise<Awaited<ReturnType<typeof syncUserScope>>> {
  const system = systemOf(ctx);
  if (!system) return undefined;
  const raw = await core.rawEntries(scope);
  const byKey = new Map(Object.values(raw).map((entry) => [keyId(entry.key), entry]));
  const changes: ScopeChange[] = keys.map((key) => {
    const entry = byKey.get(keyId(key));
    return entry ? { key: entry.key, value: entry.value } : { key };
  });
  return syncUserScope(system, scope, changes);
}

async function applyPlan(
  ctx: Context,
  core: ReturnType<typeof coreOf>,
  planId: string,
  actor: string,
  sync: boolean,
): Promise<Record<string, unknown>> {
  const plan = await core.getPlan(planId);
  const result = await core.apply(planId, actor);
  const mirror = sync
    ? await syncScope(
        ctx,
        core,
        plan.scope,
        plan.diff.map((row) => row.key),
      )
    : undefined;
  return mirror ? { ...result, system: mirror } : { ...result };
}

const scopeParam = {
  type: "string" as const,
  description: "Scope id: sys, user, dshGlobal, profile, session or project.",
  required: true as const,
};

const dryRunParam = {
  type: "boolean" as const,
  description: "Stage a plan without writing (default depends on plugin config).",
};

/** Build the nine env_* tools. */
export function envTools(ctx: Context, options: EnvToolOptions): ToolDefinition[] {
  return [
    defineTool({
      name: "env_list",
      description: "List entries owned by one environment scope, with secrets masked by default.",
      parameters: {
        scope: scopeParam,
        prefix: { type: "string", description: "Only keys that start with this prefix." },
        limit: { type: "integer", description: "Maximum rows to return, default 200." },
        reveal: { type: "boolean", description: "Show secret values in clear text." },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const reveal = args.reveal === true && !options.revealRequiresApproval;
        return asJson(
          await core.list(args.scope, { prefix: args.prefix, limit: args.limit, reveal }),
        );
      },
    }),

    defineTool({
      name: "env_get",
      description: "Read one resolved environment value with its provenance chain.",
      parameters: {
        key: { type: "string", description: "Variable name.", required: true },
        scope: scopeParam,
        reveal: { type: "boolean", description: "Show a secret value in clear text." },
        confirmReveal: {
          type: "boolean",
          description: "Second confirmation required when the plugin protects secret reveal.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const blocked =
          args.reveal === true && options.revealRequiresApproval && args.confirmReveal !== true;
        const value = await core.get(args.key, args.scope, {
          reveal: args.reveal === true && !blocked,
        });
        return asJson({
          ...value,
          ...(blocked ? { hint: "Repeat with confirmReveal=true to reveal this secret." } : {}),
        });
      },
    }),

    defineTool({
      name: "env_set",
      description:
        "Set one environment variable. Returns a plan by default; apply it with env_apply.",
      parameters: {
        scope: scopeParam,
        key: { type: "string", description: "Variable name.", required: true },
        value: { type: "string", description: "Variable value.", required: true },
        strategy: {
          type: "string",
          description: "replace, prepend or append (PATH only for the latter two).",
        },
        priority: { type: "integer", description: "Higher priority wins inside one scope." },
        secret: { type: "boolean", description: "Mark the value as a secret." },
        dryRun: dryRunParam,
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const setOptions: SetOptions = {
          strategy: args.strategy as SetOptions["strategy"],
          priority: args.priority,
          kind: args.secret === true ? "secret" : undefined,
          actor: "tool:env_set",
        };
        const plan = await core.planSet(args.scope, args.key, args.value, setOptions);
        const dryRun = args.dryRun ?? options.dryRunByDefault;
        if (dryRun)
          return asJson({
            planId: plan.id,
            scope: plan.scope,
            baseRevision: plan.baseRevision,
            diff: plan.diff,
            expiresAt: plan.expiresAt,
          });
        return asJson(await applyPlan(ctx, core, plan.id, "tool:env_set", options.syncUserScope));
      },
    }),

    defineTool({
      name: "env_unset",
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
        return asJson(await applyPlan(ctx, core, plan.id, "tool:env_unset", options.syncUserScope));
      },
    }),

    defineTool({
      name: "env_diff",
      description:
        "Preview the diff of a patch without writing anything. Use null to remove a key.",
      parameters: {
        scope: scopeParam,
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
        const patch = Object.fromEntries(
          Object.entries(args.patch as Record<string, unknown>).map(([key, value]) => [
            key,
            value === null ? null : String(value),
          ]),
        );
        const diff = await core.preview(args.scope, patch);
        return asJson({ scope: args.scope, diff, changed: diff.length });
      },
    }),

    defineTool({
      name: "env_apply",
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
        return asJson(
          await applyPlan(ctx, core, args.planId, "tool:env_apply", options.syncUserScope),
        );
      },
    }),

    defineTool({
      name: "env_rollback",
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
              keys: Object.keys(snapshot.entries).length,
            })),
          });
        }
        const result = await core.rollback(args.snapshotRef);
        const mirror = options.syncUserScope
          ? await syncScope(
              ctx,
              core,
              result.scope,
              result.diff.filter((row) => row.action !== "unchanged").map((row) => row.key),
            )
          : undefined;
        return asJson(mirror ? { ...result, system: mirror } : result);
      },
    }),

    defineTool({
      name: "env_diagnose",
      description: "Report shadowed keys, case collisions, PATH duplicates and missing paths.",
      parameters: {
        scope: { type: "string", description: "Scope to inspect. Omit to check every scope." },
        fix: {
          type: "boolean",
          description: "Stage a PATH de-duplication plan when duplicates exist.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const diagnostics = await core.diagnose(args.scope);
        const plan = args.fix && args.scope ? await core.fixPath(args.scope) : undefined;
        return asJson({
          diagnostics,
          plan: plan ? { planId: plan.id, diff: plan.diff } : undefined,
        });
      },
    }),

    defineTool({
      name: "env_export",
      description:
        "Export a resolved scope to a JSON file, masking secrets unless explicitly included.",
      parameters: {
        scope: scopeParam,
        includeSecrets: { type: "boolean", description: "Write secret values in clear text." },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const data = await core.export(args.scope, args.includeSecrets === true);
        const dir = join(core.config.dataDir ?? defaultDataDir(), "exports");
        await mkdir(dir, { recursive: true });
        const file = join(dir, `${args.scope.replace(/[^a-z0-9_-]/gi, "_")}-${Date.now()}.json`);
        await writeFile(file, JSON.stringify(data, null, 2), { mode: 0o600 });
        return asJson({
          path: file,
          scopes: data.scopes,
          redacted: data.redacted,
          keys: Object.keys(data.values).length,
        });
      },
    }),
  ];
}
