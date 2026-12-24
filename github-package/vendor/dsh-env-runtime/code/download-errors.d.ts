import { EnvError } from "dsh-env-core";
/** Thrown when a response body exceeds the caller's byte cap. */
export declare class DownloadTooLarge extends Error {
    readonly cap: number;
    constructor(cap: number);
}
/** Retryable network failures; a checksum or size failure is decided, not flaky. */
export declare function retryable(error: unknown): boolean;
/** Wait between attempts without ignoring a cancelled caller. */
export declare function pause(ms: number, signal?: AbortSignal): Promise<void>;
/** Message used when the destination stream closes before it finished flushing. */
export declare const WRITE_CLOSED_MESSAGE = "write stream closed before finish";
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
