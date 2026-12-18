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
}
/** Options accepted by {@link guardSystemWrite}. */
export interface GuardOptions {
    limits?: SafetyLimits;
    protectCriticalKeys?: boolean;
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
export interface PathFinding {
    code: "relative-segment" | "quoted-segment" | "expandable-segment" | "staging-directory" | "duplicate-segment" | "empty-segment" | "missing-directory" | "world-writable-directory" | "too-long";
    detail: string;
}
/** Values-free PATH inspection used by the safety report. */
export interface PathInspection {
    segments: number;
    bytes: number;
    risk: PathRisk;
    findings: PathFinding[];
}
/** Injectable stat for hermetic tests. */
export type StatPath = (path: string) => Promise<{
    isDirectory(): boolean;
    mode: number;
}>;
/**
 * Inspect one PATH value without returning secrets or the full value.
 *
 * Findings are ordered by severity so a UI can show the first item. The
 * function reads directory metadata best effort; an unreadable directory is
 * reported as missing instead of failing the whole report.
 */
export declare function inspectPathValue(platform: NodeJS.Platform, value: string, options?: {
    statPath?: StatPath;
    limits?: SafetyLimits;
}): Promise<PathInspection>;
/** One scope's PATH inspection in the safety report. */
export interface ScopePathReport extends PathInspection {
    scope: "user" | "sys";
    present: boolean;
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
}
