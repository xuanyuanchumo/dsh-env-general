/**
 * Project-scope directory matching with a small, deterministic glob dialect.
 * @module dsh-env-core/project
 */

import type { EnvState, ScopeNode } from "./types.js";

function slash(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/+$/u, "");
}

/** Compile one glob pattern (`*`, `**`, `?`); all other regex characters are literal. */
export function globToRegExp(pattern: string): RegExp {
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
  return new RegExp(`^${source}$`, process.platform === "win32" ? "iu" : "u");
}

function isAbsolute(pattern: string): boolean {
  return pattern.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(pattern);
}

/** True when one project node matches the working directory. */
export function projectMatches(node: ScopeNode, cwd: string): boolean {
  if (node.kind !== "project" || !node.origin) return false;
  const origin = slash(node.origin);
  const candidate = slash(cwd);
  if (candidate === origin) return true;
  const globs = node.globs ?? [];
  if (globs.length === 0) return candidate.startsWith(`${origin}/`);
  return globs.some((pattern) => {
    const normalized = slash(pattern);
    if (isAbsolute(normalized)) return globToRegExp(normalized).test(candidate);
    return globToRegExp(`${origin}/${normalized}`).test(candidate);
  });
}

/** Deepest matching project scope for a directory, if any. */
export function matchProjectScope(state: EnvState, cwd: string): ScopeNode | undefined {
  return Object.values(state.scopes)
    .filter((node) => projectMatches(node, cwd))
    .sort((left, right) => (right.origin?.length ?? 0) - (left.origin?.length ?? 0))[0];
}
