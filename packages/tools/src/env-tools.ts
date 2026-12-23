import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import {
  EnvError,
  ErrorCode,
  createEntry,
  defaultDataDir,
  describeLaunchEnvironment,
  diffScopeWithOs,
  formatEnvExport,
  isPathKey,
  keyId,
  toDotenv,
  validateKey,
  type Diagnostic,
  type EnvEntry,
  type EnvFileFormat,
  type EntryView,
  type EnvService,
  type ScopeId,
  type SetOptions,
} from "dsh-env-core";
import { ADAPTER_COMMAND_ENV_KEYS, type EnvRuntimeService } from "dsh-env-runtime";
import { presentEnvCall } from "./present.js";
import {
  OS_DOMAINS,
  isSecretName,
  mergeDomains,
  mergeScopePath,
  readOsDomains,
  syncSystemScope,
  type OsDomain,
  type OsDomainRead,
  type ScopeChange,
  type SystemTarget,
  type TerminalReportView,
} from "dsh-env-system";
import { OUT, asJson, coreOf, renderJson } from "./helpers.js";
import {
  PATH_INJECTION_BOUNDARY,
  RUNTIME_SHELL_ENV,
  SHELL_ENV_CONTRIBUTOR,
  configureShellEnvContribution,
  type RuntimeShellEnvBridge,
  type ShellEnvReport,
} from "./shell-env.js";
import {
  approveReveal,
  credentialsOf,
  materializeEntries,
  removeVaultRef,
  resolveVaultRef,
  storeVaultRef,
  vaultRef,
  vaultRotation,
} from "./vault.js";

/** Behaviour switches shared by the env tools. */
export interface EnvToolOptions {
  dryRunByDefault: boolean;
  revealRequiresApproval: boolean;
  defaultScope: string;
  /** Mirror user-scope changes into the OS environment. */
  syncUserScope: boolean;
  /**
   * Deprecated compatibility key. Machine-scope sync now follows the panel
   * opt-in exposed by the core service; this value is accepted but ignored.
   */
  allowSystemWrite?: boolean;
  /** Rotation warning threshold in days; 0 disables the hint. */
  vaultMaxAgeDays?: number;
  /** Contribute managed runtime homes to the host model shell as DSH_* facts. */
  shellEnvContribution?: boolean;
}

/** Values-free status used when the host has no ctx.shellEnv service. */
export function shellEnvUnavailableReport(enabled: boolean): ShellEnvReport {
  return {
    available: false,
    registered: false,
    enabled,
    contributor: SHELL_ENV_CONTRIBUTOR,
    namespace: "DSH_*",
    declared: RUNTIME_SHELL_ENV.map((row) => ({ key: row.key, description: row.description })),
    values: {},
    reason: "host_unavailable",
    pathInjection: PATH_INJECTION_BOUNDARY,
  };
}

function fallbackTerminalReport(system: SystemTarget | undefined): TerminalReportView {
  const capability = system?.capabilities?.();
  const platform = capability?.platform ?? process.platform;
  return {
    platform,
    shells: [],
    profiles: [],
    sampling: { enabled: false, mode: "clean", capable: false },
    capabilities: {
      platform,
      reads: capability?.reads ?? [],
      writes: capability?.writes ?? [],
    },
    profileWritable: platform !== "win32",
    error: "terminal_service_unavailable",
  };
}

function systemOf(ctx: Context): SystemTarget | undefined {
  return (ctx as unknown as { get?: (name: string) => SystemTarget | undefined }).get?.(
    "envSystem",
  );
}

/** Domains to read when the caller names none: follow the host's own contract. */
function defaultOsDomains(ctx: Context): OsDomain[] {
  const reads = systemOf(ctx)?.capabilities?.().reads ?? [];
  const picked = reads.filter((id): id is OsDomain =>
    (OS_DOMAINS as readonly string[]).includes(id),
  );
  if (picked.length > 0) return picked;
  return process.platform === "win32" ? ["user", "sys", "volatile", "shell"] : ["user", "shell"];
}

