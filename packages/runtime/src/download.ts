// R43: public download facade; file primitives and transfer engine live in sibling modules.
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { removeFile } from "./fsx.js";

export {
  archiveNameFor,
  parseContentLength,
  parseContentRange,
  partialPath,
  publishPartial,
  sha256File,
  sha512File,
  sweepPartials,
  type ByteContentRange,
} from "./download-file.js";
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
