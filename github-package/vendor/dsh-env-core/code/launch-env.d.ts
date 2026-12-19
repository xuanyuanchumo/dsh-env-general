/**
 * Read-only provenance for the host launcher's layered environment snapshot.
 *
 * The host publishes `ctx.launchEnvironment` with `get()` and
 * `getFrom(name, sources)` lookups. The snapshot knows which layer supplied a
 * variable (`process`, `project-env`, or `user-env`), but it does not expose an
 * enumeration API. This module queries only caller-supplied variable names and
 * returns source metadata without ever returning variable values.
 *
 * Older hosts may not publish the slot. The probe is structural and optional:
 * callers receive `{ available: false, reason }` and continue without failing.
 *
 * @module dsh-env-core/launch-env
 */
/** Layer ordering used by the host launcher (first match wins). */
export type LaunchEnvironmentSource = "process" | "project-env" | "user-env";
export type LaunchEnvironmentUnavailableReason = "host_unavailable" | "invalid_snapshot" | "lookup_failed";
/** One queried variable. Values are deliberately never included. */
export interface LaunchEnvironmentKeyView {
    /** Variable name exactly as requested. */
    key: string;
    /** True when the snapshot resolves the variable to a string value. */
    found: boolean;
    /** Layer that supplied the value, when found. */
    source?: LaunchEnvironmentSource;
    /** File path for project/user `.env` layers, when supplied. */
    path?: string;
    /** Set only when this individual lookup threw. */
    reason?: "lookup_failed";
}
/** Result of querying a host launch-environment snapshot. */
export interface LaunchEnvironmentView {
    /** True when the host exposed a usable snapshot. */
    available: boolean;
    /** Present when `available` is false. */
    reason?: LaunchEnvironmentUnavailableReason;
    /** True when the host process was launched through SSH (process layer only). */
    ssh?: boolean;
    /** Queried keys in request order; empty when the snapshot is unavailable. */
    keys: LaunchEnvironmentKeyView[];
}
/** Structural snapshot surface used without importing host packages. */
export interface LaunchEnvironmentSnapshotLike {
    get?(name: string): unknown;
    getFrom?(name: string, sources: readonly LaunchEnvironmentSource[]): unknown;
}
/** Options for deterministic tests. */
export interface DescribeLaunchEnvironmentOptions {
    /** Platform used for case-insensitive key deduplication (default: `process.platform`). */
    platform?: NodeJS.Platform;
}
/**
 * Query the optional host launch-environment snapshot for variable provenance.
 *
 * The function never returns values and never throws. Missing host slots,
 * malformed snapshots, and per-key lookup failures are represented in the
 * returned plain data so callers can display a truthful degraded state.
 */
export declare function describeLaunchEnvironment(ctx: unknown, keys: readonly string[], options?: DescribeLaunchEnvironmentOptions): LaunchEnvironmentView;
