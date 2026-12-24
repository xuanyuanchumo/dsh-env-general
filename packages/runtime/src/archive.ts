import { lstat, mkdir, mkdtemp, readdir, readlink, rename, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { EnvError, ErrorCode } from "dsh-env-core";
import { sanitizeEnv } from "dsh-env-system";
import { isDiskFullError } from "./download-errors.js";
import { removeTree } from "./fsx.js";
import { execFileAsync } from "./platform.js";
import { hasControlCharacters } from "./url-safety.js";

const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu;

/**
 * Reject archive member names that could escape the staging directory or, on
 * Windows, resolve to a device/alternate-data-stream path. The `windows` flag
 * is injectable so POSIX tests can exercise the Windows rules deterministically.
 */
export function assertSafeEntryName(
  name: string,
  windows: boolean = process.platform === "win32",
): void {
  const normalized = name.replace(/\\/g, "/");
  if (!normalized || normalized.includes("\0")) {
    throw new EnvError(ErrorCode.archiveUnsafe, `unsafe archive entry: ${JSON.stringify(name)}`);
  }
  if (hasControlCharacters(normalized)) {
    throw new EnvError(
      ErrorCode.archiveUnsafe,
      `unsafe archive entry with control characters: ${JSON.stringify(name)}`,
    );
  }
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
    throw new EnvError(ErrorCode.archiveUnsafe, `absolute archive entry: ${name}`);
  }
  const parts = normalized.split("/");
  if (parts.some((part) => part === "..")) {
    throw new EnvError(ErrorCode.archiveUnsafe, `parent-directory entry: ${name}`);
  }
  if (!windows) return;
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part.endsWith(".") || part.endsWith(" ")) {
      throw new EnvError(
        ErrorCode.archiveUnsafe,
        `unsafe archive entry (Windows trailing dot or space): ${JSON.stringify(name)}`,
      );
    }
    if (part.includes(":")) {
      throw new EnvError(
        ErrorCode.archiveUnsafe,
        `unsafe archive entry (Windows drive or alternate data stream): ${JSON.stringify(name)}`,
      );
    }
    const dot = part.indexOf(".");
    const base = (dot < 0 ? part : part.slice(0, dot)).trimEnd();
    if (WINDOWS_RESERVED_NAME.test(base)) {
      throw new EnvError(
        ErrorCode.archiveUnsafe,
        `unsafe archive entry (Windows reserved device name): ${JSON.stringify(name)}`,
      );
    }
  }
}

async function listArchiveEntries(
  archive: string,
  run: typeof execFileAsync = execFileAsync,
): Promise<string[]> {
  const args = archive.endsWith(".zip") ? ["-tf", archive] : ["-tzf", archive];
  try {
    const { stdout } = await run("tar", args, {
      windowsHide: true,
      timeout: 300_000,
      maxBuffer: 16 * 1024 * 1024,
      env: sanitizeEnv(process.env),
    });
    return stdout.split(/\r?\n/).filter((line) => line.length > 0);
  } catch (error) {
    if (error instanceof EnvError) throw error;
    // A missing tar, an unreadable or corrupt archive, or a timeout is a tool
    // failure, not proof that the archive contains unsafe entries; only the
    // entry-name and symlink checks raise `E_ARCHIVE_UNSAFE`.
    throw new EnvError(
      ErrorCode.providerFailed,
      `cannot list archive ${basename(archive)}: ${(error as Error).message}`,
      { cause: error },
    );
  }
}

async function assertSafeArchive(
  archive: string,
  run: typeof execFileAsync = execFileAsync,
): Promise<void> {
  for (const name of await listArchiveEntries(archive, run)) assertSafeEntryName(name);
}

/** Whether a link at `linkPath` whose raw target is `link` leaves `root`. */
export function symlinkEscapes(root: string, linkPath: string, link: string): boolean {
  if (isAbsolute(link)) return true;
  const base = resolve(root);
  const target = resolve(dirname(linkPath), link);
  return target === base || !target.startsWith(`${base}${sep}`);
}

/** Reject symlinks whose resolved target lies outside the staging directory. */
export async function assertContainedSymlinks(root: string): Promise<void> {
  const base = resolve(root);
  const walk = async (dir: string): Promise<void> => {
    for (const name of await readdir(dir)) {
      const full = join(dir, name);
      const info = await lstat(full);
      if (info.isSymbolicLink()) {
        const link = await readlink(full);
        if (symlinkEscapes(base, full, link)) {
          throw new EnvError(
            ErrorCode.archiveUnsafe,
            `symlink escapes staging directory: ${name} -> ${link}`,
          );
        }
        continue;
      }
      if (info.isDirectory()) await walk(full);
    }
  };
  await walk(base);
}

/** Extract an archive into `target` and strip a single top-level directory. */
export async function extractArchive(
  archive: string,
  target: string,
  options: { run?: typeof execFileAsync; remove?: (path: string) => Promise<void> } = {},
): Promise<void> {
  const run = options.run ?? execFileAsync;
  const remove = options.remove ?? removeTree;
  await assertSafeArchive(archive, run);
  // Create the staging directory exclusively with a random suffix. A
  // predictable pid/timestamp name next to a user-writable target could be
  // pre-created as a directory or symlink by another local process.
  await mkdir(dirname(target), { recursive: true });
  const staging = await mkdtemp(join(dirname(target), `.${basename(target)}.staging-`));
  try {
    const args = archive.endsWith(".zip")
      ? ["-xf", archive, "-C", staging]
      : ["-xzf", archive, "-C", staging];
    await run("tar", args, {
      windowsHide: true,
      timeout: 300_000,
      env: sanitizeEnv(process.env),
    });
    await assertContainedSymlinks(staging);
    const entries = await readdir(staging);
    if (entries.length === 1 && entries[0]) {
      const inner = join(staging, entries[0]);
      const info = await stat(inner);
      if (info.isDirectory()) {
        await rename(inner, target);
        // The install is already published. A leftover empty staging
        // directory must not turn a successful extraction into a failure.
        await remove(staging).catch(() => undefined);
        return;
      }
    }
    await rename(staging, target);
  } catch (error) {
    let cleanupError: unknown;
    try {
      await remove(staging);
    } catch (cleanup) {
      cleanupError = cleanup;
    }
    const cleanupNote =
      cleanupError === undefined
        ? ""
        : `; staging cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`;
    if (error instanceof EnvError) {
      if (cleanupNote === "") throw error;
      throw new EnvError(error.code, `${error.message}${cleanupNote}`, {
        ...(error.details === undefined ? {} : { details: error.details }),
        cause: error,
      });
    }
    if (isDiskFullError(error)) {
      throw new EnvError(
        ErrorCode.diskFull,
        `extract failed: no space left on device (${basename(archive)})${cleanupNote}`,
        { cause: error instanceof Error ? error : undefined },
      );
    }
    throw new EnvError(
      ErrorCode.providerFailed,
      `extract failed: ${(error as Error).message}${cleanupNote}`,
    );
  }
}
