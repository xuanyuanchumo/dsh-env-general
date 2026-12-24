import { EnvError, ErrorCode } from "dsh-env-core";

/** Thrown when a response body exceeds the caller's byte cap. */
export class DownloadTooLarge extends Error {
  constructor(readonly cap: number) {
    super(`download exceeded ${cap} bytes`);
    this.name = "DownloadTooLarge";
  }
}

/** Retryable network failures; a checksum or size failure is decided, not flaky. */
export function retryable(error: unknown): boolean {
  if (!(error instanceof EnvError)) return false;
  if (error.code === ErrorCode.aborted) return false;
  if (error.code !== ErrorCode.network) return false;
  const details = error.details as { status?: unknown; retryable?: unknown } | undefined;
  if (details?.retryable === false) return false;
  const status = details?.status;
  if (typeof status === "number" && status !== 429 && status < 500) return false;
  return true;
}

/** Wait between attempts without ignoring a cancelled caller. */
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new EnvError(ErrorCode.aborted, "download aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new EnvError(ErrorCode.aborted, "download aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Message used when the destination stream closes before it finished flushing. */
export const WRITE_CLOSED_MESSAGE = "write stream closed before finish";

/**
 * Errno codes produced by local file operations while a transfer is written.
 * Socket/DNS codes (ECONNRESET, ETIMEDOUT, ...) stay network failures; only
 * codes a write stream or rename can raise appear here.
 */
const LOCAL_WRITE_CODES = new Set([
  "ENOSPC",
  "EDQUOT",
  "EACCES",
  "EPERM",
  "EISDIR",
  "EROFS",
  "ENOENT",
  "ENOTDIR",
  "EEXIST",
  "EIO",
  "EMFILE",
  "ENFILE",
  "EFBIG",
  "ENAMETOOLONG",
  "ELOOP",
  "EBADF",
  "EINVAL",
  "EXDEV",
  "EBUSY",
]);

const DISK_FULL_PATTERN =
  /no space left on device|not enough space on the disk|enospc|disk full|磁盘空间不足/iu;

/**
 * Whether an error reports exhausted storage, either as an errno code or as
 * text printed by `tar` on stderr.
 */
export function isDiskFullError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOSPC" || code === "EDQUOT") return true;
  const stderr = (error as { stderr?: unknown } | undefined)?.stderr;
  const message = error instanceof Error ? error.message : "";
  return DISK_FULL_PATTERN.test(`${message}\n${typeof stderr === "string" ? stderr : ""}`);
}

/**
 * Classify a failure raised while writing or publishing the local target file.
 *
 * Returns `E_DISK_FULL` for exhausted storage, `E_FS_WRITE_FAILED` for other
 * local write errors (permissions, a directory in the way, a writer closed
 * before finish), and `undefined` for network/stream errors that must keep the
 * retryable `E_NETWORK` meaning.
 */
export function localWriteError(error: unknown): EnvError | undefined {
  if (error instanceof Error && error.message === WRITE_CLOSED_MESSAGE) {
    return new EnvError(
      ErrorCode.fsWrite,
      `download could not write the local file: ${error.message}`,
    );
  }
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (typeof code !== "string" || !LOCAL_WRITE_CODES.has(code)) return undefined;
  if (isDiskFullError(error)) {
    return new EnvError(ErrorCode.diskFull, `download failed: no space left on device (${code})`, {
      cause: error,
    });
  }
  return new EnvError(
    ErrorCode.fsWrite,
    `download could not write the local file (${code}): ${(error as Error).message}`,
    { cause: error },
  );
}

/**
 * Whether a failed source attempt ends the whole install instead of falling
 * through to the next mirror: a cancelled caller, a full disk, or an unwritable
 * local destination would fail identically for every remaining source.
 */
export function isFatalTransferError(error: unknown, aborted: boolean): boolean {
  if (aborted) return true;
  if (!(error instanceof EnvError)) return false;
  return (
    error.code === ErrorCode.aborted ||
    error.code === ErrorCode.diskFull ||
    error.code === ErrorCode.fsWrite
  );
}
