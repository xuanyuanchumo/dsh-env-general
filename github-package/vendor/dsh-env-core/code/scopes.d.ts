import type { EnvState, ScopeId, ScopeKind, ScopeNode } from "./types.js";
/** Fixed precedence of scope kinds; later layers win. */
export declare const SCOPE_ORDER: readonly ScopeKind[];
/** Root scopes every state starts with; parents form the precedence chain. */
export declare const ROOT_SCOPES: readonly ScopeNode[];
/** Split a scope id into kind and name. */
export declare function parseScopeId(id: string): {
    kind: ScopeKind;
    name?: string;
};
/** Canonical form of a scope id. */
export declare function normalizeScopeId(id: string): ScopeId;
/** Rank of a scope kind inside the precedence order. */
export declare function scopeRank(kind: ScopeKind): number;
/** Build a fresh root state. */
export declare function createState(): EnvState;
/** Ensure a scope exists, creating it below its kind parent. */
export declare function ensureScope(state: EnvState, id: string): ScopeNode;
/** Active named scopes injected into deeper chains. */
export interface ActiveScopes {
    profile?: string;
    session?: string;
}
/**
 * Resolve the UI-facing `project` alias to the project activated from the
 * nearest `.dshenv.toml`. A named scope stays addressable as `project:<name>`;
 * without an active project the bare scope remains the generic fallback.
 */
export declare function resolveScopeId(state: EnvState, id: string, activeProject?: EnvState["activeProject"] | null): ScopeId;
/** Ordered ancestry from the weakest existing root to the scope itself. */
export declare function scopeChain(state: EnvState, id: string, active?: ActiveScopes): ScopeNode[];
