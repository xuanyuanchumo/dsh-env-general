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

import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { win32 } from "node:path";

import { EnvError, ErrorCode } from "dsh-env-core";

/** Constant POSIX command; no caller input reaches the shell. */
export const SHELL_SAMPLE_COMMAND = "env -0";

/** Constant PowerShell command emitting the same NUL-separated pair format. */
export const POWERSHELL_SAMPLE_COMMAND =
  "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; " +
  "foreach ($e in [Environment]::GetEnvironmentVariables().GetEnumerator()) { " +
  "[Console]::Out.Write([string]$e.Key + '=' + [string]$e.Value + [char]0) }";

/** Absolute POSIX candidates, tried in order; `PATH` is never consulted. */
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

/** Absolute Windows PowerShell candidates, tried in order; `PATH` is not read. */
export function windowsShellSampleCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const programFiles = env.ProgramFiles || "C:\\Program Files";
  const programFilesX86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const systemRoot = env.SystemRoot || env.WINDIR || "C:\\Windows";
  return [
    win32.join(programFiles, "PowerShell", "7", "pwsh.exe"),
    win32.join(programFiles, "PowerShell", "7-preview", "pwsh.exe"),
    win32.join(programFilesX86, "PowerShell", "7", "pwsh.exe"),
    win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
  ];
}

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

function isPowerShell(shell: string): boolean {
  const name = shell.split(/[\\/]/u).pop()?.toLowerCase() ?? "";
  return name.includes("powershell") || name.startsWith("pwsh");
}

async function defaultResolveShell(platform: NodeJS.Platform): Promise<string | undefined> {
  const windows = platform === "win32";
  const candidates = windows ? windowsShellSampleCandidates() : SHELL_SAMPLE_CANDIDATES;
  for (const file of candidates) {
    try {
      await access(file, windows ? constants.F_OK : constants.X_OK);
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
  if (isPowerShell(shell)) {
    return mode === "clean"
      ? ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", POWERSHELL_SAMPLE_COMMAND]
      : ["-NoLogo", "-NonInteractive", "-Command", POWERSHELL_SAMPLE_COMMAND];
  }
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
  for (const entry of stdout.replace(/^\uFEFF/u, "").split("\0")) {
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

/** Minimal child environment: no plugin secrets, reproducible output. */
export function shellSampleChildEnv(
  platform: NodeJS.Platform,
  shell: string,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  if (platform === "win32" && isPowerShell(shell)) {
    const systemRoot = env.SystemRoot ?? env.WINDIR ?? "C:\\Windows";
    const userProfile = env.USERPROFILE ?? env.HOME ?? "C:\\";
    const temp = env.TEMP ?? `${systemRoot}\\Temp`;
    return {
      SystemRoot: systemRoot,
      WINDIR: systemRoot,
      SystemDrive: env.SystemDrive ?? "C:",
      ComSpec: env.ComSpec ?? `${systemRoot}\\System32\\cmd.exe`,
      USERPROFILE: userProfile,
      HOME: userProfile,
      TEMP: temp,
      TMP: env.TMP ?? temp,
      PATH: `${systemRoot}\\System32;${systemRoot}`,
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
    };
  }
  return {
    // A deliberately small environment: the rc file cannot read plugin
    // secrets from the parent process and the result is reproducible.
    HOME: env.HOME ?? "/",
    PATH: "/usr/local/bin:/usr/bin:/bin",
    TERM: "dumb",
    LANG: "C",
  };
}

/**
 * Run the fixed sampling command. Throws `E_PROVIDER_FAILED` when the platform
 * has no allowlisted shell, no candidate binary exists, or the command fails.
 */
export async function sampleShellEnvironment(
  options: ShellSampleOptions = {},
): Promise<ShellSample> {
  const platform = options.platform ?? process.platform;
  const resolveShell = options.resolveShell ?? (() => defaultResolveShell(platform));
  const shell = await resolveShell();
  if (!shell) {
    const candidates =
      platform === "win32" ? windowsShellSampleCandidates() : SHELL_SAMPLE_CANDIDATES;
    throw new EnvError(
      ErrorCode.providerFailed,
      `no allowlisted shell found (${candidates.join(", ")})`,
    );
  }
  const run = options.run ?? runShellCommand;
  const mode = options.mode ?? SHELL_SAMPLE_DEFAULTS.mode;
  let stdout: string;
  try {
    ({ stdout } = await run(shell, shellSampleArgs(shell, mode), {
      timeout: options.timeoutMs ?? SHELL_SAMPLE_DEFAULTS.timeoutMs,
      maxBuffer: options.maxBytes ?? SHELL_SAMPLE_DEFAULTS.maxBytes,
      env: shellSampleChildEnv(platform, shell),
    }));
  } catch (error) {
    throw new EnvError(ErrorCode.providerFailed, `shell sampling failed: ${messageOf(error)}`);
  }
  const parsed = parseShellSample(stdout, options.maxEntries);
  return { shell, ...parsed };
}
