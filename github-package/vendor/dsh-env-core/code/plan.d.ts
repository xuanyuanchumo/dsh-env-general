import type { ChangePlan, DiffItem, EnvEntry, EnvOp, EnvState, PathLedger, ScopeId, SetOptions } from "./types.js";
/** Validate and normalize an entry key. */
export declare function validateKey(key: string): string;
/** Validate a value against size and NUL constraints. */
export declare function validateValue(value: string): string;
/** Build one entry from user input. */
export declare function createEntry(key: string, value: string, options?: SetOptions): EnvEntry;
/** Apply plan operations to one scope's entries, returning a new map. */
export declare function applyOps(entries: Readonly<Record<string, EnvEntry>>, ops: readonly EnvOp[]): Record<string, EnvEntry>;
/** Compare two resolved value maps. */
export declare function diffValues(before: ReadonlyMap<string, {
    key: string;
    value: string;
    kind?: string;
}>, after: ReadonlyMap<string, {
    key: string;
    value: string;
    kind?: string;
}>): DiffItem[];
/** Create an immutable plan for a scope. `now` lets callers share one clock. */
export declare function createPlan(state: EnvState, scope: ScopeId, ops: EnvOp[], diff: DiffItem[], actor: string, ttlMs?: number, ledger?: PathLedger, now?: Date): ChangePlan;
