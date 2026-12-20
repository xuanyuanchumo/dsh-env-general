/**
 * Project-scope directory matching with a small, deterministic glob dialect.
 * @module dsh-env-core/project
 */
import type { EnvState, ScopeNode } from "./types.js";
/** Compile one glob pattern (`*`, `**`, `?`); all other regex characters are literal. */
export declare function globToRegExp(pattern: string, windows?: boolean): RegExp;
/**
 * True when one project node matches the working directory.
 *
 * Windows paths are case-insensitive everywhere — the equality check, the
 * no-glob prefix check and glob matching — because the host may report a cwd
 * with different drive or directory casing than the bound origin. `windows`
 * stays injectable so both platforms are testable from either host.
 */
export declare function projectMatches(node: ScopeNode, cwd: string, windows?: boolean): boolean;
/** Deepest matching project scope for a directory, if any. */
export declare function matchProjectScope(state: EnvState, cwd: string, windows?: boolean): ScopeNode | undefined;
