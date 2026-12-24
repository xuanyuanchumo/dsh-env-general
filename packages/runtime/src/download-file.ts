// R43: download file primitives (hashing, partial publishing, range parsing, cleanup).
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, rename, stat, statfs } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { removeFile } from "./fsx.js";
import { localWriteError } from "./download-errors.js";

/**
 * Free-space reserve for chunked responses whose total size is unknown.
 * Known-length downloads compare against the announced length; unknown ones
 * keep this safety margin so a response without Content-Length cannot consume
 * the last bytes of the destination volume before failing.
 */
export const UNKNOWN_LENGTH_FREE_RESERVE_BYTES = 16 * 1024 * 1024;
/** Bytes written between free-space probes during an unknown-length transfer. */
export const DISK_MONITOR_INTERVAL_BYTES = 4 * 1024 * 1024;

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
export function transferLabel(url: string): string {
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
export async function ensureTargetDir(dir: string): Promise<void> {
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
export async function defaultDiskFree(dir: string): Promise<number | undefined> {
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
