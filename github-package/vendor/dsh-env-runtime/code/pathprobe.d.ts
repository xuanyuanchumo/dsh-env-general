import type { RuntimeSpec } from "./types.js";
/** Scope of a PATH value that participates in probing. */
export type PathScopeId = "process" | "user" | "sys";
/** Where a segment came from: an OS scope, or a manually added directory. */
export type PathOrigin = PathScopeId | "manual";
/** Every scope a probe may read. */
export declare const PATH_SCOPES: readonly PathScopeId[];
/** Runner used to execute a version command; injected by tests. */
export type VersionRunner = (binary: string, args: readonly string[], timeoutMs: number, options?: {
    hidden?: boolean;
}) => Promise<string>;
/** One PATH value supplied to the prober. */
export interface PathValue {
    source: PathScopeId;
    /** Raw text, still containing `%VAR%` or `$VAR` placeholders. */
    value?: string;
    /** False when the scope could not be read at all. */
    available?: boolean;
    reason?: string;
}
/** One runtime found inside a directory. */
export interface RuntimeHit {
    runtimeId: string;
    /** Executable file name as it appears in the directory. */
    exe: string;
    /** Version reported by the binary, or inferred from the directory name. */
    version?: string;
    /** True when `version` came from running the binary. */
    verified: boolean;
    /** True when an earlier PATH segment already provides the same runtime. */
    shadowed: boolean;
    /** Directory version (from folder names) when it could be inferred. */
    folderVersion?: string;
    /** Probe failure for this hit, for example a timeout. */
    error?: string;
}
/** One PATH segment after expansion and probing. */
export interface PathSegmentView {
    index: number;
    source: PathOrigin;
    raw: string;
    dir: string;
    exists: boolean;
    isDirectory: boolean;
    /** True when the same source lists this directory twice. */
    duplicate: boolean;
    /** Other scopes that list the same directory (process is often a merge). */
    sharedWith?: PathOrigin[];
    /** Runtime id whose managed segment this directory belongs to, if any. */
    managedBy?: string;
    /** True for a configured companion segment (Rust CARGO_HOME/bin, Python Scripts). */
    companion?: boolean;
    hits: RuntimeHit[];
}
/** Multiple segments provide the same runtime. */
export interface PathConflict {
    runtimeId: string;
    /** C_ver when the directories report different versions, C_dup otherwise. */
    code: "C_ver" | "C_dup";
    segments: number[];
    versions: string[];
    message: string;
    /** True when the first hit already carries the highest detected version. */
    autoFixable: boolean;
}
/** Outcome of probing every selected PATH scope plus manual roots. */
export interface PathProbeResult {
    platform: "win32" | "posix";
    sources: Array<{
        source: PathScopeId;
        available: boolean;
        reason?: string;
        count: number;
    }>;
    segments: PathSegmentView[];
    conflicts: PathConflict[];
    warnings: string[];
    summary: {
        segments: number;
        missing: number;
        duplicates: number;
        runtimes: number;
        shadowed: number;
    };
}
/** Input of {@link probePath}. */
export interface ProbeInput {
    paths: readonly PathValue[];
    /** Directories the user picked by hand; each is probed as one segment. */
    manualRoots?: readonly string[];
    specs: readonly RuntimeSpec[];
    /** Run each found binary to read its real version. */
    verify?: boolean;
    timeoutMs?: number;
    /** Wall-clock budget for executing binaries; beyond it versions come from folder names. */
    budgetMs?: number;
    /** Hard cap on how many binaries one probe may execute. */
    maxVerifyRuns?: number;
    windows?: boolean;
    env?: Record<string, string | undefined>;
    /** runtimeId -> managed PATH segment, used to flag plugin-owned entries. */
    managed?: Record<string, string>;
    /** runtimeId -> companion executable dirs that belong to the same family. */
    companions?: Record<string, readonly string[]>;
    runner?: VersionRunner;
}
/** Find the runtime executables that a directory contains. */
export declare function matchExecutables(dir: string, specs: readonly RuntimeSpec[], windows: boolean): Promise<Array<{
    spec: RuntimeSpec;
    exe: string;
}>>;
/** Probe one directory: existence plus every runtime executable inside it. */
export declare function probeDirectory(dir: string, specs: readonly RuntimeSpec[], options?: {
    verify?: boolean;
    timeoutMs?: number;
    windows?: boolean;
    runner?: VersionRunner;
    /** Asked before every binary execution so callers can cap the total cost. */
    verifyGuard?: () => boolean;
}): Promise<{
    exists: boolean;
    isDirectory: boolean;
    hits: RuntimeHit[];
}>;
/**
 * Probe the selected PATH scopes and manual roots, then report per-runtime
 * shadowing and multi-version conflicts.
 */
export declare function probePath(input: ProbeInput): Promise<PathProbeResult>;
export { cleanPathSegment, exeDirOf, exeNames, exeSubdirOf, expandPathValue, folderVersion, renderPathSegment, runVersionCommand, } from "./pathprobe-utils.js";
