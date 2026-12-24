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
export declare function messageOf(error: unknown): string;
export declare function defaultExists(file: string, platform: NodeJS.Platform): Promise<boolean>;
export declare function splitPathList(value: string | undefined, separator: string): string[];
export declare function normalizedPathKey(file: string, platform: NodeJS.Platform): string;
export declare function sampleCapable(kind: TerminalShellKind, platform: NodeJS.Platform): boolean;
export declare function shellInfo(kind: TerminalShellKind, label: string, path: string, source: TerminalShellInfo["source"], platform: NodeJS.Platform): TerminalShellInfo;
