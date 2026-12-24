import { type SafetyLimits } from "./safety-base.js";
export { DEFAULT_SAFETY_LIMITS, MAX_OS_VALUE_BYTES, MAX_PATH_BYTES, WARN_PATH_BYTES, WINDOWS_EXPANDABLE_KEYS, isExpandableWindowsKey, isProtectedKey, protectedKeys, type SafetyLimits, } from "./safety-base.js";
export { guardSystemWrite, type GuardOptions, type GuardedWrite } from "./safety-guard.js";
/** Severity of one PATH finding. */
export type PathRisk = "ok" | "warn" | "high";
/** One reason a PATH value is not fully safe. */
export type PathFindingCode = "relative-segment" | "quoted-segment" | "expandable-segment" | "staging-directory" | "duplicate-segment" | "empty-segment" | "missing-directory" | "world-writable-directory" | "linked-directory" | "user-directory" | "hijack-order" | "too-long";
/** One reason a PATH value is not fully safe. */
export interface PathFinding {
    code: PathFindingCode;
    detail: string;
}
/** Values-free PATH inspection used by the safety report. */
export interface PathInspection {
    segments: number;
    bytes: number;
    risk: PathRisk;
    findings: PathFinding[];
}
/**
 * Injectable `lstat`/`stat` probe for hermetic tests. `isSymbolicLink` is
 * optional so older probes keep working; the default probe reports it.
 */
export type StatPath = (path: string) => Promise<{
    isDirectory(): boolean;
    mode: number;
    isSymbolicLink?(): boolean;
}>;
/**
 * Inspect one PATH value without returning secrets or the full value.
 *
 * Findings are ordered by severity so a UI can show the first item. The
 * function reads directory metadata best effort; an unreadable directory is
 * reported as missing instead of failing the whole report.
 *
 * Two findings go beyond the single-segment checks:
 *
 * - `linked-directory`: the directory is a symlink/junction, so its target can
 *   be swapped outside the plugin's control;
 * - `user-directory`: a directory under the user's home or another
 *   user-writable root (including fully expanded `%VAR%`/`$VAR` segments)
 *   appears before the first system directory. It is normally an ordinary
 *   absolute directory, yet the same user (or anything running as that user)
 *   can drop a shadowing binary into it;
 * - `hijack-order`: a risky segment (relative, staging, world-writable, linked
 *   or user-owned) appears before the first system directory, so a hostile
 *   binary there would win name resolution. The report only flags it; it never
 *   reorders user segments by itself.
 */
export declare function inspectPathValue(platform: NodeJS.Platform, value: string, options?: {
    statPath?: StatPath;
    limits?: SafetyLimits;
    homeDir?: string;
    /** Additional user-writable roots; replaces environment-derived roots. */
    userDirs?: readonly string[];
    /** R22: user-writable roots added after the default or explicit roots. */
    extraUserDirs?: readonly string[];
    /** Environment used to expand variable references; defaults to process.env. */
    env?: Readonly<Record<string, string | undefined>>;
}): Promise<PathInspection>;
/** One scope's PATH inspection in the safety report. */
export interface ScopePathReport extends PathInspection {
    scope: "user" | "sys";
    present: boolean;
}
/** Which defence-in-depth layers are active for this provider. */
export interface HardeningLayers {
    /** Pre-write snapshots persisted to the data directory (R1). */
    snapshots: boolean;
    /** Snapshot payloads are encrypted and authenticated at rest (R8). */
    snapshotEncryption: boolean;
    /** Explicit snapshot restore runs through guard + lock (R9). */
    snapshotRestore: boolean;
    /** Scope-level cross-process lock around every write (R3/R10). */
    scopeLock: boolean;
    /** Symlink/junction detection in the PATH report (R6). */
    linkDetection: boolean;
    /** Registry value-type whitelist instead of `%` inference (R2). */
    valueTypeWhitelist: boolean;
    /** Risky/user-owned before-system ordering findings (R7/R12). */
    hijackOrder: boolean;
}
/** Counts of retained snapshots for one scope; values are never included. */
export interface SnapshotSummary {
    scope: "user" | "sys";
    count: number;
    latestAt?: string;
    latestRevision?: number;
}
/** Read-only safety posture returned by `env_os safety`. */
export interface SystemSafetyReport {
    platform: NodeJS.Platform;
    guard: "strict";
    protectedKeys: readonly string[];
    limits: SafetyLimits;
    machineWritable: boolean;
    elevated: boolean;
    risk: PathRisk;
    paths: ScopePathReport[];
    /** Defence-in-depth layers currently active. */
    hardening: HardeningLayers;
    /** Retained snapshot summaries per scope; empty when no data dir exists. */
    snapshots: SnapshotSummary[];
}
