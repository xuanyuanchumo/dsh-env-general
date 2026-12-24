import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import {
  EnvError,
  ErrorCode,
  describeLaunchEnvironment,
  diffScopeWithOs,
  keyId,
  toDotenv,
  validateKey,
} from "dsh-env-core";
import { ADAPTER_COMMAND_ENV_KEYS } from "dsh-env-runtime";
import { isSecretName, mergeDomains } from "dsh-env-system";
import { OUT, asJson, coreOf, renderJson } from "./helpers.js";
import {
  PATH_INJECTION_BOUNDARY,
  configureShellEnvContribution,
  type RuntimeShellEnvBridge,
} from "./shell-env.js";
import { approveReveal, resolveVaultRef } from "./vault.js";
import {
  applyPlan,
  auditReveal,
  defaultOsDomains,
  dryRunParam,
  fallbackTerminalReport,
  findOsValue,
  hasControlChars,
  importCaseConflict,
  normalizeOsDomains,
  osValueUnresolved,
  readDomainRows,
  readScopeParam,
  revealedSecretKeys,
  shellEnvUnavailableReport,
  systemOf,
  type EnvToolOptions,
} from "./env-tool-support.js";

export function envCoreTools(
  ctx: Context,
  options: EnvToolOptions,
  shellEnv?: RuntimeShellEnvBridge,
): ToolDefinition[] {
  return [
    defineTool({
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
    }),

    defineTool({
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
    }),

    defineTool({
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
          description:
            "Mark every imported value as a secret. Required when a key looks sensitive.",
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
              throw new EnvError(
                ErrorCode.valueInvalid,
                "extraUserDirs must be an array of strings",
              );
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
    }),

    defineTool({
      name: "env_terminal",
      description:
        "Inspect and configure the host terminal integration. action=read (default) returns detected " +
        "local shells, startup-file metadata (never variable values), sampling state, the managed " +
        "DSH_* runtime-home contributor, why PATH cannot be injected, and read-only launch " +
        "environment provenance (source layer and file path for DSH_HOME, PATH and DSH_ENV_*_BIN; " +
        "values are never returned). action=sample runs one fixed shell sample only when sampling " +
        "is enabled and returns counts only. action=configure toggles samplingEnabled, samplingMode " +
        "or shellEnvContribution through host settings when available.",
      parameters: {
        action: {
          type: "string",
          description: "read (default), sample, or configure.",
        },
        samplingEnabled: {
          type: "boolean",
          description: "configure: enable or disable fixed-command shell sampling.",
        },
        samplingMode: {
          type: "string",
          description: "configure: clean (skip rc files) or login (run login startup files).",
        },
        shellEnvContribution: {
          type: "boolean",
          description: "configure: expose managed runtime homes to model shells as DSH_* facts.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const action = args.action ?? "read";
        if (action !== "read" && action !== "sample" && action !== "configure") {
          throw new EnvError(
            ErrorCode.valueInvalid,
            `unknown action ${JSON.stringify(String(action))}; use read, sample or configure`,
          );
        }
        const system = systemOf(ctx);
        if (action === "configure") {
          const wantsSampling =
            typeof args.samplingEnabled === "boolean" || args.samplingMode !== undefined;
          const wantsContribution = typeof args.shellEnvContribution === "boolean";
          if (!wantsSampling && !wantsContribution) {
            throw new EnvError(
              ErrorCode.valueInvalid,
              "configure needs shellEnvContribution, samplingEnabled or samplingMode",
            );
          }
          if (
            args.samplingMode !== undefined &&
            args.samplingMode !== "clean" &&
            args.samplingMode !== "login"
          ) {
            throw new EnvError(
              ErrorCode.valueInvalid,
              `unknown samplingMode ${JSON.stringify(String(args.samplingMode))}; use clean or login`,
            );
          }
          const results: Array<{
            field: string;
            updated: boolean;
            namespace?: string;
            reason?: string;
            message?: string;
            conflict?: boolean;
          }> = [];
          if (wantsSampling) {
            if (!system?.configureSampling) {
              results.push({
                field: "sampling",
                updated: false,
                reason: "host_service_unavailable",
              });
            } else {
              const row = await system.configureSampling({
                ...(typeof args.samplingEnabled === "boolean"
                  ? { enabled: args.samplingEnabled }
                  : {}),
                ...(args.samplingMode === "clean" || args.samplingMode === "login"
                  ? { mode: args.samplingMode }
                  : {}),
              });
              results.push({
                field: "sampling",
                updated: row.updated,
                ...(row.namespace !== undefined ? { namespace: row.namespace } : {}),
                ...(row.reason !== undefined ? { reason: row.reason } : {}),
                ...(row.message !== undefined ? { message: row.message } : {}),
                ...(row.conflict !== undefined ? { conflict: row.conflict } : {}),
              });
            }
          }
          if (wantsContribution) {
            if (!shellEnv) {
              results.push({
                field: "shellEnvContribution",
                updated: false,
                reason: "host_service_unavailable",
              });
            } else {
              const row = await configureShellEnvContribution(
                ctx,
                args.shellEnvContribution === true,
              );
              results.push({
                field: "shellEnvContribution",
                updated: row.updated,
                ...(row.namespace !== undefined ? { namespace: row.namespace } : {}),
                ...(row.reason !== undefined ? { reason: row.reason } : {}),
                ...(row.message !== undefined ? { message: row.message } : {}),
                ...(row.conflict !== undefined ? { conflict: row.conflict } : {}),
              });
              await shellEnv.refresh();
            }
          }
          const updated = results.some((row) => row.updated);
          const terminal = system?.terminalInfo
            ? await system.terminalInfo()
            : fallbackTerminalReport(system);
          return asJson({
            action: "configure",
            updated,
            results,
            sampling: terminal.sampling,
            shellEnv:
              shellEnv?.report() ??
              shellEnvUnavailableReport(options.shellEnvContribution !== false),
          });
        }
        if (action === "sample") {
          if (!system?.sampleTerminal) {
            throw new EnvError(
              ErrorCode.providerFailed,
              "the host does not expose terminal sampling",
            );
          }
          const summary = await system.sampleTerminal();
          return asJson({
            action: "sample",
            ...summary,
            hint: summary.sampled
              ? "Raw sampled values are not returned; only counts and PATH segment metadata leave the operation."
              : "Shell sampling is disabled; enable samplingEnabled with action=configure first.",
          });
        }
        if (shellEnv) await shellEnv.refresh();
        const terminal = system?.terminalInfo
          ? await system.terminalInfo()
          : fallbackTerminalReport(system);
        return asJson({
          action: "read",
          terminal,
          hostShell: {
            shellEnv:
              shellEnv?.report() ??
              shellEnvUnavailableReport(options.shellEnvContribution !== false),
            pathInjection: PATH_INJECTION_BOUNDARY,
            launchEnvironment: describeLaunchEnvironment(ctx, [
              "DSH_HOME",
              "PATH",
              ...ADAPTER_COMMAND_ENV_KEYS,
            ]),
          },
        });
      },
    }),
  ];
}
