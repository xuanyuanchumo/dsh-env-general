/** Hard cap for one index response body; protects memory from runaway indexes. */
export declare const MAX_SOURCE_INDEX_BYTES: number;
/**
 * Hard cap for parsed index rows. The byte cap bounds the wire payload; this
 * bounds the row objects kept in memory and cached. Legitimate runtime indexes
 * list hundreds to a few thousand versions, far below this limit.
 */
export declare const MAX_SOURCE_INDEX_ROWS = 50000;
/**
 * Hard cap for HTML anchors examined by the link parser, and the window each
 * anchor's tag and inner text may span. Together they bound the parser to
 * linear work: without them, dense unclosed anchors make the lazy inner-text
 * scan quadratic over the payload.
 */
export declare const MAX_HTML_INDEX_ANCHORS = 50000;
export declare const HTML_ANCHOR_WINDOW = 4096;
/** Append one parsed row, failing fast once the row cap is reached. */
export declare function pushRow(rows: IndexEntry[], entry: IndexEntry): void;
export declare const URL_SCHEME: RegExp;
/**
 * Return the safe download URL for one index row, resolving relative rows
 * against the source URL when available. Absolute non-http(s) schemes
 * (`file:`, `ftp:`, `data:`) are dropped so an untrusted index cannot make the
 * downloader leave HTTP(S). Relative rows without a base are preserved for
 * callers that parse fixtures; the downloader rejects them at transfer time.
 */
export declare function normalizeIndexUrl(value: string, base?: string): string | undefined;
export declare function finishIndex(rows: IndexEntry[], sourceUrl?: string): IndexEntry[];
/** One row of a version index. */
export interface IndexEntry {
    version: string;
    url: string;
    sha256?: string;
    sha512?: string;
    size?: number;
    /** npm `bin` map from the packument; scripts are relative to the package root. */
    bin?: Record<string, string>;
    /** Node-style LTS codename, or a boolean when the index only exposes a flag. */
    lts?: string | boolean;
    /** Optional release channel, for example `latest` or `nightly`. */
    channel?: string;
}
export interface NodeFile {
    filename?: string;
    url?: string;
    sha256?: string;
    size?: number;
}
export declare const NODE_OS: Record<string, string>;
export declare const NODE_ARCH: Record<string, string>;
export declare const GO_OS: Record<string, string>;
export declare const GO_ARCH: Record<string, string>;
export declare const ARCHIVE_PATH: RegExp;
export declare const ARCHIVE_TEXT: RegExp;
export declare const GITHUB_PLATFORM_TOKENS: Record<string, readonly string[]>;
export declare const GITHUB_ARCH_TOKENS: Record<string, readonly string[]>;
/** True when `value` names one of the supported index formats. */
