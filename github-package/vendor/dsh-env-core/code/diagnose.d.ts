import type { Diagnostic, EnvState, ScopeId } from "./types.js";
/** Inspect one scope for the four supported conflict classes. */
export declare function diagnoseScope(state: EnvState, scope: ScopeId): Diagnostic[];
/** Inspect every known scope. */
export declare function diagnoseAll(state: EnvState): Diagnostic[];
