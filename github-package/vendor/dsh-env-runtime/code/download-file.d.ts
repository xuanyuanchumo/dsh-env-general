/**
 * Free-space reserve for chunked responses whose total size is unknown.
 * Known-length downloads compare against the announced length; unknown ones
 * keep this safety margin so a response without Content-Length cannot consume
 * the last bytes of the destination volume before failing.
 */
export declare const UNKNOWN_LENGTH_FREE_RESERVE_BYTES: number;
/** Bytes written between free-space probes during an unknown-length transfer. */
export declare const DISK_MONITOR_INTERVAL_BYTES: number;
/** Hash one file with SHA-256. */
export declare function sha256File(file: string): Promise<string>;
/** Hash one file with SHA-512, used by npm registry integrity metadata. */
export declare function sha512File(file: string): Promise<string>;
/** Stable `.part` path for one URL and target, so different sources never mix bytes. */
export declare function partialPath(url: string, target: string): string;
/** Derive a safe cache filename from a URL, ignoring query and fragment. */
export declare function archiveNameFor(url: string, fallback: string): string;
/** Parse a non-negative safe-integer Content-Length; malformed values mean "unknown". */
export declare function parseContentLength(header: string | null | undefined): number | undefined;
/** One validated `Content-Range: bytes start-end/total` response header. */
export interface ByteContentRange {
    start: number;
    end: number;
    /** Absent when the server sent `*` instead of a complete length. */
    total?: number;
}
/** Strictly parse a single-range `Content-Range`; malformed values return undefined. */
export declare function parseContentRange(header: string | null | undefined): ByteContentRange | undefined;
/** Display label for transfer messages: strips query/fragment credentials from the URL. */
export declare function transferLabel(url: string): string;
/** Remove stale or oversized `.part` files in one cache directory; returns deleted count. */
export declare function sweepPartials(dir: string, options?: {
    maxAgeMs?: number;
    maxBytes?: number;
}): Promise<number>;
/**
 * Create the destination directory before a transfer starts. Pure local
 * failures are classified like write failures; anything else propagates
 * unchanged.
 */
export declare function ensureTargetDir(dir: string): Promise<void>;
/**
 * Move a finished `.part` file onto its final target, replacing an older file.
 * Failures from the local rename are classified like write failures (a missing
 * part file or a rename across volumes); an `E_FS_REMOVE_FAILED` raised while
 * clearing the old target already carries its own actionable contract and is
 * rethrown unchanged.
 */
export declare function publishPartial(part: string, target: string): Promise<void>;
/** Free bytes available to the current user under `dir`, or `undefined` when unknown. */
export declare function defaultDiskFree(dir: string): Promise<number | undefined>;
/**
 * Download a URL to a file and return its size. Supports HTTP Range resume,
 * bounded retries with resume, and a streaming byte cap.
 *
 * A retry reuses the `.part` file when a checksum is known, so a dropped
 * connection costs one round trip instead of the whole archive. `maxBytes`
 * protects the disk from a server that keeps streaming: the cap is enforced
 * per chunk, not after the file grew to its final size.
 */
