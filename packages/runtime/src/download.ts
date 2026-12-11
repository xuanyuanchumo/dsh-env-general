import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, readdir, readlink, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { EnvError, ErrorCode } from "dsh-env-core";
import { sanitizeEnv } from "dsh-env-system";
import { verifySourceSignature } from "./signature.js";
import type { SourceSignatureSpec } from "./types.js";

const execFileAsync = promisify(execFile);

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
            await rm(file, { force: true });
            removed += 1;
          }
        } catch {
          // ignore entries that disappear while scanning
        }
      }),
  );
  return removed;
}

/** Download a URL to a file and return its size. Supports HTTP Range resume. */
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
    onProgress?: (received: number, total?: number) => void;
  },
): Promise<number> {
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const resume = options.resume !== false;
  const part = resume ? partialPath(url, target) : target;
  await mkdir(dirname(target), { recursive: true });
  let start = 0;
  if (resume && !options.expectedSha256 && !options.expectedSha512) {
    await rm(part, { force: true });
  } else if (resume) {
    try {
      const info = await stat(part);
      const tooOld =
        info.isFile() &&
        options.partialMaxAgeMs !== 0 &&
        Date.now() - info.mtimeMs > (options.partialMaxAgeMs ?? 24 * 60 * 60 * 1000);
      const tooLarge =
        info.isFile() &&
        options.partialMaxBytes !== 0 &&
        info.size > (options.partialMaxBytes ?? 1024 * 1024 * 1024);
      if (info.isFile() && !tooOld && !tooLarge) {
        start = info.size;
      } else {
        await rm(part, { force: true });
      }
    } catch {
      // no partial yet
    }
  } else {
    await rm(part, { force: true });
  }

  const request = async (from: number): Promise<Response> => {
    try {
      return await fetch(url, {
        signal,
        redirect: "follow",
        headers: from > 0 ? { range: `bytes=${from}-` } : undefined,
      });
    } catch (error) {
      throw new EnvError(ErrorCode.network, `download failed: ${(error as Error).message}`);
    }
  };
  const restart = async (response: Response): Promise<Response> => {
    await response.body?.cancel();
    start = 0;
    await rm(part, { force: true });
    return request(0);
  };

  let response = await request(start);
  if (response.status === 416 && start > 0) response = await restart(response);
  if (!response.ok || !response.body) {
    throw new EnvError(ErrorCode.network, `download failed: HTTP ${response.status}`);
  }
  if (response.status === 206 && start > 0) {
    const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/u.exec(
      response.headers.get("content-range") ?? "",
    );
    if (!match || Number(match[1]) !== start) response = await restart(response);
  } else if (response.status === 200 && start > 0) {
    start = 0;
  }

  const body = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
  const length = Number(response.headers.get("content-length") ?? "0") || undefined;
  const total = length === undefined ? undefined : start + length;
  let received = start;
  let lastReport = 0;
  const report = options.onProgress
    ? new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          received += chunk.length;
          const now = Date.now();
          if (now - lastReport >= 500) {
            lastReport = now;
            options.onProgress?.(received, total);
          }
          callback(null, chunk);
        },
      })
    : undefined;
  if (report) {
    await pipeline(body, report, createWriteStream(part, { flags: start > 0 ? "a" : "w" }));
  } else {
    await pipeline(body, createWriteStream(part, { flags: start > 0 ? "a" : "w" }));
  }
  options.onProgress?.(received, total);
  const info = await stat(part);
  if (options.expectedSha256) {
    const actual = await sha256File(part);
    if (actual.toLowerCase() !== options.expectedSha256.toLowerCase()) {
      await rm(part, { force: true });
      throw new EnvError(
        ErrorCode.checksumMismatch,
        `checksum mismatch for ${basename(url)}: expected ${options.expectedSha256}, got ${actual}`,
      );
    }
  }
  if (options.expectedSha512) {
    const actual = await sha512File(part);
    if (actual.toLowerCase() !== options.expectedSha512.toLowerCase()) {
      await rm(part, { force: true });
      throw new EnvError(
        ErrorCode.checksumMismatch,
        `checksum mismatch for ${basename(url)}: expected ${options.expectedSha512}, got ${actual}`,
      );
    }
  }
  if (options.signature) {
    try {
      await verifySourceSignature(part, options.signature, url, {
        timeoutMs: options.timeoutMs,
        signal,
      });
    } catch (error) {
      await rm(part, { force: true });
      throw error;
    }
  }
  if (part !== target) {
    await rm(target, { force: true });
    await rename(part, target);
  }
  return info.size;
}

/** Reject archive member names that could escape the staging directory. */
export function assertSafeEntryName(name: string): void {
  const normalized = name.replace(/\\/g, "/");
  if (!normalized || normalized.includes("\0")) {
    throw new EnvError(ErrorCode.archiveUnsafe, `unsafe archive entry: ${JSON.stringify(name)}`);
  }
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
    throw new EnvError(ErrorCode.archiveUnsafe, `absolute archive entry: ${name}`);
  }
  if (normalized.split("/").some((part) => part === "..")) {
    throw new EnvError(ErrorCode.archiveUnsafe, `parent-directory entry: ${name}`);
  }
}

async function listArchiveEntries(archive: string): Promise<string[]> {
  const args = archive.endsWith(".zip") ? ["-tf", archive] : ["-tzf", archive];
  try {
    const { stdout } = await execFileAsync("tar", args, {
      windowsHide: true,
      timeout: 300_000,
      maxBuffer: 16 * 1024 * 1024,
      env: sanitizeEnv(process.env),
    });
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch (error) {
    throw new EnvError(
      ErrorCode.archiveUnsafe,
      `cannot list archive ${basename(archive)}: ${(error as Error).message}`,
    );
  }
}

async function assertSafeArchive(archive: string): Promise<void> {
  for (const name of await listArchiveEntries(archive)) assertSafeEntryName(name);
}

/** Reject symlinks whose resolved target lies outside the staging directory. */
async function assertContainedSymlinks(root: string): Promise<void> {
  const base = resolve(root);
  const walk = async (dir: string): Promise<void> => {
    for (const name of await readdir(dir)) {
      const full = join(dir, name);
      const info = await lstat(full);
      if (info.isSymbolicLink()) {
        const link = await readlink(full);
        const target = resolve(dirname(full), link);
        if (isAbsolute(link) || target === base || !target.startsWith(`${base}${sep}`)) {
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
export async function extractArchive(archive: string, target: string): Promise<void> {
  const staging = `${target}.staging-${process.pid}-${Date.now()}`;
  await assertSafeArchive(archive);
  await mkdir(staging, { recursive: true });
  try {
    const args = archive.endsWith(".zip")
      ? ["-xf", archive, "-C", staging]
      : ["-xzf", archive, "-C", staging];
    await execFileAsync("tar", args, {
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
        await rm(staging, { recursive: true, force: true });
        return;
      }
    }
    await rename(staging, target);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    if (error instanceof EnvError) throw error;
    throw new EnvError(ErrorCode.providerFailed, `extract failed: ${(error as Error).message}`);
  }
}
