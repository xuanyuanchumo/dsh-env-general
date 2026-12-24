import { type SafetyLimits } from "./safety-base.js";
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
export declare function emptySegmentCount(value: string, windows: boolean): number;
/** Remove one matching pair of surrounding quotes from a PATH segment. */
export declare function stripQuotes(segment: string): string;
export declare function guardPathTransition(platform: NodeJS.Platform, before: Readonly<Record<string, string>>, nextValue: string, limits: SafetyLimits, options?: {
    allowPathShrink?: boolean;
}): string[];
export declare function isStaging(segment: string, windows: boolean): boolean;
/** True when `candidate` is `root` itself or lives underneath it. */
export declare function isWithinDirectory(candidate: string, root: string, windows: boolean): boolean;
export declare function hasExpansion(segment: string, windows: boolean): boolean;
export declare function relativeKind(segment: string, windows: boolean): boolean;
