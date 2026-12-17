import type { ChangePlan, DiffItem, EnvEntry, EnvKind, EnvOp, EnvState, PathLedger, ScopeId, SetOptions, Strategy } from "./types.js";
/** Strategies the merge model understands. */
export declare const STRATEGIES: readonly Strategy[];
/** Entry kinds the merge model understands. */
export declare const ENV_KINDS: readonly EnvKind[];
/** True when a stored value can be used as a merge strategy. */
export declare function isStrategy(value: unknown): value is Strategy;
/** True when a stored value can be used as an entry kind. */
export declare function isEnvKind(value: unknown): value is EnvKind;
/** True when `key` is a portable environment variable name. */
export declare function isValidKey(key: unknown): key is string;
/** True when `value` fits the single-line environment contract. */
export declare function isValidValue(value: unknown): value is string;
/** Validate and normalize an entry key. */
export declare function validateKey(key: string): string;
/** Validate a value against size and NUL constraints. */
export declare function validateValue(value: string): string;
/**
 * Build one entry from user input.
 *
 * Validation happens here, at the single write boundary, so a malformed
 * strategy/kind can never reach `resolveLayers`: an unknown strategy would
 * otherwise make every read of that scope throw and poison the whole scope.
 */
export declare function createEntry(key: string, value: string, options?: SetOptions): EnvEntry;
/** Apply plan operations to one scope's entries, returning a new map. */
export declare function applyOps(entries: Readonly<Record<string, EnvEntry>>, ops: readonly EnvOp[]): Record<string, EnvEntry>;
/** One side of a resolved diff; `secret` covers interpolated secret material. */
export interface DiffValue {
    key: string;
    value: string;
    kind?: string;
    secret?: boolean;
}
/** Compare two resolved value maps. */
export declare function diffValues(before: ReadonlyMap<string, DiffValue>, after: ReadonlyMap<string, DiffValue>): DiffItem[];
/** Create an immutable plan for a scope. `now` lets callers share one clock. */
export declare function createPlan(state: EnvState, scope: ScopeId, ops: EnvOp[], diff: DiffItem[], actor: string, ttlMs?: number, ledger?: PathLedger, now?: Date): ChangePlan;
