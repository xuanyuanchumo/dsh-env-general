import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, type WriteStream } from "node:fs";
import { lstat, mkdir, readdir, rename, stat, statfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { EnvError, ErrorCode } from "dsh-env-core";
import { verifySourceSignature } from "./signature.js";
import { removeFile } from "./fsx.js";
import { idleTimeout } from "./idle-timeout.js";
import { hasControlCharacters } from "./url-safety.js";
import type { SourceSignatureSpec } from "./types.js";
import {
  DownloadTooLarge,
  WRITE_CLOSED_MESSAGE,
  localWriteError,
  pause,
  retryable,
} from "./download-errors.js";

export { isDiskFullError, isFatalTransferError, localWriteError } from "./download-errors.js";

/**
 * Free-space reserve for chunked responses whose total size is unknown.
 * Known-length downloads compare against the announced length; unknown ones
 * keep this safety margin so a response without Content-Length cannot consume
 * the last bytes of the destination volume before failing.
 */
const UNKNOWN_LENGTH_FREE_RESERVE_BYTES = 16 * 1024 * 1024;
/** Bytes written between free-space probes during an unknown-length transfer. */
const DISK_MONITOR_INTERVAL_BYTES = 4 * 1024 * 1024;

/** Hash one file with SHA-256. */
export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/** Hash one file with SHA-512, used by npm registry integrity metadata. */
export async function sha512File(file: string): Promise<string> {
  const hash = createHash("sha512");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/** Stable `.part` path for one URL and target, so different sources never mix bytes. */
export function partialPath(url: string, target: string): string {
  const key = createHash("sha1").update(url).digest("hex").slice(0, 12);
  return `${target}.${key}.part`;
}

/** Derive a safe cache filename from a URL, ignoring query and fragment. */
export function archiveNameFor(url: string, fallback: string): string {
  let name = "";
  try {
    name = new URL(url).pathname.split("/").pop() ?? "";
  } catch {
    name = url.split(/[?#]/u)[0]?.split("/").pop() ?? "";
  }
  const safe = name.trim();
  if (!safe || safe === "." || safe === ".." || safe.includes("/") || safe.includes("\\")) {
    return fallback;
  }
  return safe;
}

/** Parse a non-negative safe-integer Content-Length; malformed values mean "unknown". */
export function parseContentLength(header: string | null | undefined): number | undefined {
  const text = header?.trim();
  if (!text || !/^\d+$/u.test(text)) return undefined;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : undefined;
}

/** One validated `Content-Range: bytes start-end/total` response header. */
export interface ByteContentRange {
  start: number;
  end: number;
  /** Absent when the server sent `*` instead of a complete length. */
  total?: number;
}

/** Strictly parse a single-range `Content-Range`; malformed values return undefined. */
export function parseContentRange(header: string | null | undefined): ByteContentRange | undefined {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/iu.exec(header?.trim() ?? "");
  if (!match) return undefined;
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return undefined;
  if (match[3] === "*") return { start, end };
  const total = Number(match[3]);
  if (!Number.isSafeInteger(total) || total <= end) return undefined;
  return { start, end, total };
}

/** Display label for transfer messages: strips query/fragment credentials from the URL. */
function transferLabel(url: string): string {
  return archiveNameFor(url, "download");
}

/** Remove stale or oversized `.part` files in one cache directory; returns deleted count. */
export async function sweepPartials(
  dir: string,
  options: { maxAgeMs?: number; maxBytes?: number } = {},
): Promise<number> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  await Promise.all(
    names
      .filter((name) => name.endsWith(".part"))
      .map(async (name) => {
        const file = join(dir, name);
        try {
          const info = await stat(file);
          const tooOld =
            options.maxAgeMs !== 0 &&
            Date.now() - info.mtimeMs > (options.maxAgeMs ?? 24 * 60 * 60 * 1000);
          const tooLarge =
            options.maxBytes !== 0 && info.size > (options.maxBytes ?? 1024 * 1024 * 1024);
          if (info.isFile() && (tooOld || tooLarge)) {
            await removeFile(file);
            removed += 1;
          }
        } catch {
          // ignore entries that disappear while scanning
        }
      }),
  );
  return removed;
}

/**
 * Create the destination directory before a transfer starts. Pure local
 * failures are classified like write failures; anything else propagates
 * unchanged.
 */
async function ensureTargetDir(dir: string): Promise<void> {
  try {
    await mkdir(dir, { recursive: true });
  } catch (error) {
    const local = localWriteError(error);
    if (local) throw local;
    throw error;
  }
}

/**
 * Move a finished `.part` file onto its final target, replacing an older file.
 * Failures from the local rename are classified like write failures (a missing
 * part file or a rename across volumes); an `E_FS_REMOVE_FAILED` raised while
 * clearing the old target already carries its own actionable contract and is
 * rethrown unchanged.
 */
export async function publishPartial(part: string, target: string): Promise<void> {
  try {
    // Prefer an atomic replacement: POSIX rename replaces atomically, and
    // modern Windows MoveFileEx does the same, so a failed publish never
    // deletes the previously cached archive before the new one is ready.
    await rename(part, target);
    return;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const fallbackCodes = new Set(["EEXIST", "EPERM", "EACCES", "EISDIR", "ENOTEMPTY", "EBUSY"]);
    let needsFallback = typeof code === "string" && fallbackCodes.has(code);
    if (needsFallback) {
      try {
        await stat(target);
      } catch {
        // The target is absent, so the first rename failed for another
        // reason (for example a missing .part or a permission error on it).
        needsFallback = false;
      }
    }
    if (!needsFallback) {
      const local = localWriteError(error);
      if (local) throw local;
      throw error;
    }
    try {
      await removeFile(target);
      await rename(part, target);
    } catch (retryError) {
      const local = localWriteError(retryError);
      if (local) throw local;
      throw retryError;
    }
  }
}

/** Free bytes available to the current user under `dir`, or `undefined` when unknown. */
async function defaultDiskFree(dir: string): Promise<number | undefined> {
  try {
    const stats = await statfs(dir);
    const free = Number(stats.bavail) * Number(stats.bsize);
    return Number.isFinite(free) ? free : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Download a URL to a file and return its size. Supports HTTP Range resume,
 * bounded retries with resume, and a streaming byte cap.
 *
 * A retry reuses the `.part` file when a checksum is known, so a dropped
 * connection costs one round trip instead of the whole archive. `maxBytes`
 * protects the disk from a server that keeps streaming: the cap is enforced
 * per chunk, not after the file grew to its final size.
 */
export async function download(
  url: string,
  target: string,
  options: {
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
  },
): Promise<number> {
  if (hasControlCharacters(url)) {
    throw new EnvError(ErrorCode.valueInvalid, "download URL must not contain control characters");
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new EnvError(ErrorCode.valueInvalid, "download URL must be an absolute URL");
  }
  if (
    (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") ||
    parsedUrl.hostname.length === 0
  ) {
    throw new EnvError(ErrorCode.valueInvalid, "download URL must use http or https");
  }
  const attempts = 1 + Math.max(0, Math.floor(options.retries ?? 0));
  const retryDelayMs = options.retryDelayMs ?? 300;
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await downloadOnce(url, target, options);
    } catch (error) {
      lastError = error;
      if (!retryable(error) || attempt + 1 >= attempts) throw error;
      options.onProgress?.(0, undefined);
      await pause(retryDelayMs * (attempt + 1), options.signal);
    }
  }
  throw lastError;
}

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
export function pipeResponseToFile(
  source: Readable,
  transform: Transform,
  writer: WriteStream,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let failure: { error: unknown } | undefined;
    let sourceEnded = false;

    const settle = (error?: unknown): void => {
      if (settled) return;
      settled = true;
      if (error === undefined) resolve();
      else reject(error);
    };

    // The first failure picks the reported error. A network failure flushes
    // the chunks already accepted by ending the transform; a local failure
    // (byte cap, disk) drops them and waits for the write descriptor to close
    // so the caller can remove or keep the partial file safely.
    const fail = (error: unknown, flush: boolean): void => {
      if (settled) return;
      const first = failure === undefined;
      if (first) {
        failure = { error };
        source.unpipe(transform);
        source.destroy();
      }
      if (!flush) {
        transform.destroy();
        writer.destroy();
      } else if (first && !transform.writableEnded) {
        transform.end();
      }
    };

    source.on("end", () => {
      sourceEnded = true;
    });
    source.on("error", (error) => fail(error, true));
    source.on("close", () => {
      if (!sourceEnded && failure === undefined) {
        fail(new Error("response stream closed before end"), true);
      }
    });
    transform.on("error", (error) => fail(error, false));
    writer.on("error", (error) => fail(error, false));
    writer.on("finish", () => settle(failure?.error));
    writer.on("close", () => {
      if (failure !== undefined) settle(failure.error);
      else if (!writer.writableFinished) settle(new Error(WRITE_CLOSED_MESSAGE));
    });

    source.pipe(transform).pipe(writer);
  });
}

/** One attempt; the caller owns retry policy. */
async function downloadOnce(
  url: string,
  target: string,
  options: {
    timeoutMs: number;
    signal?: AbortSignal;
    expectedSha256?: string;
    expectedSha512?: string;
    signature?: SourceSignatureSpec;
    resume?: boolean;
    partialMaxAgeMs?: number;
    partialMaxBytes?: number;
    maxBytes?: number;
    diskFree?: (dir: string) => Promise<number | undefined>;
    onProgress?: (received: number, total?: number) => void;
  },
): Promise<number> {
  const watchdog = idleTimeout(options.timeoutMs, options.signal);
  const signal = watchdog.signal;
  const label = transferLabel(url);
  const cap = options.maxBytes !== undefined && options.maxBytes > 0 ? options.maxBytes : undefined;
  const window =
    options.timeoutMs >= 1_000
      ? `${Math.round(options.timeoutMs / 1_000)}s`
      : `${options.timeoutMs}ms`;
  const stalled = (): EnvError =>
    new EnvError(ErrorCode.network, `download stalled: no data received for ${window}`);
  try {
    const resume = options.resume !== false;
    const part = resume ? partialPath(url, target) : target;
    await ensureTargetDir(dirname(target));
    let start = 0;
    if (resume && !options.expectedSha256 && !options.expectedSha512) {
      await removeFile(part);
    } else if (resume) {
      try {
        const info = await stat(part);
        const tooOld =
          info.isFile() &&
          options.partialMaxAgeMs !== 0 &&
          Date.now() - info.mtimeMs > (options.partialMaxAgeMs ?? 24 * 60 * 60 * 1000);
        const tooLarge =
          info.isFile() &&
          ((options.partialMaxBytes !== 0 &&
            info.size > (options.partialMaxBytes ?? 1024 * 1024 * 1024)) ||
            (cap !== undefined && info.size > cap));
        if (info.isFile() && !tooOld && !tooLarge) {
          start = info.size;
        } else {
          await removeFile(part);
        }
      } catch {
        // no partial yet
      }
    } else {
      await removeFile(part);
    }

    const request = async (from: number): Promise<Response> => {
      watchdog.reset();
      try {
        const headers: Record<string, string> = { "accept-encoding": "identity" };
        if (from > 0) headers.range = `bytes=${from}-`;
        const response = await fetch(url, {
          signal,
          redirect: "follow",
          headers,
        });
        watchdog.reset();
        return response;
      } catch (error) {
        if (options.signal?.aborted) throw new EnvError(ErrorCode.aborted, "download aborted");
        if (watchdog.timedOut()) throw stalled();
        throw new EnvError(ErrorCode.network, `download failed: ${(error as Error).message}`);
      }
    };
    const restart = async (response: Response): Promise<Response> => {
      await response.body?.cancel();
      start = 0;
      await removeFile(part);
      return request(0);
    };

    // Probe free space while the request is in flight. By the time headers
    // arrive the probe has usually settled, so the check below adds no
    // event-loop turn before body consumption starts; waiting on a thread-pool
    // statfs after the headers could let an early socket close discard bytes
    // the client already buffered.
    const freeSpace = Promise.resolve()
      .then(() => (options.diskFree ?? defaultDiskFree)(dirname(part)))
      .catch(() => undefined);

    let response = await request(start);
    if (response.status === 416 && start > 0) response = await restart(response);
    if (!response.ok || !response.body) {
      throw new EnvError(ErrorCode.network, `download failed: HTTP ${response.status}`, {
        details: { status: response.status },
      });
    }
    if (response.status === 206 && start > 0) {
      const range = parseContentRange(response.headers.get("content-range"));
      if (
        !range ||
        range.start !== start ||
        (range.total !== undefined && range.end !== range.total - 1)
      ) {
        response = await restart(response);
        if (!response.ok || !response.body) {
          throw new EnvError(ErrorCode.network, `download failed: HTTP ${response.status}`, {
            details: { status: response.status },
          });
        }
      }
    } else if (response.status === 200 && start > 0) {
      start = 0;
    }
    if (response.status === 206) {
      // After a restart (or when no Range was requested at all) a 206 must
      // describe the whole representation from byte 0. A server that keeps
      // answering with a different range would otherwise silently produce a
      // truncated file.
      const range = parseContentRange(response.headers.get("content-range"));
      const complete =
        range !== undefined &&
        range.start === start &&
        (start > 0
          ? range.total === undefined || range.end === range.total - 1
          : range.total !== undefined && range.end === range.total - 1);
      if (!complete) {
        await response.body?.cancel();
        throw new EnvError(
          ErrorCode.network,
          `download refused an invalid partial response for ${label}`,
          { details: { status: 206, retryable: false } },
        );
      }
    }

    const encoding = response.headers.get("content-encoding")?.trim().toLowerCase();
    if (encoding && encoding !== "identity") {
      await response.body?.cancel();
      throw new EnvError(
        ErrorCode.network,
        `download refused compressed response for ${label}: content-encoding ${encoding} (raw archive bytes required)`,
        { details: { status: response.status, contentEncoding: encoding, retryable: false } },
      );
    }

    const length = parseContentLength(response.headers.get("content-length"));
    const total = length === undefined ? undefined : start + length;
    // Fail fast when the announced body cannot fit on the destination volume:
    // a full disk is decided, not flaky, so it must not enter the retry loop or
    // make every configured mirror repeat the same doomed transfer. Unknown
    // length (chunked) requires a safety reserve instead and keeps probing as
    // bytes arrive, so it cannot consume the last bytes of the volume either.
    let monitorDisk = false;
    if (length !== undefined) {
      const free = await freeSpace;
      if (free !== undefined && free < length) {
        await response.body?.cancel();
        throw new EnvError(
          ErrorCode.diskFull,
          `not enough disk space for ${label}: need ${length} bytes, ${Math.max(0, Math.floor(free))} free`,
        );
      }
    } else {
      const free = await freeSpace;
      if (free !== undefined && free < UNKNOWN_LENGTH_FREE_RESERVE_BYTES) {
        await response.body?.cancel();
        throw new EnvError(
          ErrorCode.diskFull,
          `not enough disk space for ${label}: size unknown, need at least ${UNKNOWN_LENGTH_FREE_RESERVE_BYTES} bytes free, ${Math.max(0, Math.floor(free))} free`,
        );
      }
      monitorDisk = free !== undefined;
    }
    const body = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
    const probeDisk = options.diskFree ?? defaultDiskFree;
    const unknownLengthDiskFull = (free: number): EnvError =>
      new EnvError(
        ErrorCode.diskFull,
        `not enough disk space for ${label}: size unknown, need at least ${UNKNOWN_LENGTH_FREE_RESERVE_BYTES} bytes free, ${Math.max(0, Math.floor(free))} free`,
      );
    let received = start;
    let lastReport = 0;
    let lastDiskProbe = start;
    const transform = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        watchdog.reset();
        received += chunk.length;
        if (cap !== undefined && received > cap) {
          callback(new DownloadTooLarge(cap));
          return;
        }
        const now = Date.now();
        if (options.onProgress && now - lastReport >= 500) {
          lastReport = now;
          options.onProgress(received, total);
        }
        if (!monitorDisk || received - lastDiskProbe < DISK_MONITOR_INTERVAL_BYTES) {
          callback(null, chunk);
          return;
        }
        lastDiskProbe = received;
        void Promise.resolve()
          .then(() => probeDisk(dirname(part)))
          .then(
            (free) => {
              if (free === undefined) {
                monitorDisk = false;
                callback(null, chunk);
                return;
              }
              callback(
                free < UNKNOWN_LENGTH_FREE_RESERVE_BYTES ? unknownLengthDiskFull(free) : null,
                chunk,
              );
            },
            () => {
              monitorDisk = false;
              callback(null, chunk);
            },
          );
      },
    });
    try {
      await pipeResponseToFile(
        body,
        transform,
        createWriteStream(part, { flags: start > 0 ? "a" : "w" }),
      );
    } catch (error) {
      if (error instanceof DownloadTooLarge) {
        await removeFile(part);
        throw new EnvError(
          ErrorCode.valueInvalid,
          `download exceeded ${error.cap} bytes for ${label}; raise downloadMaxBytes or fix the source`,
        );
      }
      if (error instanceof EnvError && error.code === ErrorCode.diskFull) {
        await removeFile(part).catch(() => undefined);
        throw error;
      }
      if (watchdog.timedOut()) throw stalled();
      if (options.signal?.aborted) throw new EnvError(ErrorCode.aborted, "download aborted");
      // A local write failure (full disk, permissions, directory in the way)
      // is not a network interruption: surface it with a decided error code so
      // the retry loop and mirror fallback stop instead of repeating it.
      const local = localWriteError(error);
      if (local) throw local;
      // Keep the partial file so the next attempt can resume with a Range request.
      throw new EnvError(ErrorCode.network, `download interrupted: ${(error as Error).message}`);
    }
    watchdog.dispose();
    options.onProgress?.(received, total);
    const info = await stat(part);
    if (options.expectedSha256) {
      const actual = await sha256File(part);
      if (actual.toLowerCase() !== options.expectedSha256.toLowerCase()) {
        await removeFile(part);
        throw new EnvError(
          ErrorCode.checksumMismatch,
          `checksum mismatch for ${label}: expected ${options.expectedSha256}, got ${actual}`,
        );
      }
    }
    if (options.expectedSha512) {
      const actual = await sha512File(part);
      if (actual.toLowerCase() !== options.expectedSha512.toLowerCase()) {
        await removeFile(part);
        throw new EnvError(
          ErrorCode.checksumMismatch,
          `checksum mismatch for ${label}: expected ${options.expectedSha512}, got ${actual}`,
        );
      }
    }
    if (options.signature) {
      try {
        await verifySourceSignature(part, options.signature, url, {
          timeoutMs: options.timeoutMs,
          signal: options.signal,
        });
      } catch (error) {
        await removeFile(part);
        throw error;
      }
    }
    if (part !== target) await publishPartial(part, target);
    return info.size;
  } finally {
    watchdog.dispose();
  }
}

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
export async function sweepCache(
  dir: string,
  options: {
    maxAgeMs?: number;
    maxBytes?: number;
    maxTotalBytes?: number;
    minAgeMs?: number;
  } = {},
): Promise<CacheSweepResult> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return { removed: 0, bytes: 0 };
  }
  const survivors: Array<{ file: string; size: number; mtimeMs: number }> = [];
  let removed = 0;
  let bytes = 0;
  await Promise.all(
    names.map(async (name) => {
      const file = join(dir, name);
      try {
        const info = await lstat(file);
        if (!info.isFile()) return;
        const age = Date.now() - info.mtimeMs;
        const tooOld = options.maxAgeMs !== 0 && age > (options.maxAgeMs ?? 24 * 60 * 60 * 1000);
        const tooLarge =
          options.maxBytes !== 0 && info.size > (options.maxBytes ?? 1024 * 1024 * 1024);
        if (tooOld || tooLarge) {
          await removeFile(file);
          removed += 1;
          bytes += info.size;
          return;
        }
        survivors.push({ file, size: info.size, mtimeMs: info.mtimeMs });
      } catch {
        // an entry that disappears mid-scan needs no decision
      }
    }),
  );
  const cap = options.maxTotalBytes ?? 0;
  if (cap <= 0) return { removed, bytes };
  const minAge = options.minAgeMs ?? 10 * 60 * 1000;
  const total = survivors.reduce((sum, item) => sum + item.size, 0);
  if (total <= cap) return { removed, bytes };
  let excess = total - cap;
  for (const item of survivors.sort((left, right) => left.mtimeMs - right.mtimeMs)) {
    if (excess <= 0) break;
    if (Date.now() - item.mtimeMs < minAge) continue;
    await removeFile(item.file).catch(() => undefined);
    removed += 1;
    bytes += item.size;
    excess -= item.size;
  }
  return { removed, bytes };
}

export {
  assertContainedSymlinks,
  assertSafeEntryName,
  extractArchive,
  symlinkEscapes,
} from "./archive.js";
