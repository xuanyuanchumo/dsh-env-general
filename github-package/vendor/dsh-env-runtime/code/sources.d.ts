import { type SourceSignatureMetadata } from "./signature.js";
import { type SourceFormat, type SourceSpec } from "./types.js";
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
/** True when `value` names one of the supported index formats. */
export declare function isSourceFormat(value: string): value is SourceFormat;
/** Parse one index payload into normalized entries. */
export declare function parseIndex(format: SourceFormat, payload: string, platform?: NodeJS.Platform, arch?: string, sourceUrl?: string): IndexEntry[];
/** Result of one conditional index fetch. */
export interface IndexFetch {
    rows: IndexEntry[];
    etag?: string;
    /** Server accepted If-None-Match; `rows` is empty and callers reuse their cache. */
    notModified: boolean;
    /** Freshness metadata when a manifest signature verified the body. */
    signature?: SourceSignatureMetadata;
}
/** Fetch and parse one source index with optional ETag revalidation. */
export declare function fetchIndexMeta(source: SourceSpec, timeoutMs: number, signal?: AbortSignal, etag?: string): Promise<IndexFetch>;
/** Fetch and parse one source index. */
export declare function fetchIndex(source: SourceSpec, timeoutMs: number, signal?: AbortSignal): Promise<IndexEntry[]>;
