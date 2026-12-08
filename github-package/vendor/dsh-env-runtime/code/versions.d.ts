/** Extract the first semantic version from text. */
export declare function parseVersion(text: string): string | undefined;
/** Compare two semantic versions; returns -1, 0 or 1. */
export declare function compareVersions(a: string, b: string): number;
/** Sort versions from newest to oldest. */
export declare function sortVersions<T extends {
    version: string;
}>(rows: T[]): T[];
