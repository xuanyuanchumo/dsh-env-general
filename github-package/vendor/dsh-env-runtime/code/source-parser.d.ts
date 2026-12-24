import { type SourceFormat } from "./types.js";
import { type IndexEntry } from "./source-index-shared.js";
export { MAX_HTML_INDEX_ANCHORS, MAX_SOURCE_INDEX_BYTES, MAX_SOURCE_INDEX_ROWS, type IndexEntry, } from "./source-index-shared.js";
export declare function isSourceFormat(value: string): value is SourceFormat;
/** Parse one index payload into normalized entries. */
export declare function parseIndex(format: SourceFormat, payload: string, platform?: NodeJS.Platform, arch?: string, sourceUrl?: string): IndexEntry[];