/** Secret-classed keys whose clear text is visible in a revealed list row. */
export function revealedSecretKeys(entries: readonly EntryView[]): string[] {
  return entries
    .filter((entry) => entry.masked !== true && (entry.kind === "secret" || entry.kind === "ref"))
    .map((entry) => entry.key);
}

/**
 * Append a reveal audit row without failing a read the user already approved.
 *
 * The values are the caller's business; this only records which keys left the
 * plugin. A session scope or a failed save is surfaced as a warning so the
 * caller can tell "revealed and audited" from "revealed, trail incomplete".
 */
export async function auditReveal(
  core: EnvService,
  scope: string,
  keys: readonly string[] | undefined,
  actor: string,
): Promise<string[]> {
  if (!keys || keys.length === 0) return [];
  try {
    const result = await core.recordReveal(scope, keys, actor);
    if (result.recorded || result.reason === "session") return [];
    return [`reveal audit not persisted (${result.reason ?? "unknown"})`];
  } catch (error) {
    return [`reveal audit failed: ${(error as Error).message}`];
  }
}

/**
 * Windows variable names are case-insensitive: importing two spellings of the
 * same key, or a spelling that already exists in the scope, would overwrite
 * one of them. POSIX keeps them distinct. Extracted so both branches stay
 * testable on either host platform.
 */
export function importCaseConflict(
  windows: boolean,
  key: string,
  twin: string | undefined,
  clash: string | undefined,
): string | undefined {
  if (!windows) return undefined;
  if (twin) return `${key}: 与 ${twin} 大小写重复，导入会互相覆盖`;
  if (clash && clash !== key) return `${key}: 作用域已有 ${clash}，Windows 下视为同一变量`;
  return undefined;
}

/**
 * True when the OS value for `key` is still an unresolved shell expression.
 * Windows variable names are case-insensitive: a shell profile may report
 * `Path` unresolved while the caller imports `PATH`. Extracted so the Windows
 * branch stays testable from either host platform.
 */
export function osValueUnresolved(
  unresolved: readonly string[],
  key: string,
  windows: boolean,
): boolean {
  const wanted = keyId(key, windows);
  return unresolved.some((name) => keyId(name, windows) === wanted);
}

function normalizeOsDomains(
  input: readonly string[] | undefined,
  fallback: readonly OsDomain[],
): { ok: true; domains: OsDomain[] } | { ok: false; message: string } {
  if (!input || input.length === 0) return { ok: true, domains: [...fallback] };
  const domains: OsDomain[] = [];
  for (const item of input) {
    const id = item.trim() as OsDomain;
    if (!OS_DOMAINS.includes(id)) {
      return {
        ok: false,
        message: `unknown domain ${item}; expected one of ${OS_DOMAINS.join(", ")}`,
      };
    }
    if (!domains.includes(id)) domains.push(id);
  }
  return { ok: true, domains };
}

async function readDomainRows(
  ctx: Context,
  domains: readonly OsDomain[],
  options: { force?: boolean } = {},
): Promise<{ rows: OsDomainRead[]; platform: NodeJS.Platform; scan?: unknown } | undefined> {
  const system = systemOf(ctx);
  if (system?.inventory && options.force === true) {
    try {
      const inventory = await system.inventory(domains, { force: true, trigger: "refresh" });
      const scan =
        inventory.scan ??
        (system.scanStatus ? await system.scanStatus(domains).catch(() => undefined) : undefined);
      return {
        rows: inventory.domains as OsDomainRead[],
        platform: process.platform,
        ...(scan ? { scan } : {}),
      };
    } catch {
      // A provider may expose inventory() but reject a forced read (for
      // example, a transient registry error). Drop its cache and use the
      // ordinary domain path below; a second failure is surfaced there.
      if (!system.domains) system.invalidate?.();
    }
  }
  if (system?.domains) {
    // Older providers expose domains() without inventory(); invalidating is the
    // best available way to make an explicit refresh see the current OS state.
    if (options.force === true) system.invalidate?.();
    const rows = (await system.domains(domains)) as OsDomainRead[];
    const scan = system.scanStatus
      ? await system.scanStatus(domains).catch(() => undefined)
      : undefined;
    return { rows, platform: process.platform, ...(scan ? { scan } : {}) };
  }
  if (system) {
    // Older hosts expose only read(); fall back to the standalone readers.
    return {
      rows: await readOsDomains(domains, { platform: process.platform }),
      platform: process.platform,
    };
  }
  return undefined;
}

