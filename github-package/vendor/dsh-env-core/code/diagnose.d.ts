import { type ActiveScopes } from "./scopes.js";
import type { Diagnostic, EnvState, ScopeId } from "./types.js";
/** Inspect one scope for the four supported conflict classes. */
export declare function diagnoseScope(state: EnvState, scope: ScopeId, active?: ActiveScopes, windows?: boolean): Diagnostic[];
/** Inspect every known scope. */
export declare function diagnoseAll(state: EnvState, active?: ActiveScopes, windows?: boolean): Diagnostic[];
