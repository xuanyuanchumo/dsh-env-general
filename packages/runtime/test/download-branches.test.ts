import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile, mkdir, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertSafeEntryName,
  download,
  extractArchive,
  partialPath,
  sweepPartials,
} from "../src/index.js";

const execFileAsync = promisify(execFile);
const WINDOWS = process.platform === "win32";

const temporary: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((done) => {
          server.close(() => done());
        }),
    ),
  );
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

async function serve(
  handler: (
    request: import("node:http").IncomingMessage,
    response: import("node:http").ServerResponse,
  ) => void,
): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server did not bind");
  return `http://127.0.0.1:${address.port}/file`;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function sha512(value: string): string {
  return createHash("sha512").update(value).digest("hex");
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

describe("partial sweeps and download recovery", () => {
  it("disables age and size checks independently", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-sweep-flags-"));
    temporary.push(dir);
    const young = join(dir, "young.part");
    const big = join(dir, "big.part");
    await writeFile(young, "0123456789");
    await writeFile(big, "0123456789");

    // maxAgeMs: 0 disables the age check, so only the size check can fire.
    expect(await sweepPartials(dir, { maxAgeMs: 0, maxBytes: 5 })).toBe(2);
    await expect(stat(young)).rejects.toMatchObject({ code: "ENOENT" });

    await writeFile(big, "0123456789");
    // maxBytes: 0 disables the size check, so the young file survives.
    expect(await sweepPartials(dir, { maxAgeMs: 60_000, maxBytes: 0 })).toBe(0);
    expect((await stat(big)).size).toBe(10);

    await utimes(big, new Date(0), new Date(0));
    // No maxAgeMs uses the 24-hour default, so an old file is removed.
    expect(await sweepPartials(dir, { maxBytes: 0 })).toBe(1);
  });

  it("restarts a full partial when the server answers 416", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-416-"));
    temporary.push(dir);
    const body = "hello-runtime";
    const ranges: Array<string | undefined> = [];
    const url = await serve((request, response) => {
      ranges.push(request.headers.range);
      if (request.headers.range) {
        response.statusCode = 416;
        response.end();
        return;
      }
      response.setHeader("content-length", String(Buffer.byteLength(body)));
      response.end(body);
    });
    const target = join(dir, "file.txt");
    await writeFile(partialPath(url, target), body);

    await expect(
      download(url, target, { timeoutMs: 5_000, expectedSha256: sha256(body) }),
    ).resolves.toBe(Buffer.byteLength(body));
    expect(ranges).toEqual(["bytes=13-", undefined]);
    expect(await readFile(target, "utf8")).toBe(body);
  });

  it("restarts when a 206 response has a missing or wrong content range", async () => {
    const cases: Array<string | undefined> = ["bytes 0-3/13", undefined];
    for (const header of cases) {
      const dir = await mkdtemp(join(tmpdir(), "dsh-env-range-"));
      temporary.push(dir);
      const body = "hello-runtime";
      const ranges: Array<string | undefined> = [];
      const url = await serve((request, response) => {
        ranges.push(request.headers.range);
        if (request.headers.range) {
          response.statusCode = 206;
          if (header) response.setHeader("content-range", header);
          response.end("xxxx");
          return;
        }
        response.setHeader("content-length", String(Buffer.byteLength(body)));
        response.end(body);
      });
      const target = join(dir, "file.txt");
      await writeFile(partialPath(url, target), body);

      await download(url, target, { timeoutMs: 5_000, expectedSha256: sha256(body) });
      expect(ranges).toEqual(["bytes=13-", undefined]);
      expect(await readFile(target, "utf8")).toBe(body);
    }
  });

  it("accepts a chunked body without content-length and reports an unknown total", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-chunked-"));
    temporary.push(dir);
    const body = "chunked-body";
    const url = await serve((_request, response) => {
      response.write(body);
      response.end();
    });
    const target = join(dir, "file.txt");
    const reports: Array<{ received: number; total?: number }> = [];
    await download(url, target, {
      timeoutMs: 5_000,
      onProgress: (received, total) => reports.push({ received, total }),
    });
    expect(await readFile(target, "utf8")).toBe(body);
    expect(reports.at(-1)).toEqual({ received: Buffer.byteLength(body), total: undefined });
  });

  it("writes directly to the target when resuming is disabled", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-noresume-"));
    temporary.push(dir);
    const body = "fresh-body";
    const url = await serve((_request, response) => {
      response.setHeader("content-length", String(Buffer.byteLength(body)));
      response.end(body);
    });
    const target = join(dir, "file.txt");
    await writeFile(target, "old-body");
    const controller = new AbortController();

    await download(url, target, {
      timeoutMs: 5_000,
      resume: false,
      signal: controller.signal,
    });
    expect(await readFile(target, "utf8")).toBe(body);
    expect(await exists(partialPath(url, target))).toBe(false);
  });

  it("reports checksum mismatches for both digest algorithms", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-digest-"));
    temporary.push(dir);
    const body = "checksum-body";
    const url = await serve((_request, response) => {
      response.setHeader("content-length", String(Buffer.byteLength(body)));
      response.end(body);
    });

    await expect(
      download(url, join(dir, "sha256.txt"), {
        timeoutMs: 5_000,
        expectedSha256: sha256("other"),
      }),
    ).rejects.toMatchObject({ code: "E_CHECKSUM_MISMATCH" });
    await expect(
      download(url, join(dir, "sha512.txt"), {
        timeoutMs: 5_000,
        expectedSha512: sha512("other"),
      }),
    ).rejects.toMatchObject({ code: "E_CHECKSUM_MISMATCH" });
  });

  it("wraps an already-aborted signal as a network error", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-abort-"));
    temporary.push(dir);
    const controller = new AbortController();
    controller.abort();
    await expect(
      download("http://127.0.0.1:9/never", join(dir, "file.txt"), {
        timeoutMs: 5_000,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: "E_NETWORK" });
  });

  it("writes a chunked body without a progress callback", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-chunked-plain-"));
    temporary.push(dir);
    const body = "plain-chunked";
    const url = await serve((_request, response) => {
      response.write(body);
      response.end();
    });
    const target = join(dir, "file.txt");
    await expect(download(url, target, { timeoutMs: 5_000 })).resolves.toBe(
      Buffer.byteLength(body),
    );
    expect(await readFile(target, "utf8")).toBe(body);
  });

  it("extracts archives with one file and with several top-level entries", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-extract-flat-"));
    temporary.push(dir);
    const stage = join(dir, "stage");
    await mkdir(stage, { recursive: true });
    await writeFile(join(stage, "a.txt"), "a");
    await writeFile(join(stage, "b.txt"), "b");

    const single = join(dir, "single.tgz");
    await execFileAsync("tar", ["-czf", single, "-C", stage, "a.txt"]);
    const singleTarget = join(dir, "single");
    await extractArchive(single, singleTarget);
    expect(await readFile(join(singleTarget, "a.txt"), "utf8")).toBe("a");

    const multi = join(dir, "multi.tgz");
    await execFileAsync("tar", ["-czf", multi, "-C", stage, "a.txt", "b.txt"]);
    const multiTarget = join(dir, "multi");
    await extractArchive(multi, multiTarget);
    expect(await readFile(join(multiTarget, "b.txt"), "utf8")).toBe("b");
  });

  it.skipIf(!WINDOWS)("reads and extracts zip archives", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-zip-"));
    temporary.push(dir);
    const stage = join(dir, "stage");
    await mkdir(join(stage, "pkg", "bin"), { recursive: true });
    await writeFile(join(stage, "pkg", "bin", "demo"), "demo");
    const archive = join(dir, "demo.zip");
    await execFileAsync("tar", ["-a", "-cf", archive, "-C", stage, "pkg"]);
    const target = join(dir, "installed");
    await extractArchive(archive, target);
    expect(await readFile(join(target, "bin", "demo"), "utf8")).toBe("demo");
  });

  it("rejects empty archive entry names", () => {
    expect(() => assertSafeEntryName("")).toThrow(/unsafe archive entry/);
    expect(() => assertSafeEntryName("\0")).toThrow(/unsafe archive entry/);
  });
});
