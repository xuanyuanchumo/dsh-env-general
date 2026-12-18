/**
 * Opt-in shell sampling: resolve the environment a shell would actually
 * produce by running a fixed command, without taking any user-supplied input.
 *
 * Safety boundaries:
 * - POSIX shells and Windows PowerShell 7 / Windows PowerShell 5.1 only.
 * - The binary is picked from a fixed allowlist, never from `PATH`.
 * - The command is a module constant; callers cannot pass arguments.
 * - The child gets a minimal environment (no plugin secrets) and a 2 s timeout.
 * - `clean` (default) skips rc/profile files; `login` must be explicitly selected.
 * - Output is capped at 256 KiB and parsed as NUL-separated `KEY=VALUE` pairs.
 * - Sampling is off by default and only runs when the host explicitly enables it.
 * @module dsh-env-system/shell-sample
 */
/** Constant POSIX command; no caller input reaches the shell. */
export declare const SHELL_SAMPLE_COMMAND = "env -0";
/** Constant PowerShell command emitting the same NUL-separated pair format. */
export declare const POWERSHELL_SAMPLE_COMMAND: string;
/** Absolute POSIX candidates, tried in order; `PATH` is never consulted. */
export declare const SHELL_SAMPLE_CANDIDATES: readonly ["/bin/bash", "/usr/bin/bash", "/bin/zsh", "/usr/bin/zsh", "/usr/bin/fish", "/bin/fish", "/bin/sh", "/usr/bin/sh", "/bin/dash", "/usr/bin/dash"];
/** Absolute Windows PowerShell candidates, tried in order; `PATH` is not read. */
export declare function windowsShellSampleCandidates(env?: NodeJS.ProcessEnv): string[];
/** How much of the user's shell configuration the child may read. */
export type ShellSampleMode = "clean" | "login";
/** Defaults chosen to bound a runaway rc file. */
export declare const SHELL_SAMPLE_DEFAULTS: {
    readonly timeoutMs: 2000;
    readonly maxBytes: number;
    readonly maxEntries: 4096;
    /** `clean` avoids executing `.bashrc`/`.zshrc` by default. */
    readonly mode: ShellSampleMode;
};
/** Result of one successful sample. */
export interface ShellSample {
    /** Absolute shell binary that produced the output. */
    shell: string;
    values: Record<string, string>;
    /** True when trailing entries were dropped at `maxEntries`. */
    truncated: boolean;
}
export interface ShellSampleOptions {
    platform?: NodeJS.Platform;
    timeoutMs?: number;
    maxBytes?: number;
    maxEntries?: number;
    /** `clean` skips rc files; `login` preserves the old login-shell behavior. */
    mode?: ShellSampleMode;
    /** Resolve the shell binary; injectable for tests. */
    resolveShell?: () => Promise<string | undefined>;
    /** Run the fixed command; injectable for tests. */
    run?: (file: string, args: readonly string[], options: {
        timeout: number;
        maxBuffer: number;
        env: NodeJS.ProcessEnv;
    }) => Promise<{
        stdout: string;
    }>;
}
/** Fixed argument lists; no caller-provided shell code can enter. */
export declare function shellSampleArgs(shell: string, mode?: ShellSampleMode): string[];
/** Execute one command with the bounded options; exported for a smoke test. */
export declare function runShellCommand(file: string, args: readonly string[], options: {
    timeout: number;
    maxBuffer: number;
    env: NodeJS.ProcessEnv;
}): Promise<{
    stdout: string;
}>;
/** Parse NUL-separated output; malformed entries are skipped, not guessed. */
export declare function parseShellSample(stdout: string, maxEntries?: number): {
    values: Record<string, string>;
    truncated: boolean;
};
/** Minimal child environment: no plugin secrets, reproducible output. */
export declare function shellSampleChildEnv(platform: NodeJS.Platform, shell: string, env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
/**
 * Run the fixed sampling command. Throws `E_PROVIDER_FAILED` when the platform
 * has no allowlisted shell, no candidate binary exists, or the command fails.
 */
export declare function sampleShellEnvironment(options?: ShellSampleOptions): Promise<ShellSample>;
