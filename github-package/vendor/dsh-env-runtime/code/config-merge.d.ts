import type { RuntimeDoc } from "./types.js";
import type { RuntimeJobView } from "./jobs.js";
/** Configuration half of the runtime document; job history has its own merge. */
export type RuntimeConfig = Omit<RuntimeDoc, "jobs">;
/** One overlapping field that needs a human decision after a concurrent save. */
export interface ConfigConflictField {
    /** Dot/bracket path, e.g. `sources.node[mirror].url`. */
    path: string;
    /** JSON preview of the loaded baseline, the in-memory value and disk value. */
    base: string;
    mine: string;
    disk: string;
}
/** Error details returned with `E_STATE_INCONSISTENT` for a config conflict. */
export interface ConfigConflictDetails {
    conflicts: ConfigConflictField[];
}
/** Per-field resolution supplied by the panel. */
export type ConfigConflictChoices = Record<string, "mine" | "disk">;
/** Deep, JSON-safe copy of the configuration half of a runtime document. */
export declare function configOf(doc: RuntimeDoc): RuntimeConfig;
/** Fingerprint everything except the mergeable job history. */
export declare function configFingerprint(doc: RuntimeDoc): string;
/** Merge the configuration halves; conflicts list overlapping field paths. */
export declare function mergeConfig(base: RuntimeConfig, memory: RuntimeConfig, disk: RuntimeConfig, choices?: ConfigConflictChoices): {
    value: RuntimeConfig;
    conflicts: ConfigConflictField[];
};
/** Pick the more advanced record when merging job history from two processes. */
export declare function preferredJob(left: RuntimeJobView, right: RuntimeJobView): RuntimeJobView;
