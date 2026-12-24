import Schema from "@deepseek-ai/schemastery";
import { type RuntimeSpec } from "./types.js";
import type { VersionPin } from "./version-files.js";
/** Plugin configuration. */
export interface Config {
    runtimes: RuntimeSpec[];
    defaultMirror: "official" | "custom";
    offline: boolean;
    dataDir?: string;
    downloadTimeoutMs: number;
    /** Delete a `.part` older than this before resuming; 0 disables the age check. */
    partialMaxAgeMs: number;
    /** Delete a `.part` larger than this before resuming; 0 disables the size check. */
    partialMaxBytes: number;
    /** Hard cap on one archive download; 0 disables. */
    downloadMaxBytes: number;
    /** Extra attempts after a retryable network failure. */
    downloadRetries: number;
    /** Total bytes kept in one runtime's download cache; 0 disables eviction. */
    cacheMaxBytes: number;
    indexTimeoutMs: number;
    /** Timeout for one version probe, in milliseconds. */
    probeTimeoutMs: number;
    /** Wall-clock budget of one PATH probe, in milliseconds. */
    probeBudgetMs: number;
    /** What to do when an index row has no SHA-256. */
    checksumPolicy: "off" | "warn" | "require";
    /** TTL of the installed-version cache, in milliseconds. */
    runtimeCacheMs: number;
    /** Total wait for the runtime.json cross-process lock, in milliseconds. */
    lockTimeoutMs: number;
    /** Age after which an abandoned runtime.json lock may be removed. */
    lockStaleMs: number;
    /** Poll interval while another process holds the runtime.json lock. */
    lockRetryMs: number;
    /** TTL of remote index cache, in milliseconds. */
    indexCacheMs: number;
}
export declare function legacyEnvKeys(spec: RuntimeSpec): string[];
export declare function runtimeFamilyPattern(spec: RuntimeSpec): RegExp;
/** Schemastery schema of {@link Config}. */
export declare const Config: Schema<Config>;
/** What importing one pin would do to a scope. */
export type VersionFileAction = "current" | "use" | "install" | "range-unmatched" | "missing-runtime" | "shadowed";
/** One version pin enriched with local install state. */
export interface VersionFilePreviewRow extends VersionPin {
    installed: boolean;
    resolved?: string;
    current?: string;
    action: VersionFileAction;
    note?: string;
}
/** Read-only result of scanning a project's ecosystem version files. */
export interface VersionFilePreview {
    root: string;
    scope: string;
    files: Array<{
        file: string;
        format: string;
    }>;
    pins: VersionFilePreviewRow[];
    warnings: string[];
}
/** Result of applying the applicable pins. */
export interface VersionFileApplyResult extends VersionFilePreview {
    applied: Array<{
        runtimeId: string;
        version: string;
        scope: string;
    }>;
    skipped: Array<{
        runtimeId: string;
        requested: string;
        reason: string;
    }>;
}
/** Bounded backoff for a failed `runtime.json` save; exhausted stays visible. */
export declare const SAVE_RETRY_DELAYS: readonly [500, 1000, 2000, 4000, 8000];
/** Canonical JSON so key order from disk or memory cannot fake a change. */
export declare function canonicalJson(value: unknown): string;
export { defaultRuntimes } from "./config-defaults.js";
export { configFingerprint, configOf, mergeConfig, preferredJob } from "./config-merge.js";
export type { ConfigConflictChoices, ConfigConflictDetails, ConfigConflictField, RuntimeConfig, } from "./config-merge.js";
