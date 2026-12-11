/**
 * Read-only import of ecosystem version files.
 *
 * The parser never writes the source files. It maps common version pins
 * (`.nvmrc`, `.python-version`, `.tool-versions`, `global.json`, ...) to the
 * runtime families this plugin manages, so a project can be inspected before
 * any scope is changed.
 */
/** File formats understood by the importer. */
export declare const VERSION_FILE_FORMATS: readonly ["nvm", "node-version", "python-version", "ruby-version", "mise", "tool-versions", "rust-toolchain", "global-json", "sdkman", "java-version", "package-json"];
export type VersionFileFormat = (typeof VERSION_FILE_FORMATS)[number];
/** One requested runtime version found in a file. */
export interface VersionPin {
    /** File name relative to the project root. */
    file: string;
    format: VersionFileFormat;
    runtimeId: string;
    /** Raw value as written, before vendor/prefix normalization. */
    raw: string;
    /** Value passed to the version matcher. */
    requested: string;
    /** Additional versions on the same line (tool-versions allows fallbacks). */
    alternatives?: string[];
    /** True when `requested` is a compatibility range, not an installable version. */
    range?: boolean;
    /** One-based line number when the format is line-oriented. */
    line?: number;
    /** A higher-precedence file already pinned this runtime. */
    shadowed?: boolean;
}
/** Result of scanning one project directory. */
export interface VersionFileScan {
    root: string;
    files: Array<{
        file: string;
        format: VersionFileFormat;
    }>;
    pins: VersionPin[];
    warnings: string[];
}
/** Parse a single version file. */
export declare function parseVersionFile(file: string, format: VersionFileFormat, text: string): {
    pins: VersionPin[];
    warnings: string[];
};
/**
 * Bounded streaming preview cap. A read-only preview never loads an arbitrarily
 * large project file into memory: it streams at most this many bytes. Files
 * within the cap parse in full; larger line-oriented files parse their leading
 * complete lines, while larger structured (JSON/TOML) documents are skipped
 * because a partial parse would be unsafe.
 */
export declare const VERSION_FILE_PREVIEW_BYTES: number;
/** Read every known version file under `root`; missing files are skipped. */
export declare function scanVersionFiles(root: string): Promise<VersionFileScan>;
