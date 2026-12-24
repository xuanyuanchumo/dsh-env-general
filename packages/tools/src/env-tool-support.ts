import type { Context } from "@deepseek-ai/cordis";
import {
  EnvError,
  ErrorCode,
  isPathKey,
  keyId,
  type EntryView,
  type EnvService,
} from "dsh-env-core";
import {
  OS_DOMAINS,
  readOsDomains,
  syncSystemScope,
  type OsDomain,
  type OsDomainRead,
  type ScopeChange,
  type SystemTarget,
  type TerminalReportView,
} from "dsh-env-system";
import { coreOf } from "./helpers.js";
import {
  PATH_INJECTION_BOUNDARY,
  RUNTIME_SHELL_ENV,
  SHELL_ENV_CONTRIBUTOR,
  type ShellEnvReport,
} from "./shell-env.js";
import { credentialsOf, materializeEntries, storeVaultRef } from "./vault.js";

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

export function fallbackTerminalReport(system: SystemTarget | undefined): TerminalReportView {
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

export function systemOf(ctx: Context): SystemTarget | undefined {
  return (ctx as unknown as { get?: (name: string) => SystemTarget | undefined }).get?.(
    "envSystem",
  );
}

/** Domains to read when the caller names none: follow the host's own contract. */
export function defaultOsDomains(ctx: Context): OsDomain[] {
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

export function normalizeOsDomains(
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

export async function readDomainRows(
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
export function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function findOsValue(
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

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function syncEnabled(
  ctx: Context,
  scope: string,
  options: EnvToolOptions,
): Promise<boolean> {
  const kind = scope.split(":", 1)[0];
  if (kind === "sys") {
    const core = coreOf(ctx);
    return core.machineWriteAllowed() === true;
  }
  return kind === "user" && options.syncUserScope;
}

export async function syncScope(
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

export async function previousVaultValue(ctx: Context, ref: string): Promise<string | undefined> {
  const credentials = credentialsOf(ctx);
  if (!credentials) return undefined;
  try {
    return (await credentials.resolve(ref as never))?.value;
  } catch {
    return undefined;
  }
}

export async function stateUsesRef(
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

export type VaultCompensation = "restored" | "cleared" | "kept-current" | "kept";

export async function compensateVaultWrite(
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

export async function storeVaultForPlan(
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

export async function applyVaultPlan(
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

export async function applyPlan(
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

export const scopeParam = {
  type: "string" as const,
  description: "Scope id: sys, user, dshGlobal, profile, session or project.",
  required: true as const,
};

/**
 * Read tools accept an omitted scope and fall back to the plugin's
 * `defaultScope`. Write tools keep the scope required so a missing field can
 * never land a variable in an unexpected layer.
 */
export const readScopeParam = {
  type: "string" as const,
  description:
    "Scope id: sys, user, dshGlobal, profile, session or project. Defaults to the plugin defaultScope.",
};

export function csvCell(value: unknown): string {
  const text = value === undefined || value === null ? "" : String(value);
  return /[",\n\r]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function journalCsv(records: readonly Record<string, unknown>[]): string {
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

export const dryRunParam = {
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
