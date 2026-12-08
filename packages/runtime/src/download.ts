import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { EnvError, ErrorCode } from "dsh-env-core";

const execFileAsync = promisify(execFile);

/** Hash one file with SHA-256. */
export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/** Download a URL to a file and return its size. */
export async function download(
  url: string,
  target: string,
  options: {
    timeoutMs: number;
    signal?: AbortSignal;
    expectedSha256?: string;
    onProgress?: (received: number, total?: number) => void;
  },
): Promise<number> {
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetch(url, { signal, redirect: "follow" });
  } catch (error) {
    throw new EnvError(ErrorCode.network, `download failed: ${(error as Error).message}`);
  }
  if (!response.ok || !response.body) {
    throw new EnvError(ErrorCode.network, `download failed: HTTP ${response.status}`);
  }
  await mkdir(dirname(target), { recursive: true });
  const body = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
  const total = Number(response.headers.get("content-length") ?? "0") || undefined;
  let received = 0;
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
    await pipeline(body, report, createWriteStream(target));
  } else {
    await pipeline(body, createWriteStream(target));
  }
  options.onProgress?.(received, total);
  const info = await stat(target);
  if (options.expectedSha256) {
    const actual = await sha256File(target);
    if (actual.toLowerCase() !== options.expectedSha256.toLowerCase()) {
      await rm(target, { force: true });
      throw new EnvError(
        ErrorCode.checksumMismatch,
        `checksum mismatch for ${basename(url)}: expected ${options.expectedSha256}, got ${actual}`,
      );
    }
  }
  return info.size;
}

/** Extract an archive into `target` and strip a single top-level directory. */
export async function extractArchive(archive: string, target: string): Promise<void> {
  const staging = `${target}.staging-${process.pid}-${Date.now()}`;
  await mkdir(staging, { recursive: true });
  try {
    const args = archive.endsWith(".zip")
      ? ["-xf", archive, "-C", staging]
      : ["-xzf", archive, "-C", staging];
    await execFileAsync("tar", args, { windowsHide: true, timeout: 300_000 });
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
