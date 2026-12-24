// R43: shared terminal inventory types and small filesystem/path helpers.
import { constants } from "node:fs";
import { access } from "node:fs/promises";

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

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function defaultExists(file: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    await access(file, platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function splitPathList(value: string | undefined, separator: string): string[] {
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

export function normalizedPathKey(file: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? file.replace(/\//gu, "\\").toLowerCase() : file;
}

export function sampleCapable(kind: TerminalShellKind, platform: NodeJS.Platform): boolean {
  if (platform === "win32") return kind === "pwsh" || kind === "windows-powershell";
  return kind === "bash" || kind === "zsh" || kind === "fish" || kind === "sh" || kind === "dash";
}

export function shellInfo(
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