/** True when a value cannot be stored as a single-line environment entry. */
function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function findOsValue(
  values: Record<string, string>,
  key: string,
  windows: boolean,
): string | undefined {
  if (Object.hasOwn(values, key)) return values[key];
  if (!windows) return undefined;
  const wanted = keyId(key, true);
  const match = Object.keys(values).find((name) => keyId(name, true) === wanted);
  return match === undefined ? undefined : values[match];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function syncEnabled(ctx: Context, scope: string, options: EnvToolOptions): Promise<boolean> {
  const kind = scope.split(":", 1)[0];
  if (kind === "sys") {
    const core = coreOf(ctx);
    return core.machineWriteAllowed() === true;
  }
  return kind === "user" && options.syncUserScope;
}

async function syncScope(
  ctx: Context,
  core: ReturnType<typeof coreOf>,
  scope: string,
  keys: readonly string[],
  options: EnvToolOptions,
  removals: readonly string[] = [],
  syncOptions: { allowPathShrink?: boolean } = {},
): Promise<Awaited<ReturnType<typeof syncSystemScope>> | undefined> {
  if (!(await syncEnabled(ctx, scope, options))) return undefined;
  const system = systemOf(ctx);
  if (!system) return undefined;
  const raw = await core.rawEntries(scope);
  const byKey = new Map(Object.values(raw).map((entry) => [keyId(entry.key), entry]));
  const { values, warnings } = await materializeEntries(ctx, raw, keys);
  const windows = process.platform === "win32";
  const changes: ScopeChange[] = [
    ...keys.flatMap((key) => {
      const value = values.get(key);
      if (value === undefined) return [];
      const entry = byKey.get(keyId(key));
      const strategy =
        entry?.strategy === "prepend" || entry?.strategy === "append" || entry?.strategy === "mask"
          ? entry.strategy
          : "replace";
      return [
        {
          key,
          value,
          strategy,
          ...(isPathKey(key, windows) &&
          strategy === "replace" &&
          syncOptions.allowPathShrink === true
            ? { allowPathShrink: true }
            : {}),
        } satisfies ScopeChange,
      ];
    }),
    ...removals.map((key) => ({ key })),
  ];
  const result = await syncSystemScope(system, scope, changes);
  return result && warnings.length > 0 ? { ...result, warnings } : result;
}

async function previousVaultValue(ctx: Context, ref: string): Promise<string | undefined> {
  const credentials = credentialsOf(ctx);
  if (!credentials) return undefined;
  try {
    return (await credentials.resolve(ref as never))?.value;
  } catch {
    return undefined;
  }
}

async function stateUsesRef(
  core: ReturnType<typeof coreOf>,
  scope: string,
  key: string,
  ref: string,
): Promise<boolean | undefined> {
  try {
    const raw = await core.rawEntries(scope);
    const entry = Object.values(raw).find((row) => keyId(row.key) === keyId(key));
    return entry?.kind === "ref" && entry.value === ref;
  } catch {
    return undefined;
  }
}

type VaultCompensation = "restored" | "cleared" | "kept-current" | "kept";

async function compensateVaultWrite(
  ctx: Context,
  core: ReturnType<typeof coreOf>,
  scope: string,
  key: string,
  ref: string,
  previous: string | undefined,
  applyError: unknown,
): Promise<VaultCompensation> {
  const credentials = credentialsOf(ctx);
  if (!credentials) return "kept";

  if (previous !== undefined) {
    try {
      await credentials.set(ref as never, previous);
      return "restored";
    } catch (error) {
      const referenced = await stateUsesRef(core, scope, key, ref);
      if (referenced === true) return "kept-current";
      throw new EnvError(
        ErrorCode.providerFailed,
        `apply failed (${messageOf(applyError)}); the previous vault value could not be restored: ${messageOf(error)}`,
        { cause: error },
      );
    }
  }

  const referenced = await stateUsesRef(core, scope, key, ref);
  // If the state is unknown, keep the secret: a dangling reference is worse than
  // an orphaned value. If the state still points at the ref, it needs the secret.
  if (referenced === true) return "kept-current";
  if (referenced === undefined) return "kept";

  try {
    await credentials.unset(ref as never);
    return "cleared";
  } catch (error) {
    throw new EnvError(
      ErrorCode.providerFailed,
      `apply failed (${messageOf(applyError)}); the staged vault value could not be removed: ${messageOf(error)}`,
      { cause: error },
    );
  }
}

async function storeVaultForPlan(
  ctx: Context,
  core: ReturnType<typeof coreOf>,
  planId: string,
  ref: string,
  value: string,
): Promise<void> {
  try {
    await storeVaultRef(ctx, ref, value);
  } catch (error) {
    try {
      await core.discardPlan(planId);
    } catch (cleanupError) {
      throw new EnvError(
        ErrorCode.stateInconsistent,
        `${messageOf(error)}; staged plan ${planId} could not be discarded: ${messageOf(cleanupError)}`,
        { cause: error },
      );
    }
    const code = error instanceof EnvError ? error.code : ErrorCode.providerFailed;
    throw new EnvError(code, messageOf(error), { cause: error });
  }
}

async function applyVaultPlan(
  ctx: Context,
  core: ReturnType<typeof coreOf>,
  planId: string,
  scope: string,
  key: string,
  ref: string,
  actor: string,
  options: EnvToolOptions,
  previous: string | undefined,
): Promise<Record<string, unknown>> {
  try {
    return await applyPlan(ctx, core, planId, actor, options);
  } catch (error) {
    const outcome = await compensateVaultWrite(ctx, core, scope, key, ref, previous, error);
    const note = {
      restored: "previous vault value was restored",
      cleared: "staged vault value was removed",
      "kept-current": "the new vault value was kept because its reference remains configured",
      kept: "vault value was kept because the current reference state is uncertain",
    }[outcome];
    const code = error instanceof EnvError ? error.code : ErrorCode.providerFailed;
    throw new EnvError(code, `${messageOf(error)}; ${note}`, { cause: error });
  }
}

async function applyPlan(
  ctx: Context,
  core: ReturnType<typeof coreOf>,
  planId: string,
  actor: string,
  options: EnvToolOptions,
): Promise<Record<string, unknown>> {
  const plan = await core.getPlan(planId);
  const result = await core.apply(planId, actor);
  const keys = plan.diff.filter((row) => row.action !== "remove").map((row) => row.key);
  const removals = plan.diff.filter((row) => row.action === "remove").map((row) => row.key);
  try {
    const mirror = await syncScope(ctx, core, plan.scope, keys, options, removals, {
      allowPathShrink: true,
    });
    return mirror ? { ...result, system: mirror } : { ...result };
  } catch (error) {
    // The core commit happens before the OS mirror so the mirror can materialize
    // the new values. If the mirror fails, restore the pre-plan snapshot instead
    // of leaving plugin state ahead of the operating system.
    if (!result.snapshotRef) throw error;
    try {
      await core.rollback(result.snapshotRef, "tool:auto-rollback");
    } catch (rollbackError) {
      throw new EnvError(
        ErrorCode.stateInconsistent,
        `system mirror failed and the plugin snapshot could not be restored: ${messageOf(rollbackError)}`,
        { cause: error },
      );
    }
    const code = error instanceof EnvError ? error.code : ErrorCode.providerFailed;
    throw new EnvError(code, `${messageOf(error)}; plugin state was restored`, { cause: error });
  }
}

const scopeParam = {
  type: "string" as const,
  description: "Scope id: sys, user, dshGlobal, profile, session or project.",
  required: true as const,
};

/**
 * Read tools accept an omitted scope and fall back to the plugin's
 * `defaultScope`. Write tools keep the scope required so a missing field can
 * never land a variable in an unexpected layer.
 */
const readScopeParam = {
  type: "string" as const,
  description:
    "Scope id: sys, user, dshGlobal, profile, session or project. Defaults to the plugin defaultScope.",
};

function csvCell(value: unknown): string {
  const text = value === undefined || value === null ? "" : String(value);
  return /[",\n\r]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function journalCsv(records: readonly Record<string, unknown>[]): string {
  const columns = [
    "seq",
    "ts",
    "op",
    "scope",
    "actor",
    "result",
    "before",
    "after",
    "keys",
    "warnings",
  ];
  const lines = [columns.join(",")];
  for (const record of records) {
    lines.push(
      columns
        .map((column) => {
          const value = record[column];
          if (Array.isArray(value)) return csvCell(value.join(" "));
          return csvCell(value);
        })
        .join(","),
    );
  }
  return `${lines.join("\n")}\n`;
}

const dryRunParam = {
  type: "boolean" as const,
  description: "Stage a plan without writing (default depends on plugin config).",
};

/** One validated env_bundle row; extra fields stay unknown for service validation. */
export interface BundleChangeRow {
  key: string;
  value?: string;
  kind?: unknown;
  strategy?: unknown;
  priority?: unknown;
  [field: string]: unknown;
}

/**
 * Defensively validate env_bundle rows. The public tool schema rejects bad
 * shapes first with INVALID_ARGS; this guard keeps direct/internal callers on
 * the same E_VALUE_INVALID contract before any core state is touched.
 */
export function parseBundleChanges(raw: unknown): BundleChangeRow[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new EnvError(ErrorCode.valueInvalid, "changes must contain at least one row");
  }
  return raw.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `changes[${index}] must be an object with a string key`,
      );
    }
    const row = entry as Record<string, unknown>;
    if (typeof row.key !== "string") {
      throw new EnvError(ErrorCode.valueInvalid, `changes[${index}].key must be a string`);
    }
    if (row.value !== undefined && typeof row.value !== "string") {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `changes[${index}].value must be a string when provided`,
      );
    }
    return row as BundleChangeRow;
  });
}

