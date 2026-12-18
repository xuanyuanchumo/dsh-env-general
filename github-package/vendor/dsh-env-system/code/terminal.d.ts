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
/** Shell families the terminal inventory understands. */
export type TerminalShellKind = "pwsh" | "windows-powershell" | "git-bash" | "wsl" | "cmd" | "bash" | "zsh" | "fish" | "sh" | "dash";
/** One detected shell binary. */
export interface TerminalShellInfo {
    id: string;
    kind: TerminalShellKind;
    label: string;
    path: string;
    source: "known-path" | "path" | "env-shell";
    /** True when the fixed sampling command can run on this shell family. */
    sampleCapable: boolean;
}
/** Startup file groups shown in the terminal page. */
export type TerminalProfileGroup = "powershell-7" | "windows-powershell" | "bash" | "zsh" | "fish" | "profile";
/** Metadata of one startup file; never carries variable values. */
export interface TerminalProfileInfo {
    path: string;
    group: TerminalProfileGroup;
    exists: boolean;
    readable: boolean;
    /** True when this platform's shell domain is writable by this plugin. */
    writable: boolean;
    managed: boolean;
    managedKeys: number;
    reason?: string;
}
/** Result of one read-only terminal inventory. */
export interface TerminalInventory {
    shells: TerminalShellInfo[];
    profiles: TerminalProfileInfo[];
}
/** Injectable adapters, primarily for hermetic tests. */
export interface TerminalInventoryOptions {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    home?: string;
    exists?: (path: string) => Promise<boolean>;
    readText?: (path: string) => Promise<string>;
}
export interface TerminalProfileDeps {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    home?: string;
    exists?: (path: string) => Promise<boolean>;
    readText?: (path: string) => Promise<string>;
}
/**
 * Detect local shells without executing them. Results are deterministic and
 * deduplicated by normalized absolute path; missing known candidates are
 * omitted so the panel lists only what exists.
 */
export declare function detectTerminalShells(options?: TerminalInventoryOptions): Promise<TerminalShellInfo[]>;
/** Count managed assignments without returning their values. */
export declare function inspectManagedBlock(text: string): {
    managed: boolean;
    managedKeys: number;
};
/**
 * Inspect startup files. Missing optional files are omitted; `.profile` on
 * POSIX is kept as a not-yet-created row because it is the default write
 * target. Values are never returned, only managed-block metadata.
 */
export declare function inspectTerminalProfiles(options?: TerminalProfileDeps): Promise<TerminalProfileInfo[]>;
/** Detect shells and inspect startup files in one pass. */
export declare function terminalInventory(options?: TerminalInventoryOptions): Promise<TerminalInventory>;
/** Default sample shell candidates, mirroring the fixed sampler allowlist. */
export declare function sampleShellCandidates(platform: NodeJS.Platform, env?: NodeJS.ProcessEnv): string[];
/** True when the path separator-aware PATH string has at least one segment. */
export declare function countPathSegments(value: string, windows: boolean): number;
