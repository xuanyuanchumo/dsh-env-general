// R43: managed-block and startup-profile inspection without exposing values.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { POSIX_PROFILE_CANDIDATES } from "./posix.js";
import { powershellProfileFiles } from "./shell-profiles.js";
import {
  defaultExists,
  messageOf,
  normalizedPathKey,
  type TerminalProfileDeps,
  type TerminalProfileGroup,
  type TerminalProfileInfo,
} from "./terminal-shared.js";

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
