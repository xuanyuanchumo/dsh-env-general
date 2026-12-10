import type { SourceFormat, SourceSpec } from "./types.js";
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
/** Parse one index payload into normalized entries. */
export declare function parseIndex(format: SourceFormat, payload: string, platform?: NodeJS.Platform, arch?: string, sourceUrl?: string): IndexEntry[];
/** Result of one conditional index fetch. */
export interface IndexFetch {
    rows: IndexEntry[];
    etag?: string;
    /** Server accepted If-None-Match; `rows` is empty and callers reuse their cache. */
    notModified: boolean;
}
/** Fetch and parse one source index with optional ETag revalidation. */
export declare function fetchIndexMeta(source: SourceSpec, timeoutMs: number, signal?: AbortSignal, etag?: string): Promise<IndexFetch>;
/** Fetch and parse one source index. */
export declare function fetchIndex(source: SourceSpec, timeoutMs: number, signal?: AbortSignal): Promise<IndexEntry[]>;
