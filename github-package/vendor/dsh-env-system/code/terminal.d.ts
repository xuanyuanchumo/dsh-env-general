/**
 * Read-only terminal inventory: which shells exist on this machine, which
 * startup files carry the plugin's managed block, and what metadata the
 * terminal page can show without executing any user-controlled command.
 *
 * Detection only checks a fixed list of absolute candidates and bounded PATH
 * directories with `access`; nothing is spawned and no PATH entry is ever
 * executed. Profile inspection reads text and returns metadata only (never
 * variable values), so a secret accidentally assigned in an rc file cannot
 * leak through the terminal report.
 * @module dsh-env-system/terminal
 */
import { type TerminalInventory, type TerminalInventoryOptions, type TerminalShellInfo } from "./terminal-shared.js";
export { type TerminalInventory, type TerminalInventoryOptions, type TerminalProfileDeps, type TerminalProfileGroup, type TerminalProfileInfo, type TerminalShellInfo, type TerminalShellKind, } from "./terminal-shared.js";
export { inspectManagedBlock, inspectTerminalProfiles } from "./terminal-profiles.js";
/**
 * Detect local shells without executing them. Results are deterministic and
 * deduplicated by normalized absolute path; missing known candidates are
 * omitted so the panel lists only what exists.
 */
export declare function detectTerminalShells(options?: TerminalInventoryOptions): Promise<TerminalShellInfo[]>;
/** Detect shells and inspect startup files in one pass. */
export declare function terminalInventory(options?: TerminalInventoryOptions): Promise<TerminalInventory>;
/** Default sample shell candidates, mirroring the fixed sampler allowlist. */
export declare function sampleShellCandidates(platform: NodeJS.Platform, env?: NodeJS.ProcessEnv): string[];
/** True when the path separator-aware PATH string has at least one segment. */
export declare function countPathSegments(value: string, windows: boolean): number;
