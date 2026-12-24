import { type WriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import type { SourceSignatureSpec } from "./types.js";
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
