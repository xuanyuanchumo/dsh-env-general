/**
 * Project-scope directory matching with a small, deterministic glob dialect.
 * @module dsh-env-core/project
 */
import type { EnvState, ScopeNode } from "./types.js";
/** Compile one glob pattern (`*`, `**`, `?`); all other regex characters are literal. */
export declare function globToRegExp(pattern: string): RegExp;
/** True when one project node matches the working directory. */
export declare function projectMatches(node: ScopeNode, cwd: string): boolean;
/** Deepest matching project scope for a directory, if any. */
export declare function matchProjectScope(state: EnvState, cwd: string): ScopeNode | undefined;
