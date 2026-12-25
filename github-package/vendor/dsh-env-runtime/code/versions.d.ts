/** Extract the first semantic version from text. */
export declare function parseVersion(text: string): string | undefined;
/**
 * Parse one exact semantic version whose whole input is the version. Unlike
 * {@link parseVersion}, which extracts a version from arbitrary command output,
 * this rejects ranges and prose (`^1.2.0`, `>=1.2.0`, `foo-1.2.0`).
 */
export declare function parseExactVersion(text: string): string | undefined;
/**
 * Read a version from a vendor directory name that is not full semver.
 * Java `jdk-17`, Python `python310`/`python27` and Go `go1.22` are common
 * layouts; the family is explicit so arbitrary numeric folder names are never
 * guessed as versions. Full semver always wins and is handled by
 * {@link parseVersion}.
 */
export declare function parseVersionName(name: string, runtimeId?: string): string | undefined;
/** Compare two semantic versions; returns -1, 0 or 1. */
export declare function compareVersions(a: string, b: string): number;
/** Sort versions from newest to oldest. */
export declare function sortVersions<T extends {
    version: string;
}>(rows: T[]): T[];
/** One row accepted by {@link selectVersion}. */
export interface VersionCandidate {
    version: string;
    /** Node-style LTS codename, or true when the index only exposes a flag. */
    lts?: string | boolean;
    channel?: string;
}
/** How a version request was interpreted. */
export type VersionMatch = "exact" | "prefix" | "range" | "lts" | "latest" | "stable" | "channel";
/** Resolve `20.11.0`, `20.x`, `lts`, `latest` or a channel against candidate rows. */
export declare function selectVersion<T extends VersionCandidate>(rows: readonly T[], request: string, options?: {
    prerelease?: boolean;
}): {
    row: T;
    matchedBy: VersionMatch;
} | undefined;
