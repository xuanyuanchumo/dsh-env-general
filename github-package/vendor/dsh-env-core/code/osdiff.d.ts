/**
 * Compare one plugin scope with an operating-system environment snapshot.
 * @module dsh-env-core/osdiff
 */
import type { EnvEntry, EnvKind } from "./types.js";
/** How one key relates the plugin state to the OS environment. */
export type OsDiffStatus = "same" | "differs" | "plugin-only" | "os-only";
/** One row of the plugin-versus-OS comparison. */
export interface OsDiffRow {
    key: string;
    status: OsDiffStatus;
    /** Value stored in the plugin scope, when the key is present there. */
    pluginValue?: string;
    /** Value the OS reports, when at least one domain carries the key. */
    osValue?: string;
    pluginKind?: EnvKind;
    /** Strategy of the plugin entry; `mask` entries never claim a value. */
    pluginStrategy?: EnvEntry["strategy"];
}
/** Outcome of {@link diffScopeWithOs}. */
export interface OsDiffResult {
    rows: OsDiffRow[];
    summary: Record<OsDiffStatus, number>;
    /** Key names that the OS lists twice with different spellings (Windows). */
    osDuplicates: string[];
}
/**
 * Expand `%NAME%` references inside a Windows value. Names are matched
 * case-insensitively, matching how Windows resolves environment variables. A
 * reference the lookup does not know is left verbatim, so an unknown variable
 * never turns into an empty string.
 */
export declare function expandWindowsVars(value: string, lookup?: Readonly<Record<string, string | undefined>>): string;
/**
 * Reduce a value to the form used by drift comparison. PATH is compared as an
 * ordered list of normalized segments so `C:\a\;C:\b` and `C:\a;C:\b` agree,
 * while every other key compares its text verbatim (values are case-sensitive
 * even on Windows). On Windows `%NAME%` references are expanded first, because
 * the registry and the plugin commonly store the same directory in those two
 * forms.
 */
export declare function comparableValue(key: string, value: string, windows: boolean, lookup?: Readonly<Record<string, string | undefined>>): string;
/**
 * Compare the entries of one scope with a merged OS environment map.
 *
 * `os` is expected to be the merged view of the domains the caller selected
 * (for example machine, user and session). Mask entries are skipped: a
 * tombstone hides lower plugin layers and does not claim an OS value.
 */
export declare function diffScopeWithOs(entries: Readonly<Record<string, EnvEntry>>, os: Readonly<Record<string, string>>, options?: {
    windows?: boolean;
    lookup?: Readonly<Record<string, string | undefined>>;
}): OsDiffResult;
