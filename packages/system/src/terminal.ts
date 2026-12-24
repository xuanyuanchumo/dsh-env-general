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

import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { SHELL_SAMPLE_CANDIDATES, windowsShellSampleCandidates } from "./shell-sample.js";
import {
  defaultExists,
  normalizedPathKey,
  shellInfo,
  splitPathList,
  type TerminalInventory,
  type TerminalInventoryOptions,
  type TerminalShellInfo,
  type TerminalShellKind,
} from "./terminal-shared.js";
import { inspectTerminalProfiles } from "./terminal-profiles.js";

export {
  type TerminalInventory,
  type TerminalInventoryOptions,
  type TerminalProfileDeps,
  type TerminalProfileGroup,
  type TerminalProfileInfo,
  type TerminalShellInfo,
  type TerminalShellKind,
} from "./terminal-shared.js";
export { inspectManagedBlock, inspectTerminalProfiles } from "./terminal-profiles.js";

interface Candidate {
  kind: TerminalShellKind;
  label: string;
  path: string;
  source: TerminalShellInfo["source"];
}

async function detectWindowsShells(
  env: NodeJS.ProcessEnv,
  home: string,
  exists: (path: string) => Promise<boolean>,
): Promise<TerminalShellInfo[]> {
  const programFiles = env.ProgramFiles || "C:\\Program Files";
  const programFilesX86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const systemRoot = env.SystemRoot || env.WINDIR || "C:\\Windows";
  const localAppData = env.LOCALAPPDATA || win32.join(home, "AppData", "Local");
  const candidates: Candidate[] = [
    {
      kind: "pwsh",
      label: "PowerShell 7",
      path: win32.join(programFiles, "PowerShell", "7", "pwsh.exe"),
      source: "known-path",
    },
    {
      kind: "pwsh",
      label: "PowerShell 7 (preview)",
      path: win32.join(programFiles, "PowerShell", "7-preview", "pwsh.exe"),
      source: "known-path",
    },
    {
      kind: "pwsh",
      label: "PowerShell 7",
      path: win32.join(programFilesX86, "PowerShell", "7", "pwsh.exe"),
      source: "known-path",
    },
    {
      kind: "windows-powershell",
      label: "Windows PowerShell 5.1",
      path: win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      source: "known-path",
    },
    {
      kind: "git-bash",
      label: "Git Bash",
      path: win32.join(programFiles, "Git", "bin", "bash.exe"),
      source: "known-path",
    },
    {
      kind: "git-bash",
      label: "Git Bash",
      path: win32.join(programFiles, "Git", "usr", "bin", "bash.exe"),
      source: "known-path",
    },
    {
      kind: "git-bash",
      label: "Git Bash",
      path: win32.join(programFilesX86, "Git", "bin", "bash.exe"),
      source: "known-path",
    },
    {
      kind: "git-bash",
      label: "Git Bash",
      path: win32.join(localAppData, "Programs", "Git", "bin", "bash.exe"),
      source: "known-path",
    },
    {
      kind: "git-bash",
      label: "Git Bash",
      path: win32.join(localAppData, "Programs", "Git", "usr", "bin", "bash.exe"),
      source: "known-path",
    },
    {
      kind: "wsl",
      label: "WSL bash",
      path: win32.join(systemRoot, "System32", "bash.exe"),
      source: "known-path",
    },
    {
      kind: "cmd",
      label: "Command Prompt",
      path: env.ComSpec || win32.join(systemRoot, "System32", "cmd.exe"),
      source: "known-path",
    },
  ];

  const pathDirs = splitPathList(env.PATH ?? env.Path, ";");
  for (const dir of pathDirs) {
    candidates.push(
      { kind: "pwsh", label: "PowerShell 7", path: win32.join(dir, "pwsh.exe"), source: "path" },
      {
        kind: "windows-powershell",
        label: "Windows PowerShell 5.1",
        path: win32.join(dir, "powershell.exe"),
        source: "path",
      },
    );
    const bash = win32.join(dir, "bash.exe");
    if (/\\git\\/iu.test(bash)) {
      candidates.push({ kind: "git-bash", label: "Git Bash", path: bash, source: "path" });
    } else if (/\\system32\\bash\.exe$/iu.test(bash)) {
      candidates.push({ kind: "wsl", label: "WSL bash", path: bash, source: "path" });
    }
    // A PATH directory such as `D:\Git\cmd` implies a Git installation at its
    // parent; probe both standard bin layouts without searching the disk.
    let root: string | undefined;
    if (await exists(win32.join(dir, "git.exe"))) {
      root = /\\cmd$/iu.test(dir) ? win32.dirname(dir) : dir;
    } else if (await exists(win32.join(dir, "cmd", "git.exe"))) {
      root = dir;
    }
    if (root) {
      candidates.push(
        {
          kind: "git-bash",
          label: "Git Bash",
          path: win32.join(root, "bin", "bash.exe"),
          source: "path",
        },
        {
          kind: "git-bash",
          label: "Git Bash",
          path: win32.join(root, "usr", "bin", "bash.exe"),
          source: "path",
        },
      );
    }
  }

  const seen = new Set<string>();
  const found: TerminalShellInfo[] = [];
  for (const candidate of candidates) {
    const key = normalizedPathKey(candidate.path, "win32");
    if (seen.has(key)) continue;
    seen.add(key);
    if (!(await exists(candidate.path))) continue;
    found.push(
      shellInfo(candidate.kind, candidate.label, candidate.path, candidate.source, "win32"),
    );
  }
  return found;
}

