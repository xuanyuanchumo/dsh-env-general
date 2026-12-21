import { type WriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { execFile } from "node:child_process";
import { EnvError } from "dsh-env-core";
import type { SourceSignatureSpec } from "./types.js";
declare const execFileAsync: typeof execFile.__promisify__;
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
/** Remove stale or oversized `.part` files in one cache directory; returns deleted count. */
export declare function sweepPartials(dir: string, options?: {
    maxAgeMs?: number;
    maxBytes?: number;
}): Promise<number>;
/**
 * Whether an error reports exhausted storage, either as an errno code or as
 * text printed by `tar` on stderr.
 */
export declare function isDiskFullError(error: unknown): boolean;
/**
 * Classify a failure raised while writing or publishing the local target file.
 *
 * Returns `E_DISK_FULL` for exhausted storage, `E_FS_WRITE_FAILED` for other
 * local write errors (permissions, a directory in the way, a writer closed
 * before finish), and `undefined` for network/stream errors that must keep the
 * retryable `E_NETWORK` meaning.
 */
export declare function localWriteError(error: unknown): EnvError | undefined;
/**
 * Whether a failed source attempt ends the whole install instead of falling
 * through to the next mirror: a cancelled caller, a full disk, or an unwritable
 * local destination would fail identically for every remaining source.
 */
export declare function isFatalTransferError(error: unknown, aborted: boolean): boolean;
/**
 * Move a finished `.part` file onto its final target, replacing an older file.
 * Failures from the local rename are classified like write failures (a missing
 * part file or a rename across volumes); an `E_FS_REMOVE_FAILED` raised while
 * clearing the old target already carries its own actionable contract and is
 * rethrown unchanged.
 */
export declare function publishPartial(part: string, target: string): Promise<void>;
/**
 * Download a URL to a file and return its size. Supports HTTP Range resume,
 * bounded retries with resume, and a streaming byte cap.
 *
 * A retry reuses the `.part` file when a checksum is known, so a dropped
 * connection costs one round trip instead of the whole archive. `maxBytes`
 * protects the disk from a server that keeps streaming: the cap is enforced
 * per chunk, not after the file grew to its final size.
 */
export declare function download(url: string, target: string, options: {
    timeoutMs: number;
    signal?: AbortSignal;
    expectedSha256?: string;
    expectedSha512?: string;
    /** Optional detached signature over the archive's SHA-256 digest. */
    signature?: SourceSignatureSpec;
    resume?: boolean;
    /** Delete a `.part` older than this before resuming; 0 disables the age check. */
    partialMaxAgeMs?: number;
    /** Delete a `.part` larger than this before resuming; 0 disables the size check. */
    partialMaxBytes?: number;
    /** Hard cap on the downloaded size; 0 disables. */
    maxBytes?: number;
    /** Extra attempts after a retryable network failure. */
    retries?: number;
    /** Backoff between attempts; tests shorten it. */
    retryDelayMs?: number;
    /** Free-space probe for the destination directory; tests inject a fixed value. */
    diskFree?: (dir: string) => Promise<number | undefined>;
    onProgress?: (received: number, total?: number) => void;
}): Promise<number>;
/**
 * Pipe a response body into the target file while keeping every byte the
 * client already accepted when the body fails mid-stream.
 *
 * `stream.pipeline` destroys the destination on the first error, which drops
 * chunks that were handed to the write stream but not yet flushed to disk; the
 * `.part` file then stays empty even though the transfer received data, so the
 * next attempt has to download those bytes again. Here a source error ends the
 * transform and waits for the write stream to finish flushing before the error
 * is reported. A local failure (cap violation, disk error) still destroys the
 * writer so a rejected file is never kept.
 *
 * @param source response body stream
 * @param transform byte-counting transform between source and writer
 * @param writer `.part` or target file write stream
 * @returns resolves once the writer finished; rejects with the first error
 *   after the bytes accepted so far have been flushed or discarded
 */
export declare function pipeResponseToFile(source: Readable, transform: Transform, writer: WriteStream): Promise<void>;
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
/**
 * Reject archive member names that could escape the staging directory or, on
 * Windows, resolve to a device/alternate-data-stream path. The `windows` flag
 * is injectable so POSIX tests can exercise the Windows rules deterministically.
 */
export declare function assertSafeEntryName(name: string, windows?: boolean): void;
/** Whether a link at `linkPath` whose raw target is `link` leaves `root`. */
export declare function symlinkEscapes(root: string, linkPath: string, link: string): boolean;
/** Reject symlinks whose resolved target lies outside the staging directory. */
export declare function assertContainedSymlinks(root: string): Promise<void>;
/** Extract an archive into `target` and strip a single top-level directory. */
export declare function extractArchive(archive: string, target: string, options?: {
    run?: typeof execFileAsync;
    remove?: (path: string) => Promise<void>;
}): Promise<void>;
export {};
