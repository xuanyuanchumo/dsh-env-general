// R43: standalone tool definition split from env-core-tools.ts.
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { EnvError, ErrorCode, diffScopeWithOs, keyId, toDotenv, validateKey } from "dsh-env-core";
import { isSecretName, mergeDomains } from "dsh-env-system";
import { OUT, asJson, coreOf, renderJson } from "./helpers.js";
import { approveReveal } from "./vault.js";
import {
  applyPlan,
  auditReveal,
  defaultOsDomains,
  dryRunParam,
  findOsValue,
  hasControlChars,
  importCaseConflict,
  normalizeOsDomains,
  osValueUnresolved,
  readDomainRows,
  systemOf,
  type EnvToolOptions,
} from "./env-tool-support.js";

export function envOsTool(ctx: Context, options: EnvToolOptions): ToolDefinition {
  return defineTool({
    name: "env_os",
    description:
      "Read the operating-system environment domains (process, user, sys, volatile, shell) without " +
      "writing, compare them with one plugin scope, and stage a plan that imports selected OS values. " +
      "The safety action reports the write guard's protected keys and a values-free PATH risk scan; " +
      "extraUserDirs adds caller-supplied user-writable roots for that scan. " +
      "The snapshots action lists retained encrypted pre-write OS snapshots (values-free metadata); " +
      "restore previews or applies one snapshot back through the guard, scope lock and a pre-restore " +
      "snapshot; pass dryRun=true to preview the set/unset keys without writing. " +
      "Volatile and shell domains are read-only; import writes through the normal plan/apply path.",
    parameters: {
      action: {
        type: "string",
        description:
          "read (default) compares domains with a scope; import stages a plan; safety reports the write guard and PATH risk; snapshots lists retained OS snapshots; restore previews or applies one snapshot revision back to the OS (dryRun=true previews).",
      },
      scope: {
        type: "string",
        description:
          "Plugin scope to compare or import into; default user. For snapshots: omit for all, or user/sys. For restore: the OS scope (user or sys), default user.",
      },
      domains: {
        type: "array",
        items: { type: "string" },
        description:
          "Domains to read: process, user, sys, volatile, shell. Defaults follow the " +
          "host capabilities: user+sys+volatile+shell on Windows, user+shell elsewhere.",
      },
      refresh: {
        type: "boolean",
        description:
          "Read the OS now instead of reusing the 30-second inventory cache. " +
          "Best effort on hosts that expose only domains().",
      },
      keys: {
        type: "array",
        items: { type: "string" },
        description: "Keys to import. Defaults to keys that exist only in the OS.",
      },
      secret: {
        type: "boolean",
        description: "Mark every imported value as a secret. Required when a key looks sensitive.",
      },
      reveal: { type: "boolean", description: "Show values that are masked by default." },
      confirmReveal: {
        type: "boolean",
        description: "Second confirmation required when the plugin protects secret reveal.",
      },
      dryRun: dryRunParam,
      revision: {
        type: "number",
        description:
          "Positive snapshot revision for the restore action (see action=snapshots). Required by restore.",
      },
      extraUserDirs: {
        type: "array",
        items: { type: "string" },
        description:
          "Additional user-writable roots checked by action=safety (combined with configured roots and environment roots).",
      },
    },
    output: { schema: OUT, render: renderJson },
    async execute(args, exec) {
      const core = coreOf(ctx);
      const action = args.action ?? "read";
      if (
        action !== "read" &&
        action !== "import" &&
        action !== "safety" &&
        action !== "snapshots" &&
        action !== "restore"
      ) {
        throw new EnvError(
          ErrorCode.valueInvalid,
          `unknown action ${JSON.stringify(String(action))}; use read, import, safety, snapshots, or restore`,
        );
      }
      if (action === "safety") {
        const system = systemOf(ctx);
        if (!system?.safetyReport) {
          throw new EnvError(
            ErrorCode.providerFailed,
            "the host does not expose the environment write guard",
          );
        }
        const rawUserDirs = args.extraUserDirs;
        if (rawUserDirs !== undefined) {
          if (
            !Array.isArray(rawUserDirs) ||
            !rawUserDirs.every((item): item is string => typeof item === "string")
          ) {
            throw new EnvError(ErrorCode.valueInvalid, "extraUserDirs must be an array of strings");
          }
          return asJson(await system.safetyReport({ extraUserDirs: rawUserDirs }));
        }
        return asJson(await system.safetyReport());
      }
      if (action === "snapshots") {
        const system = systemOf(ctx);
        if (!system?.osSnapshots) {
          throw new EnvError(
            ErrorCode.providerFailed,
            "the host does not expose OS snapshot storage",
          );
        }
        const rawScope = args.scope;
        if (rawScope !== undefined && rawScope !== "user" && rawScope !== "sys") {
          throw new EnvError(
            ErrorCode.valueInvalid,
            `snapshots supports only the user or sys OS scope, got ${JSON.stringify(String(rawScope))}`,
          );
        }
        return asJson({ snapshots: await system.osSnapshots(rawScope) });
      }
      if (action === "restore") {
        const system = systemOf(ctx);
        if (!system?.restoreOsSnapshot) {
          throw new EnvError(
            ErrorCode.providerFailed,
            "the host does not expose OS snapshot restore",
          );
        }
        const rawScope = args.scope ?? "user";
        if (rawScope !== "user" && rawScope !== "sys") {
          throw new EnvError(
            ErrorCode.valueInvalid,
            `restore supports only the user or sys OS scope, got ${JSON.stringify(String(rawScope))}`,
          );
        }
        const revision = args.revision;
        if (typeof revision !== "number" || !Number.isInteger(revision) || revision <= 0) {
          throw new EnvError(
            ErrorCode.valueInvalid,
            "restore requires a positive integer revision from action=snapshots",
          );
        }
        const result =
          args.dryRun === true
            ? await system.restoreOsSnapshot(rawScope, revision, { dryRun: true })
            : await system.restoreOsSnapshot(rawScope, revision);
        return asJson(result);
      }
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
          "env_os",
          "reveal operating-system environment values",
        ));
      const requested = normalizeOsDomains(args.domains, defaultOsDomains(ctx));
      if (!requested.ok) {
        throw new EnvError(ErrorCode.valueInvalid, requested.message);
      }
      const scope = args.scope ?? "user";
      const read = await readDomainRows(ctx, requested.domains, {
        force: args.refresh === true,
      });
      if (!read) {
        throw new EnvError(
          ErrorCode.providerFailed,
          "the host does not expose an environment-domain reader",
        );
      }
      const windows = read.platform === "win32";
      // mergeDomains applies the platform precedence, so registry order from
      // the host cannot let the machine value shadow the user value.
      const merged = mergeDomains(read.rows, windows);
      const entries = await core.rawEntries(scope);
      const diff = diffScopeWithOs(entries, merged, { windows });

      if (action === "import") {
        const selected: string[] = args.keys?.length
          ? args.keys.map((key) => validateKey(key))
          : diff.rows.filter((row) => row.status === "os-only").map((row) => row.key);
        if (selected.length === 0) {
          throw new EnvError(
            ErrorCode.valueInvalid,
            "nothing to import: pass keys, or the OS holds keys absent from the scope",
          );
        }
        const values: Record<string, string> = {};
        const skipped: string[] = [];
        // Windows treats variable names case-insensitively, so importing both
        // `PATH` and `Path` (or shadowing a differently-cased scope entry)
        // would silently overwrite one of them.
        const existing = new Map(
          Object.keys(entries).map((key) => [key.toLowerCase(), key] as const),
        );
        const seen = new Map<string, string>();
        const unresolved: string[] = read.rows.flatMap((row) =>
          row.available ? (row.unresolved ?? []) : [],
        );
        for (const key of selected) {
          const lower = key.toLowerCase();
          const twin = seen.get(lower);
          const clash = existing.get(lower);
          const conflict = importCaseConflict(windows, key, twin, clash);
          if (conflict) {
            skipped.push(conflict);
            continue;
          }
          seen.set(lower, key);
          const value = findOsValue(merged, key, windows);
          if (value === undefined) {
            skipped.push(`${key}: 系统域没有该变量`);
            continue;
          }
          if (hasControlChars(value)) {
            skipped.push(`${key}: 值包含控制字符，不能写入单行环境`);
            continue;
          }
          if (osValueUnresolved(unresolved, key, windows)) {
            skipped.push(`${key}: 值仍是 shell 表达式，未展开前不能导入`);
            continue;
          }
          values[key] = value;
        }
        const keys = Object.keys(values);
        if (keys.length === 0) {
          throw new EnvError(
            ErrorCode.valueInvalid,
            `no importable values (${skipped.join("; ")})`,
          );
        }
        const sensitive = keys.filter((key) => isSecretName(key));
        if (sensitive.length > 0 && args.secret !== true) {
          throw new EnvError(
            ErrorCode.valueInvalid,
            `keys look sensitive (${sensitive.join(", ")}); pass secret=true to store them masked`,
          );
        }
        const imported = await core.importEnv(scope, toDotenv(values), {
          kind: args.secret === true ? "secret" : undefined,
          actor: "tool:env_os",
        });
        const planRow = {
          planId: imported.plan.id,
          scope: imported.plan.scope,
          baseRevision: imported.plan.baseRevision,
          diff: imported.plan.diff,
          expiresAt: imported.plan.expiresAt,
          count: imported.count,
          keys: imported.keys,
          skipped,
        };
        const dryRun = args.dryRun ?? options.dryRunByDefault;
        if (dryRun) return asJson(planRow);
        return asJson(await applyPlan(ctx, core, imported.plan.id, "tool:env_os", options));
      }

      const showValues = wantsReveal && approved;
      const rows = diff.rows.map((row) => {
        // Same policy as env_list: only credential-looking names and stored
        // secrets are masked unless reveal was approved.
        const pluginMasked =
          !showValues && (row.pluginKind === "secret" || row.pluginKind === "ref");
        const osMasked = !showValues && isSecretName(row.key);
        const sources = read.rows
          .filter(
            (domain) =>
              domain.available &&
              Object.keys(domain.values).some(
                (name) => keyId(name, windows) === keyId(row.key, windows),
              ),
          )
          .map((domain) => domain.id);
        return {
          key: row.key,
          status: row.status,
          plugin:
            row.pluginValue === undefined
              ? undefined
              : {
                  value: pluginMasked ? "****" : row.pluginValue,
                  masked: pluginMasked,
                  kind: row.pluginKind,
                  strategy: row.pluginStrategy,
                },
          os:
            row.osValue === undefined
              ? undefined
              : {
                  value: osMasked ? "****" : row.osValue,
                  masked: osMasked,
                  domains: sources,
                },
        };
      });
      const auditKeys: string[] = [];
      for (const row of rows) {
        const secretPlugin =
          row.plugin !== undefined &&
          row.plugin.masked === false &&
          (row.plugin.kind === "secret" || row.plugin.kind === "ref");
        const secretOs = row.os !== undefined && row.os.masked === false && isSecretName(row.key);
        if (secretPlugin || secretOs) auditKeys.push(row.key);
      }
      const warnings = showValues ? await auditReveal(core, scope, auditKeys, "tool:env_os") : [];
      return asJson({
        platform: read.platform,
        scope,
        domains: read.rows.map((domain) => ({
          id: domain.id,
          available: domain.available,
          reason: domain.reason,
          writable: domain.writable,
          count: Object.keys(domain.values).length,
          source: domain.source,
          unresolved: domain.unresolved?.length ?? 0,
        })),
        rows,
        summary: diff.summary,
        osDuplicates: diff.osDuplicates,
        reveal: showValues,
        ...(read.scan ? { scan: read.scan } : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
        hint:
          wantsReveal && !approved
            ? "Reveal was not approved; values stay masked."
            : "Import os-only keys with action=import, or pass keys explicitly.",
      });
    },
  });
}