async function detectPosixShells(
  env: NodeJS.ProcessEnv,
  exists: (path: string) => Promise<boolean>,
): Promise<TerminalShellInfo[]> {
  const known: Array<{ kind: TerminalShellKind; label: string; candidates: string[] }> = [
    { kind: "bash", label: "Bash", candidates: ["/bin/bash", "/usr/bin/bash"] },
    { kind: "zsh", label: "Zsh", candidates: ["/bin/zsh", "/usr/bin/zsh"] },
    { kind: "fish", label: "fish", candidates: ["/usr/bin/fish", "/bin/fish"] },
    { kind: "sh", label: "sh", candidates: ["/bin/sh", "/usr/bin/sh"] },
    { kind: "dash", label: "dash", candidates: ["/bin/dash", "/usr/bin/dash"] },
  ];
  const found: TerminalShellInfo[] = [];
  const seen = new Set<string>();
  for (const row of known) {
    for (const file of row.candidates) {
      if (!(await exists(file))) continue;
      const key = normalizedPathKey(file, "linux");
      if (seen.has(key)) break;
      seen.add(key);
      found.push(shellInfo(row.kind, row.label, file, "known-path", "linux"));
      // One allowlisted binary per family is enough; the second path is
      // normally a symlink to the same shell.
      break;
    }
  }
  const login = env.SHELL;
  if (login && login.startsWith("/")) {
    const name = posix.basename(login).toLowerCase();
    const kind = known.find((row) => row.kind === name)?.kind;
    const key = normalizedPathKey(login, "linux");
    if (kind && !seen.has(key) && (await exists(login))) {
      seen.add(key);
      found.push({
        ...shellInfo(
          kind,
          `${known.find((row) => row.kind === kind)!.label} (login shell)`,
          login,
          "env-shell",
          "linux",
        ),
        // The fixed sampler only knows the allowlisted absolute paths.
        sampleCapable: known.some((row) => row.kind === kind && row.candidates.includes(login)),
      });
    }
  }
  return found;
}

/**
 * Detect local shells without executing them. Results are deterministic and
 * deduplicated by normalized absolute path; missing known candidates are
 * omitted so the panel lists only what exists.
 */
export async function detectTerminalShells(
  options: TerminalInventoryOptions = {},
): Promise<TerminalShellInfo[]> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const exists = options.exists ?? ((file: string) => defaultExists(file, platform));
  return platform === "win32"
    ? detectWindowsShells(env, home, exists)
    : detectPosixShells(env, exists);
}

/** Detect shells and inspect startup files in one pass. */
export async function terminalInventory(
  options: TerminalInventoryOptions = {},
): Promise<TerminalInventory> {
  const [shells, profiles] = await Promise.all([
    detectTerminalShells(options),
    inspectTerminalProfiles(options),
  ]);
  return { shells, profiles };
}

/** Default sample shell candidates, mirroring the fixed sampler allowlist. */
export function sampleShellCandidates(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return platform === "win32" ? windowsShellSampleCandidates(env) : [...SHELL_SAMPLE_CANDIDATES];
}

/** True when the path separator-aware PATH string has at least one segment. */
export function countPathSegments(value: string, windows: boolean): number {
  return value
    .split(windows ? ";" : ":")
    .map((part) => part.trim())
    .filter(Boolean).length;
}
