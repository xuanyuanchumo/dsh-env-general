import { type SourceSignatureMetadata } from "./signature.js";
import type { SourceSpec } from "./types.js";
import { type IndexEntry } from "./source-parser.js";
export { isSourceFormat, MAX_HTML_INDEX_ANCHORS, MAX_SOURCE_INDEX_BYTES, MAX_SOURCE_INDEX_ROWS, parseIndex, type IndexEntry, } from "./source-parser.js";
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
