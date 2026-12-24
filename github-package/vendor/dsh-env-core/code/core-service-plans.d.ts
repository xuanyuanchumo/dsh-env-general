import type { ChangePlan, DiffItem, EnvOp, PathLedger, SetOptions } from "./types.js";
import type { CoreServiceHost } from "./core-service-host.js";
/** Drop a staged plan without touching entries; returns whether it existed. */
export declare function discardPlan(host: CoreServiceHost, planId: string): Promise<boolean>;
/** Stage one entry write; returns a plan that must be applied. */
export declare function planSet(host: CoreServiceHost, scope: string, key: string, value: string, options?: SetOptions): Promise<ChangePlan>;
/** Stage one or more removals. */
export declare function planUnset(host: CoreServiceHost, scope: string, keys: readonly string[], actor?: string): Promise<ChangePlan>;
/** Compute the diff a patch would produce without storing a plan. */
export declare function preview(host: CoreServiceHost, scope: string, patch: Record<string, string | null>, options?: SetOptions): Promise<DiffItem[]>;
/** Stage several entry writes in one revision-safe plan. */
export declare function planBatch(host: CoreServiceHost, scope: string, values: Record<string, string>, options?: SetOptions & {
    managed?: Record<string, string>;
    order?: readonly string[];
}): Promise<ChangePlan>;
/** Stage an arbitrary set of validated operations in one revision-safe plan. */
export declare function planOps(host: CoreServiceHost, scope: string, ops: EnvOp[], actor?: string, ledger?: PathLedger): Promise<ChangePlan>;
/** Parse a `.env` document and stage every record as one plan. */
export declare function importEnv(host: CoreServiceHost, scope: string, content: string, options?: SetOptions & {
    actor?: string;
}): Promise<{
    plan: ChangePlan;
    count: number;
    keys: string[];
}>;
/**
 * Stage the safe, reversible part of a repair: case duplicates in one scope,
 * duplicate PATH segments and ledger entries whose directory disappeared.
 * Ambiguous precedence (C_shadow / C_amb) is reported, not rewritten.
 */
export declare function fixIssues(host: CoreServiceHost, scope: string): Promise<{
    plan?: ChangePlan;
    actions: string[];
}>;
/** Stage a PATH rewrite that replaces managed segments. */
export declare function planPath(host: CoreServiceHost, scope: string, value: string, managed: Record<string, string>, order: readonly string[], actor?: string): Promise<ChangePlan>;
/** Read a staged plan. */
export declare function getPlan(host: CoreServiceHost, planId: string): Promise<ChangePlan>;
