import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import {
  EnvError,
  ErrorCode,
  createEntry,
  defaultDataDir,
  formatEnvExport,
  type Diagnostic,
  type EnvEntry,
  type EnvFileFormat,
  type ScopeId,
  type SetOptions,
} from "dsh-env-core";
import { type EnvRuntimeService } from "dsh-env-runtime";
import { presentEnvCall } from "./present.js";
import { OUT, asJson, coreOf, renderJson } from "./helpers.js";
import { approveReveal, resolveVaultRef } from "./vault.js";
import {
  applyPlan,
  auditReveal,
  dryRunParam,
  journalCsv,
  parseBundleChanges,
  scopeParam,
  type EnvToolOptions,
} from "./env-tool-support.js";

export function envAuditTools(ctx: Context, options: EnvToolOptions): ToolDefinition[] {
  return [
    defineTool({
      name: "env_diagnose",
      description:
        "Report shadowed keys, case collisions, PATH duplicates, missing paths, runtime PATH " +
        "version conflicts (C_ver), engine health and recent failure/diagnostic summaries. With " +
        "fix=true, stage a plan that removes case duplicates and dangling PATH segments.",
      parameters: {
        scope: { type: "string", description: "Scope to inspect. Omit to check every scope." },
        fix: {
          type: "boolean",
          description: "Stage a reversible repair plan for the given scope.",
        },
        runtime: {
          type: "boolean",
          description:
            "Include runtime PATH conflicts from the runtime probe. Defaults to true; set false " +
            "to keep diagnostics purely scope-local.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const diagnostics = await core.diagnose(args.scope);
        let runtimeView: { conflicts: unknown[]; warnings: string[] } | undefined;
        if (args.runtime !== false) {
          const runtime = (ctx as { envRuntime?: EnvRuntimeService }).envRuntime;
          if (runtime) {
            try {
              const probe = await runtime.pathProbe({
                scope: args.scope ?? "user",
                verify: false,
              });
              const conflicts = probe.conflicts.filter((row) => row.code === "C_ver");
              const scope = (args.scope ?? "user") as ScopeId;
              const extra: Diagnostic[] = conflicts.map((row) => ({
                code: "C_ver",
                severity: "warning",
                scope,
                key: "PATH",
                message: `${row.runtimeId}: ${row.message}`,
                fix: row.autoFixable
                  ? `runtime_use_path ${row.runtimeId} to put the newest copy first`
                  : `review the ${row.runtimeId} segments in runtime_path`,
              }));
              diagnostics.push(...extra);
              runtimeView = { conflicts: probe.conflicts, warnings: probe.warnings };
            } catch (error) {
              runtimeView = { conflicts: [], warnings: [(error as Error).message] };
            }
          }
        }
        const repair = args.fix && args.scope ? await core.fixIssues(args.scope) : undefined;
        // Older cores (or a caller-supplied double) may not expose the probe;
        // the diagnose payload must still answer without it.
        let host: unknown;
        try {
          host =
            typeof (core as { hostContract?: unknown }).hostContract === "function"
              ? (core as { hostContract: () => unknown }).hostContract()
              : undefined;
        } catch {
          host = undefined;
        }
        // Health and bounded diagnostic/failure rings are optional capabilities
        // so older cores or test doubles keep answering with the base payload.
        let health: unknown;
        let failures: unknown;
        let logs: unknown;
        try {
          const capability = core as unknown as {
            healthSnapshot?: () => unknown;
            recentFailures?: (limit: number) => unknown;
            recentDiagnostics?: (limit: number) => unknown;
          };
          health =
            typeof capability.healthSnapshot === "function"
              ? capability.healthSnapshot()
              : undefined;
          failures =
            typeof capability.recentFailures === "function"
              ? capability.recentFailures(10)
              : undefined;
          logs =
            typeof capability.recentDiagnostics === "function"
              ? capability.recentDiagnostics(10)
              : undefined;
        } catch {
          // Diagnostic projections never block the core diagnose result.
        }
        return asJson({
          diagnostics,
          runtime: runtimeView,
          host,
          health,
          failures,
          logs,
          plan: repair?.plan
            ? { planId: repair.plan.id, diff: repair.plan.diff, actions: repair.actions }
            : repair
              ? { actions: repair.actions }
              : undefined,
        });
      },
    }),

    defineTool({
      name: "env_journal",
      description:
        "List recent audit records with the keys and masked diff of each committed change. " +
        "Use offset to page older records; export writes the complete filtered trail.",
      parameters: {
        scope: { type: "string", description: "Only records of this scope." },
        op: {
          type: "string",
          description: "Filter by operation: apply, rollback, external, reveal.",
        },
        limit: { type: "integer", description: "Maximum rows per page, default 50, max 500." },
        offset: {
          type: "integer",
          description: "Skip this many newest matching records, default 0.",
        },
        format: { type: "string", description: "json (default) or csv." },
        export: {
          type: "boolean",
          description:
            "Write the complete filtered audit trail to a JSON or CSV file in the data directory; " +
            "offset is ignored for exports.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const journal = await core.journal({
          scope: args.scope,
          op: args.op,
          limit: args.limit,
          offset: args.offset,
          all: args.export === true,
        });
        const format = args.format === "csv" ? "csv" : "json";
        if (args.export !== true) {
          return asJson(
            format === "csv"
              ? {
                  ...journal,
                  format,
                  csv: journalCsv(journal.records as unknown as Record<string, unknown>[]),
                }
              : { ...journal, format },
          );
        }
        const dir = join(core.config.dataDir ?? defaultDataDir(), "audit");
        await mkdir(dir, { recursive: true });
        const extension = format === "csv" ? "csv" : "json";
        const file = join(
          dir,
          `audit-${(args.scope ?? "all").replace(/[^a-z0-9_-]/gi, "_")}-${Date.now()}.${extension}`,
        );
        const content =
          format === "csv"
            ? journalCsv(journal.records as unknown as Record<string, unknown>[])
            : JSON.stringify(
                {
                  exportedAt: new Date().toISOString(),
                  scope: args.scope ?? "all",
                  summary: journal.summary,
                  records: journal.records,
                },
                null,
                2,
              );
        await writeFile(file, content, { mode: 0o600 });
        return asJson({ ...journal, format, path: file });
      },
    }),

    defineTool({
      name: "env_export",
      presentCall: (args) => presentEnvCall("env_export", args),
      description:
        "Export a resolved scope as json, dotenv or yaml. Secrets are masked unless explicitly included.",
      parameters: {
        scope: scopeParam,
        format: {
          type: "string",
          description: "json (default), dotenv or yaml.",
        },
        includeSecrets: { type: "boolean", description: "Write secret values in clear text." },
        confirmReveal: {
          type: "boolean",
          description:
            "Second confirmation for clear-text secrets, used when the host has no approval service.",
        },
        inline: {
          type: "boolean",
          description: "Return the document text instead of writing only to disk.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args, exec) {
        const core = coreOf(ctx);
        const format = (args.format ?? "json") as EnvFileFormat;
        if (!["json", "dotenv", "yaml"].includes(format)) {
          throw new EnvError(ErrorCode.valueInvalid, `unsupported export format: ${args.format}`);
        }
        const wantsSecrets = args.includeSecrets === true;
        // Clear-text export is the same disclosure as env_list/env_get reveal.
        // Without this gate a model call could bypass the reveal approval by
        // exporting to a file or inline text.
        const approved =
          wantsSecrets &&
          (await approveReveal(
            ctx,
            exec,
            {
              revealRequiresApproval: options.revealRequiresApproval,
              confirmReveal: args.confirmReveal,
            },
            "env_export",
            `export secrets from ${args.scope}`,
          ));
        const includeSecrets = wantsSecrets && approved;
        const data = await core.export(args.scope, includeSecrets);
        const warnings: string[] = [];
        if (wantsSecrets && !approved) {
          warnings.push(
            "secret export was not approved; values stay masked. Approve the prompt or pass confirmReveal.",
          );
        }
        if (includeSecrets) {
          for (const [key, ref] of Object.entries(data.refs)) {
            const resolved = await resolveVaultRef(ctx, ref);
            if (resolved) data.values[key] = resolved.value;
            else {
              data.values[key] = `@${ref}`;
              warnings.push(`${key}: vault reference ${ref} is not configured`);
            }
          }
          warnings.push(
            ...(await auditReveal(core, args.scope, data.secretKeys, "tool:env_export")),
          );
        }
        const text = formatEnvExport(data.values, format);
        const inline = args.inline === true;
        let file: string | undefined;
        if (!inline) {
          const dir = join(core.config.dataDir ?? defaultDataDir(), "exports");
          await mkdir(dir, { recursive: true });
          const extension = format === "json" ? "json" : format === "yaml" ? "yaml" : "env";
          file = join(
            dir,
            `${args.scope.replace(/[^a-z0-9_-]/gi, "_")}-${Date.now()}.${extension}`,
          );
          await writeFile(file, text, { mode: 0o600 });
        }
        return asJson({
          ...(file ? { path: file } : {}),
          format,
          scopes: data.scopes,
          redacted: data.redacted,
          ...(wantsSecrets ? { approved } : {}),
          keys: Object.keys(data.values).length,
          ...(warnings.length > 0 ? { warnings } : {}),
          ...(inline ? { content: text } : {}),
        });
      },
    }),
    defineTool({
      name: "env_bundle",
      presentCall: (args) => presentEnvCall("env_bundle", args),
      description:
        "Apply one atomic change bundle: every key lands in a single plan/revision. " +
        "Use strategy=mask for tombstones; returns a plan when dryRun is true.",
      parameters: {
        scope: scopeParam,
        changes: {
          type: "array",
          description: "Bundle rows: {key,value?,kind?,strategy?,priority?}.",
          required: true,
          items: {
            type: "object",
            additionalProperties: true,
            properties: {
              key: { type: "string", required: true },
              value: { type: "string" },
              kind: { type: "string", description: "string, path, secret or ref." },
              strategy: { type: "string", description: "replace, prepend, append or mask." },
              priority: { type: "integer" },
            },
          },
        },
        dryRun: dryRunParam,
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const rows = parseBundleChanges(args.changes);
        const ops = rows.map((row) => {
          const key = row.key as string;
          if (row.strategy === "mask") {
            return {
              op: "set" as const,
              entry: createEntry(key, "", {
                kind: row.kind as EnvEntry["kind"],
                strategy: "mask",
                priority: row.priority as number | undefined,
                actor: "tool:env_bundle",
              }),
            };
          }
          return {
            op: "set" as const,
            entry: createEntry(key, row.value ?? "", {
              kind: row.kind as EnvEntry["kind"],
              strategy: row.strategy as SetOptions["strategy"],
              priority: row.priority as number | undefined,
              actor: "tool:env_bundle",
            }),
          };
        });
        const plan = await core.planOps(args.scope, ops, "tool:env_bundle");
        const dryRun = args.dryRun ?? options.dryRunByDefault;
        if (dryRun) {
          return asJson({
            planId: plan.id,
            scope: plan.scope,
            baseRevision: plan.baseRevision,
            diff: plan.diff,
            expiresAt: plan.expiresAt,
          });
        }
        return asJson(await applyPlan(ctx, core, plan.id, "tool:env_bundle", options));
      },
    }),
  ];
}
