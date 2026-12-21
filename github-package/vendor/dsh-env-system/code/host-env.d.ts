/** OS scope whose PATH was synchronized into the host process. */
export type LivePathScope = "user" | "sys";
/** Values-free report of one host-process PATH synchronization. */
export interface LivePathSyncReport {
    updated: boolean;
    added: number;
    removed: number;
    reason?: "path-removal-not-supported" | "empty-target" | "already-current" | "apply-failed";
    warnings?: string[];
}
/** Input for the pure host-process PATH reconciler. */
export interface HostPathPlanInput {
    platform: NodeJS.Platform;
    scope: LivePathScope;
    /** Target scope values before the OS write. */
    before: Readonly<Record<string, string>>;
    /** Successful OS changes (PATH already merged by syncSystemScope). */
    set: Readonly<Record<string, string>>;
    unset: readonly string[];
    /** The running host process environment (or a hermetic test double). */
    hostEnv: NodeJS.ProcessEnv;
    /**
     * Opposite OS scope values when available. Used only to resolve `%VAR%`
     * references and to avoid stripping a segment still supplied by the other
     * scope (Windows user vs. system PATH).
     */
    otherScope?: Readonly<Record<string, string>>;
}
/** Detailed result of planning a host-process PATH update. */
export interface HostPathPlan {
    updated: boolean;
    /** Host environment key to write, preserving its existing case on Windows. */
    pathKey?: string;
    nextPath?: string;
    addedSegments: string[];
    removedSegments: string[];
    reason?: NonNullable<LivePathSyncReport["reason"]>;
    warnings: string[];
}
/**
 * Plan an incremental update of the running host process PATH after a
 * successful OS PATH write. Never rebuilds the whole host PATH: launcher
 * injected entries, the opposite scope and unknown segments are preserved.
 */
export declare function planHostPathSync(input: HostPathPlanInput): HostPathPlan | undefined;
/** Apply a planned PATH update to a host process environment object. */
export declare function applyHostPathPlan(plan: HostPathPlan | undefined, env: NodeJS.ProcessEnv): LivePathSyncReport | undefined;
/** Plan and apply one host-process PATH sync. */
export declare function syncHostPath(input: HostPathPlanInput): LivePathSyncReport | undefined;
