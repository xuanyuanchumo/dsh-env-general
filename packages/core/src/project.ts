/**
 * Project-scope directory matching with a small, deterministic glob dialect.
 * @module dsh-env-core/project
 */

import type { EnvState, ScopeNode } from "./types.js";

function slash(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/+$/u, "");
}

/** Compile one glob pattern (`*`, `**`, `?`); all other regex characters are literal. */
export function globToRegExp(pattern: string, windows = process.platform === "win32"): RegExp {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        index += 1;
        if (pattern[index + 1] === "/") {
          index += 1;
          source += "(?:.*/)?";
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
      continue;
    }
    if (char === "?") {
      source += "[^/]";
      continue;
    }
    source += char.replace(/[.+^${}()|[\]\\]/gu, "\\$&");
  }
  return new RegExp(`^${source}$`, windows ? "iu" : "u");
}

function isAbsolute(pattern: string): boolean {
  return pattern.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(pattern);
}

/**
 * True when one project node matches the working directory.
 *
 * Windows paths are case-insensitive everywhere — the equality check, the
 * no-glob prefix check and glob matching — because the host may report a cwd
 * with different drive or directory casing than the bound origin. `windows`
 * stays injectable so both platforms are testable from either host.
 */
export function projectMatches(
  node: ScopeNode,
  cwd: string,
  windows = process.platform === "win32",
): boolean {
  if (node.kind !== "project" || !node.origin) return false;
  const fold = (value: string): string => (windows ? value.toLowerCase() : value);
  const origin = fold(slash(node.origin));
  const candidate = fold(slash(cwd));
  if (candidate === origin) return true;
  const globs = node.globs ?? [];
  if (globs.length === 0) return candidate.startsWith(`${origin}/`);
  return globs.some((pattern) => {
    const normalized = slash(pattern);
    if (isAbsolute(normalized)) return globToRegExp(normalized, windows).test(candidate);
    return globToRegExp(`${origin}/${normalized}`, windows).test(candidate);
  });
}

/** Deepest matching project scope for a directory, if any. */
export function matchProjectScope(
  state: EnvState,
  cwd: string,
  windows = process.platform === "win32",
): ScopeNode | undefined {
  return Object.values(state.scopes)
    .filter((node) => projectMatches(node, cwd, windows))
    .sort((left, right) => (right.origin?.length ?? 0) - (left.origin?.length ?? 0))[0];
}
