export { archiveNameFor, parseContentLength, parseContentRange, partialPath, publishPartial, sha256File, sha512File, sweepPartials, type ByteContentRange, } from "./download-file.js";
export { download, pipeResponseToFile } from "./download-transfer.js";
export { isDiskFullError, isFatalTransferError, localWriteError } from "./download-errors.js";
/** Cache sweep counters. */
export interface CacheSweepResult {
    /** Files deleted in this sweep. */
    removed: number;
    /** Bytes reclaimed by this sweep. */
    bytes: number;
}
/**
 * Sweep a runtime download cache.
 *
 * Two leaks are possible and both are bounded here: stale `.part` files from
 * interrupted downloads, and complete archives left behind when a process died
 * between download and extraction. `maxTotalBytes` evicts oldest-first but
 * never touches a file younger than `minAgeMs`, so two concurrent installs of
 * different versions cannot delete each other's fresh archive.
 */
export declare function sweepCache(dir: string, options?: {
    maxAgeMs?: number;
    maxBytes?: number;
    maxTotalBytes?: number;
    minAgeMs?: number;
}): Promise<CacheSweepResult>;
export { assertContainedSymlinks, assertSafeEntryName, extractArchive, symlinkEscapes, } from "./archive.js";
