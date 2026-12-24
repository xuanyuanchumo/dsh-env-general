import type { VersionFileFormat, VersionPin } from "./version-files.js";
/** Files scanned in this order; the first pin per runtime wins. */
export declare const FILE_FORMATS: Array<{
    file: string;
    format: VersionFileFormat;
}>;
/** Strip a leading `v` only when it prefixes a numeric version. */
export declare function cleanValue(value: string): string;
/** Extract the numeric core from a vendor-prefixed value such as `temurin-21`. */
export declare function numericVersion(value: string): string;
/**
 * Parse `mise.toml` `[tools]` declarations. Only runtime pins are read; env,
 * tasks, settings and unknown namespaced tools stay untouched. A bare tool
 * name maps through the same aliases as `.tool-versions`.
 */
export declare function parseMise(file: string, text: string): {
    pins: VersionPin[];
    warnings: string[];
};
/** Parse one line-oriented file into pins. */
export declare function parseLines(file: string, format: VersionFileFormat, text: string, runtimeId?: string): {
    pins: VersionPin[];
    warnings: string[];
};
