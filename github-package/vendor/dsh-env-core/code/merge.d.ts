import type { EnvEntry, ResolvedValue, ScopeId } from "./types.js";
/** One scope's contribution to resolution, weakest first. */
export interface MergeLayer {
    scope: ScopeId;
    entries: Readonly<Record<string, EnvEntry>>;
}
/** Resolution output plus the keys that were contributed by several layers. */
export interface MergeResult {
    values: Map<string, ResolvedValue>;
    contributors: Map<string, ScopeId[]>;
}
/**
 * Resolve visible entries by applying layers in order.
 * PATH is composed segment-wise; other keys follow their strategy.
 */
export declare function resolveLayers(layers: readonly MergeLayer[], windows?: boolean): MergeResult;
/** Build the resolution result for inspection. */
export declare function mergeLayers(layers: readonly MergeLayer[], windows?: boolean): MergeResult;
