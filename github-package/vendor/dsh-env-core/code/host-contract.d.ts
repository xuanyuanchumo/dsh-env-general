/**
 * Host capability contract.
 *
 * A plugin can only rely on the host surface it can observe. Version ranges are
 * a proxy for that surface: they are useful for install-time refusal below a
 * tested floor, but an upper bound would make every future host release a
 * deliberate re-release of this plugin even when nothing it uses changed.
 *
 * This module therefore describes *capabilities*, not versions. The declared
 * `engines.dsh` range keeps the floor and leaves the upper bound open; the
 * report below tells the user which host tier is running, which optional
 * services are absent, and what that costs. Behaviour never branches on the
 * version number — only on the probes — so an unlisted 0.4.x host keeps
 * working while the report says it is unverified.
 *
 * @module dsh-env-core/host-contract
 */
/** Compatibility tier of the running host, derived from an exact version when known. */
export type HostTier = "verified" | "forward" | "unverified";
/** One probed host capability. */
export interface HostCapability {
    /** Stable capability id used by diagnostics. */
    id: string;
    /** Whether the plugin cannot mount without it. */
    required: boolean;
    /** Whether the structural probe succeeded. */
    ok: boolean;
    /** What the probe looked for, shown when `ok` is false. */
    detail: string;
}
/** Result of probing the host once. Plain data so it survives lossless JSON. */
export interface HostContractReport {
    /** Exact host version when the host exposes it; omitted otherwise. */
    version?: string;
    /** Compatibility tier; `unverified` never blocks mounting on its own. */
    tier: HostTier;
    /** Ordered capability rows. */
    capabilities: HostCapability[];
    /** Required capability ids that failed; mounting stops when non-empty. */
    missing: string[];
    /** Optional capability ids that failed; features degrade to explicit errors. */
    degraded: string[];
    /** Human notes about tier or degraded features. */
    notes: string[];
    /** ISO timestamp of the probe. */
    checkedAt: string;
}
/** Hosts this release executed against in CI or on a real desktop. */
export declare const VERIFIED_HOSTS: readonly ["0.2.3-alpha.4", "0.3.0-rc.1", "0.3.0-rc.2", "0.3.0-rc.4"];
/** Host minor lines covered by the forward matrix without execution. */
export declare const FORWARD_HOST_LINES: ReadonlyArray<{
    major: number;
    minor: number;
}>;
/** Lowest host version the plugin declares support for. */
export declare const HOST_FLOOR = "0.2.3-alpha.2";
/**
 * Read the exact host version without importing host code.
 *
 * Order: explicit environment keys, then a resolvable host manifest. Desktop
 * builds bundle their packages, and CLI profiles may not carry them, so an
 * absent answer is normal and only makes the tier `unverified`.
 */
export declare function readHostVersion(env?: NodeJS.ProcessEnv, resolve?: (name: string) => string): string | undefined;
/** Classify an exact host version into the compatibility tier. */
export declare function hostTierOf(version?: string): HostTier;
/**
 * Probe the host surface.
 *
 * @param ctx Cordis context of the mounting plugin.
 * @param options Required capability ids beyond the always-required Cordis
 *   primitives, plus an injectable version reader for tests.
 * @returns The report; never throws, so a probe can run on every call.
 */
export declare function probeHostContract(ctx: unknown, options?: {
    required?: readonly string[];
    env?: NodeJS.ProcessEnv;
    resolve?: (name: string) => string;
    now?: () => Date;
}): HostContractReport;
/** One-line summary for logs and health payloads. */
export declare function hostContractSummary(report: HostContractReport): string;
/**
 * Stop mounting when a required capability is missing.
 *
 * Only required rows throw: an absent optional service must degrade instead.
 * The message names the probe and the remedy so a future host rename is
 * diagnosed in one line instead of an obscure constructor failure.
 */
export declare function assertHostContract(report: HostContractReport): void;