/** Build the nineteen env_* tools. */
export function envTools(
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

    defineTool({
      name: "env_project",
      description:
        "Bind, list or resolve project scopes by directory. A working directory matches " +
        "the deepest project root; globs (`**`, `*`, `?`) are relative to that root. " +
        "`discover` reads the nearest .dshenv.toml; `preview` reports the bind target and " +
        "the [env] diff without changing state; `activate` binds it, copies `[env]` entries " +
        "and starts watching the marker; `deactivate` clears the active binding without deleting " +
        "the project scope; `remove` deletes a project scope and its entries (requires force when " +
        "entries exist, and refuses while the project is active); `watch`/`unwatch` manage that " +
        "watcher explicitly.",
      parameters: {
        action: {
          type: "string",
          description:
            "bind, list, match, discover, preview, activate, deactivate, remove, watch, unwatch or current.",
          required: true,
        },
        name: { type: "string", description: "Project scope name (without the project: prefix)." },
        origin: { type: "string", description: "Absolute project directory." },
        globs: {
          type: "array",
          items: { type: "string" },
          description: "Relative directory globs, e.g. packages/**.",
        },
        cwd: {
          type: "string",
          description: "Working directory to resolve for match/discover/activate.",
        },
        file: { type: "string", description: "Marker file name, default .dshenv.toml." },
        apply: {
          type: "boolean",
          description:
            "For activate/watch, commit the parsed [env] entries and re-apply on marker changes. Defaults to true.",
        },
        force: {
          type: "boolean",
          description:
            "For remove, also delete the project's variables. Without it a non-empty project is refused.",
        },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        if (args.action === "current") {
          return asJson(await core.currentProject());
        }
        if (args.action === "discover") {
          const cwd = args.cwd || process.cwd();
          const file = await core.discoverProject(cwd, args.file);
          return asJson({ cwd, file: file ?? null });
        }
        if (args.action === "preview") {
          const cwd = args.cwd || process.cwd();
          return asJson(await core.previewProjectActivation(cwd, { fileName: args.file }));
        }
        if (args.action === "activate") {
          const cwd = args.cwd || process.cwd();
          return asJson(
            await core.activateProject(cwd, {
              fileName: args.file,
              apply: args.apply !== false,
            }),
          );
        }
        if (args.action === "watch") {
          const cwd = args.cwd || process.cwd();
          return asJson(
            await core.watchProject(cwd, {
              fileName: args.file,
              apply: args.apply !== false,
            }),
          );
        }
        if (args.action === "deactivate") {
          const removed = await core.deactivateProject();
          return asJson({ removed, current: await core.currentProject() });
        }
        if (args.action === "unwatch") {
          const cwd = args.cwd || process.cwd();
          return asJson(await core.unwatchProject(cwd));
        }
        if (args.action === "remove") {
          if (!args.name) {
            throw new EnvError(ErrorCode.valueInvalid, "name is required for remove");
          }
          return asJson(await core.removeProject(args.name, { force: args.force === true }));
        }
        if (args.action === "bind") {
          if (!args.name || !args.origin) {
            throw new EnvError(ErrorCode.valueInvalid, "name and origin are required for bind");
          }
          const node = await core.bindProject(args.name, args.origin, args.globs ?? []);
          return asJson({ project: node });
        }
        if (args.action === "list") {
          return asJson({ projects: await core.projects() });
        }
        if (args.action === "match") {
          if (!args.cwd) throw new EnvError(ErrorCode.valueInvalid, "cwd is required for match");
          const node = await core.projectFor(args.cwd);
          return asJson({ cwd: args.cwd, project: node ?? null, scope: node?.id ?? null });
        }
        throw new EnvError(ErrorCode.valueInvalid, `unknown project action: ${args.action}`);
      },
    }),

    defineTool({
      name: "env_vault_set",
      presentCall: (args) => presentEnvCall("env_vault_set", args),
      description:
        "Store a secret in the host credential vault and reference it by a stable refId. " +
        "The vault value never enters plugin state; only the refId is planned. " +
        "Writing an existing ref rotates the secret in place.",
      parameters: {
        scope: scopeParam,
        key: { type: "string", description: "Variable name.", required: true },
        value: { type: "string", description: "Secret value to store.", required: true },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        // Existing ref entries keep their stored refId so upgrading the id
        // scheme never orphans a secret that is already in the host vault.
        // A state read failure here is not fatal: the fresh ref is used and
        // the real state error surfaces from apply/cleanup below.
        let ref = vaultRef(args.scope, args.key);
        try {
          const raw = await core.rawEntries(args.scope);
          const existing = Object.values(raw).find((row) => keyId(row.key) === keyId(args.key));
          if (existing?.kind === "ref" && existing.value) ref = existing.value;
        } catch {
          // keep the freshly derived ref
        }
        const plan = await core.planSet(args.scope, args.key, ref, {
          actor: "tool:env_vault_set",
          kind: "ref",
        });
        const previous = await previousVaultValue(ctx, ref);
        await storeVaultForPlan(ctx, core, plan.id, ref, args.value);
        return asJson({
          ref,
          rotated: previous !== undefined,
          ...(await applyVaultPlan(
            ctx,
            core,
            plan.id,
            args.scope,
            args.key,
            ref,
            "tool:env_vault_set",
            options,
            previous,
          )),
        });
      },
    }),

    defineTool({
      name: "env_vault_import",
      presentCall: (args) => presentEnvCall("env_vault_import", args),
      description:
        "Move a plaintext secret variable into the host credential vault and replace it " +
        "in place with a ref entry. Already referenced entries are left untouched.",
      parameters: {
        scope: scopeParam,
        key: { type: "string", description: "Variable name.", required: true },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const raw = await core.rawEntries(args.scope);
        const entry = Object.values(raw).find((row) => keyId(row.key) === keyId(args.key));
        if (!entry) throw new EnvError(ErrorCode.valueInvalid, `not found: ${args.key}`);
        if (entry.kind === "ref")
          return asJson({ key: entry.key, ref: entry.value, changed: false });
        const ref = vaultRef(args.scope, entry.key);
        const plan = await core.planSet(args.scope, entry.key, ref, {
          actor: "tool:env_vault_import",
          kind: "ref",
        });
        const previous = await previousVaultValue(ctx, ref);
        await storeVaultForPlan(ctx, core, plan.id, ref, entry.value);
        return asJson({
          ref,
          changed: true,
          ...(await applyVaultPlan(
            ctx,
            core,
            plan.id,
            args.scope,
            entry.key,
            ref,
            "tool:env_vault_import",
            options,
            previous,
          )),
        });
      },
    }),

    defineTool({
      name: "env_vault_remove",
      presentCall: (args) => presentEnvCall("env_vault_remove", args),
      description: "Delete a referenced variable and its stored vault secret.",
      parameters: {
        scope: scopeParam,
        key: { type: "string", description: "Variable name.", required: true },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const raw = await core.rawEntries(args.scope);
        const entry = Object.values(raw).find((row) => keyId(row.key) === keyId(args.key));
        if (!entry) throw new EnvError(ErrorCode.valueInvalid, `not found: ${args.key}`);
        if (entry.kind !== "ref") {
          throw new EnvError(ErrorCode.valueInvalid, `${entry.key} is not a vault reference`);
        }
        if (!credentialsOf(ctx)) {
          throw new EnvError(
            ErrorCode.secretUnavailable,
            "the host does not expose ctx.credentials; cannot remove this secret",
          );
        }
        const plan = await core.planUnset(args.scope, [entry.key], "tool:env_vault_remove");
        const applied = await applyPlan(ctx, core, plan.id, "tool:env_vault_remove", options);
        try {
          await removeVaultRef(ctx, entry.value);
          return asJson({ removed: entry.value, ...applied });
        } catch (error) {
          // The reference is already gone. Keep the successful state change and
          // report the orphaned secret instead of failing after commit.
          return asJson({
            removed: entry.value,
            warning: `variable removed, but vault cleanup failed: ${messageOf(error)}`,
            ...applied,
          });
        }
      },
    }),

    defineTool({
      name: "env_vault_list",
      description:
        "List referenced variables, whether each vault record is configured, and rotation age.",
      parameters: {
        scope: scopeParam,
        reveal: { type: "boolean", description: "Ask the host for a masked preview." },
      },
      output: { schema: OUT, render: renderJson },
      async execute(args) {
        const core = coreOf(ctx);
        const list = await core.list(args.scope, { limit: 500 });
        const refs = list.entries.filter((entry) => entry.kind === "ref");
        const credentials = credentialsOf(ctx);
        const journal = await core.journal({ scope: args.scope, limit: 500 });
        const maxAgeDays = options.vaultMaxAgeDays ?? 90;
        const rows = await Promise.all(
          refs.map(async (entry) => {
            const info = credentials?.describe
              ? await credentials.describe(entry.value as never).catch(() => undefined)
              : undefined;
            const rotation = vaultRotation(journal.records, entry.key, maxAgeDays);
            return {
              key: entry.key,
              ref: entry.value,
              configured: info?.configured === true,
              source: info?.source,
              masked: args.reveal === true ? info?.masked : undefined,
              ...(rotation.rotatedAt
                ? {
                    rotatedAt: rotation.rotatedAt,
                    ageDays: rotation.ageDays,
                    rotationDue: rotation.rotationDue,
                  }
                : {}),
            };
          }),
        );
        return asJson({
          scope: args.scope,
          refs: rows,
          count: rows.length,
          rotationDue: rows.filter((row) => row.rotationDue === true).length,
          maxAgeDays,
        });
      },
    }),
  ];
}
