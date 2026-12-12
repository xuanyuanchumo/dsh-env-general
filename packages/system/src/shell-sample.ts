/**
 * Opt-in shell sampling: resolve the environment a shell would actually
 * produce by running a fixed command, without taking any user-supplied input.
 *
 * Safety boundaries:
 * - POSIX only; Windows has no equivalent rc chain.
 * - The binary is picked from a fixed allowlist, never from `PATH`.
 * - The command is the constant `env -0`; callers cannot pass arguments.
 * - The child gets a minimal environment (no plugin secrets) and a 2 s timeout.
 * - `clean` (default) skips rc files; `login` must be explicitly selected.
 * - Output is capped at 256 KiB and parsed as NUL-separated `KEY=VALUE` pairs.
 * - Sampling is off by default and only runs when the host explicitly enables it.
 * @module dsh-env-system/shell-sample
 */

import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";

import { EnvError, ErrorCode } from "dsh-env-core";

/** Constant command; no caller input reaches the shell. */
export const SHELL_SAMPLE_COMMAND = "env -0";

/** Absolute candidates, tried in order; `PATH` is never consulted. */
export const SHELL_SAMPLE_CANDIDATES = [
  "/bin/bash",
  "/usr/bin/bash",
  "/bin/zsh",
  "/usr/bin/zsh",
  "/usr/bin/fish",
  "/bin/fish",
  "/bin/sh",
  "/usr/bin/sh",
  "/bin/dash",
  "/usr/bin/dash",
] as const;

/** How much of the user's shell configuration the child may read. */
export type ShellSampleMode = "clean" | "login";

/** Defaults chosen to bound a runaway rc file. */
export const SHELL_SAMPLE_DEFAULTS = {
  timeoutMs: 2_000,
  maxBytes: 256 * 1024,
  maxEntries: 4_096,
  /** `clean` avoids executing `.bashrc`/`.zshrc` by default. */
  mode: "clean" as ShellSampleMode,
} as const;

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
  run?: (
    file: string,
    args: readonly string[],
    options: { timeout: number; maxBuffer: number; env: NodeJS.ProcessEnv },
  ) => Promise<{ stdout: string }>;
}

const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/u;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function defaultResolveShell(): Promise<string | undefined> {
  for (const file of SHELL_SAMPLE_CANDIDATES) {
    try {
      await access(file, constants.X_OK);
      return file;
    } catch {
      // Try the next absolute candidate.
    }
  }
  return undefined;
}

/** Fixed argument lists; no caller-provided shell code can enter. */
export function shellSampleArgs(
  shell: string,
  mode: ShellSampleMode = SHELL_SAMPLE_DEFAULTS.mode,
): string[] {
  const name = shell.split(/[\\/]/u).pop()?.toLowerCase() ?? "";
  if (name.includes("fish")) {
    return mode === "clean"
      ? ["--no-config", "-c", SHELL_SAMPLE_COMMAND]
      : ["-l", "-c", SHELL_SAMPLE_COMMAND];
  }
  if (name.includes("zsh")) {
    return mode === "clean" ? ["-f", "-c", SHELL_SAMPLE_COMMAND] : ["-lc", SHELL_SAMPLE_COMMAND];
  }
  if (name.includes("bash") && mode === "clean") {
    return ["--noprofile", "--norc", "-c", SHELL_SAMPLE_COMMAND];
  }
  return mode === "clean" ? ["-c", SHELL_SAMPLE_COMMAND] : ["-lc", SHELL_SAMPLE_COMMAND];
}

/** Execute one command with the bounded options; exported for a smoke test. */
export function runShellCommand(
  file: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number; env: NodeJS.ProcessEnv },
): Promise<{ stdout: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      {
        timeout: options.timeout,
        maxBuffer: options.maxBuffer,
        env: options.env,
        windowsHide: true,
        encoding: "utf8",
      },
      (error, stdout) => {
        if (error) reject(error);
        else resolve({ stdout });
      },
    );
  });
}

/** Parse NUL-separated output; malformed entries are skipped, not guessed. */
export function parseShellSample(
  stdout: string,
  maxEntries: number = SHELL_SAMPLE_DEFAULTS.maxEntries,
): { values: Record<string, string>; truncated: boolean } {
  const values: Record<string, string> = {};
  let count = 0;
  for (const entry of stdout.split("\0")) {
    if (!entry) continue;
    const separator = entry.indexOf("=");
    if (separator <= 0) continue;
    const key = entry.slice(0, separator);
    if (!KEY.test(key)) continue;
    if (count >= maxEntries) return { values, truncated: true };
    values[key] = entry.slice(separator + 1);
    count += 1;
  }
  return { values, truncated: false };
}

/**
 * Run the fixed sampling command. Throws `E_PROVIDER_FAILED` when the platform
 * has no POSIX shell, no allowlisted binary exists, or the command fails.
 */
export async function sampleShellEnvironment(
  options: ShellSampleOptions = {},
): Promise<ShellSample> {
  const platform = options.platform ?? process.platform;
  if (platform === "win32") {
    throw new EnvError(
      ErrorCode.providerFailed,
      "shell sampling is not available on Windows; use the registry domains",
    );
  }
  const resolveShell = options.resolveShell ?? defaultResolveShell;
  const shell = await resolveShell();
  if (!shell) {
    throw new EnvError(
      ErrorCode.providerFailed,
      `no allowlisted shell found (${SHELL_SAMPLE_CANDIDATES.join(", ")})`,
    );
  }
  const run = options.run ?? runShellCommand;
  const mode = options.mode ?? SHELL_SAMPLE_DEFAULTS.mode;
  let stdout: string;
  try {
    ({ stdout } = await run(shell, shellSampleArgs(shell, mode), {
      timeout: options.timeoutMs ?? SHELL_SAMPLE_DEFAULTS.timeoutMs,
      maxBuffer: options.maxBytes ?? SHELL_SAMPLE_DEFAULTS.maxBytes,
      env: {
        // A deliberately small environment: the rc file cannot read plugin
        // secrets from the parent process and the result is reproducible.
        HOME: process.env.HOME ?? "/",
        PATH: "/usr/local/bin:/usr/bin:/bin",
        TERM: "dumb",
        LANG: "C",
      },
    }));
  } catch (error) {
    throw new EnvError(ErrorCode.providerFailed, `shell sampling failed: ${messageOf(error)}`);
  }
  const parsed = parseShellSample(stdout, options.maxEntries);
  return { shell, ...parsed };
}
