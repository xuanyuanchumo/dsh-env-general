/**
 * Safety guards for operating-system environment writes.
 *
 * Every OS write passes two independent layers:
 *
 * 1. Pre-write guard: rejects writes that would damage the machine or turn an
 *    environment value into an injection vector. It never inspects the whole
 *    scope; it only judges the keys this write touches, plus the invariants a
 *    PATH transition must keep.
 * 2. Read-back verification: the caller re-reads the scope and compares every
 *    written key, so a provider that silently truncates or rewrites a value is
 *    detected and rolled back.
 *
 * The guard is deliberately conservative: it can only block, never repair.
 * Repairs belong to the reconciliation layer, which is auditable and planned.
 */
/** Windows keys that may legitimately store a REG_EXPAND_SZ reference. */
export declare const WINDOWS_EXPANDABLE_KEYS: readonly ["PATH", "PSModulePath"];
/** True when a Windows variable is allowed to expand `%NAME%` references. */
export declare function isExpandableWindowsKey(key: string): boolean;
/** Largest single environment value the Windows environment block accepts. */
export declare const MAX_OS_VALUE_BYTES = 32767;
/** PATH shares the environment-block limit; the warning line protects legacy tools. */
export declare const MAX_PATH_BYTES = 32767;
/** Legacy tooling truncates PATH near 8 KiB; crossing it is worth a warning. */
export declare const WARN_PATH_BYTES = 8191;
/** Limits a caller may lower for tests; production uses the defaults. */
export interface SafetyLimits {
    maxValueBytes: number;
    maxPathBytes: number;
    warnPathBytes: number;
}
/** Default limits shared by the guard and the report. */
export declare const DEFAULT_SAFETY_LIMITS: SafetyLimits;
/** Keys protected on this platform, in declaration order. */
export declare function protectedKeys(platform: NodeJS.Platform): readonly string[];
/** True when this plugin refuses to change `key`. */
export declare function isProtectedKey(platform: NodeJS.Platform, key: string): boolean;
/** One write request; structurally identical to the system service contract. */
export interface GuardedWrite {
    set: Record<string, string>;
    unset: readonly string[];
    /**
     * Explicit opt-in for an intentional large PATH shrink (snapshot restore or
     * user-confirmed replace). Runtime activation and merged syncs leave it
     * unset so a broken merge can never truncate the OS PATH silently.
     */
    allowPathShrink?: boolean;
}
/** Options accepted by {@link guardSystemWrite}. */
export interface GuardOptions {
    limits?: SafetyLimits;
    protectCriticalKeys?: boolean;
    /** See {@link GuardedWrite.allowPathShrink}. */
    allowPathShrink?: boolean;
}
/**
 * Validate one OS write against the safety policy.
 *
 * Returns human-readable warnings for conditions that should be surfaced but
 * must not block a legitimate write. Throws `E_UNSAFE_WRITE` for conditions
 * that can break the machine or inject code.
 */
export declare function guardSystemWrite(platform: NodeJS.Platform, changes: GuardedWrite, before?: Readonly<Record<string, string>>, options?: GuardOptions): string[];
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
