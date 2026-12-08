import type { SourceFormat, SourceSpec } from "./types.js";
/** One row of a version index. */
export interface IndexEntry {
    version: string;
    url: string;
    sha256?: string;
    size?: number;
}
/** Parse one index payload into normalized entries. */
export declare function parseIndex(format: SourceFormat, payload: string, platform?: NodeJS.Platform, arch?: string): IndexEntry[];
/** Fetch and parse one source index. */
export declare function fetchIndex(source: SourceSpec, timeoutMs: number, signal?: AbortSignal): Promise<IndexEntry[]>;
