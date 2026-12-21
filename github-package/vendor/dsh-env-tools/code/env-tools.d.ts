import type { Context } from "@deepseek-ai/cordis";
import { type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { type EntryView, type EnvService } from "dsh-env-core";
import { type RuntimeShellEnvBridge, type ShellEnvReport } from "./shell-env.js";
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
/** Build the nineteen env_* tools. */
export declare function envTools(ctx: Context, options: EnvToolOptions, shellEnv?: RuntimeShellEnvBridge): ToolDefinition[];
