import type { Context } from "@deepseek-ai/cordis";
import { type EntryView, type EnvService } from "dsh-env-core";
import { syncSystemScope, type OsDomain, type OsDomainRead, type SystemTarget, type TerminalReportView } from "dsh-env-system";
import { coreOf } from "./helpers.js";
import { type ShellEnvReport } from "./shell-env.js";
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
export declare function shellEnvUnavailableReport(enabled: boolean): ShellEnvReport;
export declare function fallbackTerminalReport(system: SystemTarget | undefined): TerminalReportView;
export declare function systemOf(ctx: Context): SystemTarget | undefined;
/** Domains to read when the caller names none: follow the host's own contract. */
export declare function defaultOsDomains(ctx: Context): OsDomain[];
/** Secret-classed keys whose clear text is visible in a revealed list row. */
export declare function revealedSecretKeys(entries: readonly EntryView[]): string[];
/**
 * Append a reveal audit row without failing a read the user already approved.
 *
 * The values are the caller's business; this only records which keys left the
 * plugin. A session scope or a failed save is surfaced as a warning so the
 * caller can tell "revealed and audited" from "revealed, trail incomplete".
 */
export declare function auditReveal(core: EnvService, scope: string, keys: readonly string[] | undefined, actor: string): Promise<string[]>;
/**
 * Windows variable names are case-insensitive: importing two spellings of the
 * same key, or a spelling that already exists in the scope, would overwrite
 * one of them. POSIX keeps them distinct. Extracted so both branches stay
 * testable on either host platform.
 */
export declare function importCaseConflict(windows: boolean, key: string, twin: string | undefined, clash: string | undefined): string | undefined;
/**
 * True when the OS value for `key` is still an unresolved shell expression.
 * Windows variable names are case-insensitive: a shell profile may report
 * `Path` unresolved while the caller imports `PATH`. Extracted so the Windows
 * branch stays testable from either host platform.
 */
export declare function osValueUnresolved(unresolved: readonly string[], key: string, windows: boolean): boolean;
export declare function normalizeOsDomains(input: readonly string[] | undefined, fallback: readonly OsDomain[]): {
    ok: true;
    domains: OsDomain[];
} | {
    ok: false;
    message: string;
};
export declare function readDomainRows(ctx: Context, domains: readonly OsDomain[], options?: {
    force?: boolean;
}): Promise<{
    rows: OsDomainRead[];
    platform: NodeJS.Platform;
    scan?: unknown;
} | undefined>;
/** True when a value cannot be stored as a single-line environment entry. */
export declare function hasControlChars(value: string): boolean;
export declare function findOsValue(values: Record<string, string>, key: string, windows: boolean): string | undefined;
export declare function messageOf(error: unknown): string;
export declare function syncEnabled(ctx: Context, scope: string, options: EnvToolOptions): Promise<boolean>;
export declare function syncScope(ctx: Context, core: ReturnType<typeof coreOf>, scope: string, keys: readonly string[], options: EnvToolOptions, removals?: readonly string[], syncOptions?: {
    allowPathShrink?: boolean;
}): Promise<Awaited<ReturnType<typeof syncSystemScope>> | undefined>;
export declare function previousVaultValue(ctx: Context, ref: string): Promise<string | undefined>;
export declare function stateUsesRef(core: ReturnType<typeof coreOf>, scope: string, key: string, ref: string): Promise<boolean | undefined>;
export type VaultCompensation = "restored" | "cleared" | "kept-current" | "kept";
export declare function compensateVaultWrite(ctx: Context, core: ReturnType<typeof coreOf>, scope: string, key: string, ref: string, previous: string | undefined, applyError: unknown): Promise<VaultCompensation>;
export declare function storeVaultForPlan(ctx: Context, core: ReturnType<typeof coreOf>, planId: string, ref: string, value: string): Promise<void>;
export declare function applyVaultPlan(ctx: Context, core: ReturnType<typeof coreOf>, planId: string, scope: string, key: string, ref: string, actor: string, options: EnvToolOptions, previous: string | undefined): Promise<Record<string, unknown>>;
export declare function applyPlan(ctx: Context, core: ReturnType<typeof coreOf>, planId: string, actor: string, options: EnvToolOptions): Promise<Record<string, unknown>>;
export declare const scopeParam: {
    type: "string";
    description: string;
    required: true;
};
/**
 * Read tools accept an omitted scope and fall back to the plugin's
 * `defaultScope`. Write tools keep the scope required so a missing field can
 * never land a variable in an unexpected layer.
 */
export declare const readScopeParam: {
    type: "string";
    description: string;
};
export declare function csvCell(value: unknown): string;
export declare function journalCsv(records: readonly Record<string, unknown>[]): string;
export declare const dryRunParam: {
    type: "boolean";
    description: string;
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
export declare function parseBundleChanges(raw: unknown): BundleChangeRow[];
