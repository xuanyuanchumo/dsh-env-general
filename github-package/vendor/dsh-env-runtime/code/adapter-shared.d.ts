export declare const MAX_VERSION_CHARS = 128;
/** Reject ids that could escape a version directory or look like a flag. */
export declare function isSafeVersion(version: string): boolean;
export declare function lines(text: string): string[];
