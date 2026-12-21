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

import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { POSIX_PROFILE_CANDIDATES } from "./posix.js";
import { powershellProfileFiles } from "./shell-profiles.js";
import { SHELL_SAMPLE_CANDIDATES, windowsShellSampleCandidates } from "./shell-sample.js";

/** Shell families the terminal inventory understands. */
export type TerminalShellKind =
  | "pwsh"
  | "windows-powershell"
  | "git-bash"
  | "wsl"
  | "cmd"
  | "bash"
  | "zsh"
  | "fish"
  | "sh"
  | "dash";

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
export type TerminalProfileGroup =
  | "powershell-7"
  | "windows-powershell"
  | "bash"
  | "zsh"
  | "fish"
  | "profile";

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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function defaultExists(file: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    await access(file, platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function splitPathList(value: string | undefined, separator: string): string[] {
  if (!value) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value.split(separator)) {
    const dir = raw
      .trim()
      .replace(/^"(.*)"$/u, "$1")
      .trim();
    if (!dir) continue;
    const key = dir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(dir);
    if (out.length >= 64) break;
  }
  return out;
}

function normalizedPathKey(file: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? file.replace(/\//gu, "\\").toLowerCase() : file;
}

function sampleCapable(kind: TerminalShellKind, platform: NodeJS.Platform): boolean {
  if (platform === "win32") return kind === "pwsh" || kind === "windows-powershell";
  return kind === "bash" || kind === "zsh" || kind === "fish" || kind === "sh" || kind === "dash";
}

function shellInfo(
  kind: TerminalShellKind,
  label: string,
  path: string,
  source: TerminalShellInfo["source"],
  platform: NodeJS.Platform,
): TerminalShellInfo {
  return {
    id: `${kind}:${normalizedPathKey(path, platform)}`,
    kind,
    label,
    path,
    source,
    sampleCapable: sampleCapable(kind, platform),
  };
}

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

const BLOCK_BEGIN = "# >>> dsh-env-general >>>";
const BLOCK_END = "# <<< dsh-env-general <<<";
const ASSIGNMENT_PATTERNS = [
  /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=/u,
  /^\s*set\s+(?:-[A-Za-z]+\s+)+[A-Za-z_][A-Za-z0-9_]*\s+/u,
  /^\s*\$env:[A-Za-z_][A-Za-z0-9_]*\s*=/u,
  /^\s*Set-Item\s+-Path\s+['"]?Env:/iu,
];

/** Count managed assignments without returning their values. */
export function inspectManagedBlock(text: string): { managed: boolean; managedKeys: number } {
  const lines = text.replace(/\r\n?/gu, "\n").split("\n");
  let managed = false;
  let blocks = 0;
  let managedKeys = 0;
  for (let index = 0; index < lines.length;) {
    if (lines[index]!.trim() !== BLOCK_BEGIN) {
      index += 1;
      continue;
    }
    let end = -1;
    for (let probe = index + 1; probe < lines.length; probe += 1) {
      if (lines[probe]!.trim() === BLOCK_END) {
        end = probe;
        break;
      }
    }
    if (end < 0) {
      index += 1;
      continue;
    }
    managed = true;
    blocks += 1;
    for (const line of lines.slice(index + 1, end)) {
      if (!line.trim() || line.trim().startsWith("#")) continue;
      if (ASSIGNMENT_PATTERNS.some((pattern) => pattern.test(line))) managedKeys += 1;
    }
    index = end + 1;
  }
  return { managed: managed && blocks > 0, managedKeys };
}

function groupOfPosixFile(name: string): TerminalProfileGroup {
  if (name === ".profile") return "profile";
  if (name.endsWith(".fish")) return "fish";
  if (name.includes("zsh") || name.includes("zprofile")) return "zsh";
  return "bash";
}

interface ProfileCandidate {
  path: string;
  group: TerminalProfileGroup;
  optional: boolean;
}

function profileCandidates(
  platform: NodeJS.Platform,
  home: string,
  env: NodeJS.ProcessEnv,
): ProfileCandidate[] {
  const candidates: ProfileCandidate[] = [];
  for (const row of POSIX_PROFILE_CANDIDATES) {
    candidates.push({
      path: platform === "win32" ? win32.join(home, row.name) : posix.join(home, row.name),
      group: groupOfPosixFile(row.name),
      // POSIX always writes ~/.profile; Windows only tracks files that exist.
      optional: platform === "win32" || row.name !== ".profile",
    });
  }
  if (platform === "win32") {
    // Use the injected platform's separator so Linux hosts/tests can inspect a
    // Windows profile layout deterministically instead of the host's `join`.
    for (const file of powershellProfileFiles(home, env, win32.join)) {
      const lower = file.toLowerCase();
      candidates.push({
        path: file,
        group: lower.includes("\\windowspowershell\\") ? "windows-powershell" : "powershell-7",
        optional: true,
      });
    }
  }
  return candidates;
}

/**
 * Inspect startup files. Missing optional files are omitted; `.profile` on
 * POSIX is kept as a not-yet-created row because it is the default write
 * target. Values are never returned, only managed-block metadata.
 */
export async function inspectTerminalProfiles(
  options: TerminalProfileDeps = {},
): Promise<TerminalProfileInfo[]> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const exists = options.exists ?? ((file: string) => defaultExists(file, platform));
  const readText = options.readText ?? ((file: string) => readFile(file, "utf8"));
  const writable = platform !== "win32";
  const seen = new Set<string>();
  const out: TerminalProfileInfo[] = [];
  for (const candidate of profileCandidates(platform, home, env)) {
    const key = normalizedPathKey(candidate.path, platform);
    if (seen.has(key)) continue;
    seen.add(key);
    const present = await exists(candidate.path);
    if (!present) {
      if (candidate.optional) continue;
      out.push({
        path: candidate.path,
        group: candidate.group,
        exists: false,
        readable: false,
        writable,
        managed: false,
        managedKeys: 0,
      });
      continue;
    }
    try {
      const text = await readText(candidate.path);
      const block = inspectManagedBlock(text);
      out.push({
        path: candidate.path,
        group: candidate.group,
        exists: true,
        readable: true,
        writable,
        managed: block.managed,
        managedKeys: block.managedKeys,
      });
    } catch (error) {
      out.push({
        path: candidate.path,
        group: candidate.group,
        exists: true,
        readable: false,
        writable,
        managed: false,
        managedKeys: 0,
        reason: messageOf(error),
      });
    }
  }
  return out;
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
