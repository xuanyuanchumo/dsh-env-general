import type { ApplyResult, ChangePlan } from "./types.js";
import type { CoreServiceHost } from "./core-service-host.js";
/** Apply a staged plan. Commits are serialized so one plan applies once. */
export declare function apply(host: CoreServiceHost, planId: string, actor?: string): Promise<ApplyResult>;
export declare function commitPlan(host: CoreServiceHost, planId: string, actor: string): Promise<ApplyResult>;
export declare function emit(host: CoreServiceHost, name: string, payload: unknown): void;
/** Remove duplicate PATH segments in one scope. */
export declare function fixPath(host: CoreServiceHost, scope: string): Promise<ChangePlan | undefined>;
/**
 * Apply one external provider snapshot. The default `replace` mode matches a
 * full provider export and drops unlisted keys; `merge` updates only the keys
 * present in `values`. Vault references are never replaced by plaintext in
 * either mode.
 */
export declare function commitExternal(host: CoreServiceHost, scope: string, values: Record<string, string>, options?: {
    mode?: "replace" | "merge";
}): Promise<number>;
export declare function commitExternalEntries(host: CoreServiceHost, scope: string, values: Record<string, string>, mode: "replace" | "merge"): Promise<number>;
