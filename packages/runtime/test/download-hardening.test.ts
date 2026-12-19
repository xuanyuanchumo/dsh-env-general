import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { download, partialPath, pipeResponseToFile, sweepCache } from "../src/index.js";
import { ErrorCode } from "dsh-env-core";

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
  return `http://127.0.0.1:${address.port}/archive`;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

async function scratch(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

describe("streaming byte cap", () => {
  it("aborts a response that exceeds the cap and removes the partial", async () => {
    const dir = await scratch("dsh-env-cap-");
    const url = await serve((_request, response) => {
      response.setHeader("content-length", "4096");
      response.end("x".repeat(4096));
    });
    const target = join(dir, "archive.tar.gz");
    await expect(
      download(url, target, {
        timeoutMs: 5_000,
        maxBytes: 1024,
        expectedSha256: undefined,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.valueInvalid });
    expect(await exists(partialPath(url, target))).toBe(false);
    expect(await exists(target)).toBe(false);
  });

  it("caps a resumed body against the whole file, not the new chunk", async () => {
    const dir = await scratch("dsh-env-cap-resume-");
    const body = "y".repeat(2048);
    const url = await serve((_request, response) => {
      response.setHeader("content-length", String(body.length));
      response.end(body);
    });
    const target = join(dir, "archive.tar.gz");
    // A 1500-byte partial plus the remaining 548 must trip a 1800-byte cap.
    await writeFile(partialPath(url, target), "y".repeat(1500));
    await expect(
      download(url, target, {
        timeoutMs: 5_000,
        maxBytes: 1800,
        expectedSha512: "0".repeat(128),
      }),
    ).rejects.toMatchObject({ code: ErrorCode.valueInvalid });
  });
});

describe("bounded retries", () => {
  it("retries a 5xx response and succeeds on the next attempt", async () => {
    const dir = await scratch("dsh-env-retry-");
    const body = "retry-body";
    let calls = 0;
    const url = await serve((_request, response) => {
      calls += 1;
      if (calls === 1) {
        response.statusCode = 503;
        response.end("busy");
        return;
      }
      response.setHeader("content-length", String(body.length));
      response.end(body);
    });
    const target = join(dir, "archive.tar.gz");
    await expect(
      download(url, target, { timeoutMs: 5_000, retries: 1, retryDelayMs: 1 }),
    ).resolves.toBe(body.length);
    expect(calls).toBe(2);
    expect(await readFile(target, "utf8")).toBe(body);
  });

  it("times out only when the body stalls, keeps the partial and resumes on retry", async () => {
    const dir = await scratch("dsh-env-stall-");
    const body = "hello-slow-archive";
    const sha256 = createHash("sha256").update(body).digest("hex");
    const ranges: Array<string | undefined> = [];
    let calls = 0;
    const url = await serve((request, response) => {
      calls += 1;
      ranges.push(request.headers.range);
      if (calls === 1) {
        response.setHeader("content-length", String(body.length));
        response.write(body.slice(0, 4));
        return;
      }
      if (request.headers.range) {
        const start = Number(/bytes=(\d+)-/u.exec(request.headers.range)?.[1]);
        response.statusCode = 206;
        response.setHeader("content-range", `bytes ${start}-${body.length - 1}/${body.length}`);
        response.setHeader("content-length", String(body.length - start));
        response.end(body.slice(start));
        return;
      }
      response.setHeader("content-length", String(body.length));
      response.end(body);
    });
    const target = join(dir, "archive.tar.gz");
    await expect(
      download(url, target, {
        timeoutMs: 120,
        retries: 1,
        retryDelayMs: 10,
        expectedSha256: sha256,
      }),
    ).resolves.toBe(body.length);
    expect(calls).toBe(2);
    expect(ranges).toEqual([undefined, "bytes=4-"]);
    expect(await readFile(target, "utf8")).toBe(body);
    expect(await exists(partialPath(url, target))).toBe(false);
  });

  it("reports a stalled download without retry budget and keeps partial for later resume", async () => {
    const dir = await scratch("dsh-env-stall-once-");
    const body = "0123456789";
    const url = await serve((_request, response) => {
      response.setHeader("content-length", String(body.length));
      response.write(body.slice(0, 3));
    });
    const target = join(dir, "archive.tar.gz");
    await expect(
      download(url, target, {
        timeoutMs: 100,
        retries: 0,
        expectedSha256: createHash("sha256").update(body).digest("hex"),
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.network,
      message: expect.stringContaining("download stalled"),
    });
    expect(await readFile(partialPath(url, target), "utf8")).toBe("012");
  });

  it("reports a stalled request when response headers never arrive", async () => {
    const dir = await scratch("dsh-env-request-stall-");
    const url = await serve((_request, response) => {
      const timer = setTimeout(() => response.destroy(), 260);
      timer.unref?.();
    });
    await expect(
      download(url, join(dir, "archive.tar.gz"), { timeoutMs: 80, retries: 0 }),
    ).rejects.toMatchObject({
      code: ErrorCode.network,
      message: expect.stringContaining("download stalled"),
    });
  });

  it("reports an interrupted body without discarding the partial", async () => {
    const dir = await scratch("dsh-env-interrupted-");
    const body = "0123456789";
    const url = await serve((_request, response) => {
      response.setHeader("content-length", String(body.length));
      response.write(body.slice(0, 4));
      setTimeout(() => response.destroy(), 30);
    });
    const target = join(dir, "archive.tar.gz");
    await expect(
      download(url, target, {
        timeoutMs: 1_000,
        retries: 0,
        expectedSha256: createHash("sha256").update(body).digest("hex"),
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.network,
      message: expect.stringContaining("download interrupted"),
    });
    expect(await readFile(partialPath(url, target), "utf8")).toBe(body.slice(0, 4));
  });

  it("flushes accepted bytes before reporting an interrupted body", async () => {
    // Destroying the socket right after the first chunk reached the kernel
    // exposes the flush race: an error path that destroys the write stream
    // without ending it leaves the .part file empty even though bytes arrived.
    for (let round = 0; round < 8; round += 1) {
      const dir = await scratch("dsh-env-interrupted-flush-");
      const body = "0123456789";
      const url = await serve((_request, response) => {
        response.setHeader("content-length", String(body.length));
        response.write(body.slice(0, 4), () => response.destroy());
      });
      const target = join(dir, "archive.tar.gz");
      await expect(
        download(url, target, {
          timeoutMs: 1_000,
          retries: 0,
          expectedSha256: createHash("sha256").update(body).digest("hex"),
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.network,
        message: expect.stringContaining("download interrupted"),
      });
      expect(await readFile(partialPath(url, target), "utf8")).toBe(body.slice(0, 4));
    }
  });

  it("resumes an interrupted body from the flushed bytes", async () => {
    const dir = await scratch("dsh-env-interrupted-resume-");
    const body = "0123456789";
    const ranges: Array<string | undefined> = [];
    let calls = 0;
    const url = await serve((request, response) => {
      calls += 1;
      ranges.push(request.headers.range);
      if (calls === 1) {
        response.setHeader("content-length", String(body.length));
        response.write(body.slice(0, 4), () => response.destroy());
        return;
      }
      const start = Number(/bytes=(\d+)-/u.exec(request.headers.range ?? "")?.[1] ?? 0);
      response.statusCode = start > 0 ? 206 : 200;
      if (start > 0) {
        response.setHeader("content-range", `bytes ${start}-${body.length - 1}/${body.length}`);
      }
      response.setHeader("content-length", String(body.length - start));
      response.end(body.slice(start));
    });
    const target = join(dir, "archive.tar.gz");
    const sha = createHash("sha256").update(body).digest("hex");
    await expect(
      download(url, target, { timeoutMs: 1_000, retries: 0, expectedSha256: sha }),
    ).rejects.toMatchObject({ code: ErrorCode.network });
    expect(await readFile(partialPath(url, target), "utf8")).toBe(body.slice(0, 4));
    await expect(
      download(url, target, { timeoutMs: 1_000, retries: 0, expectedSha256: sha }),
    ).resolves.toBe(body.length);
    expect(ranges).toEqual([undefined, "bytes=4-"]);
    expect(await readFile(target, "utf8")).toBe(body);
  });

  it("flushes accepted chunks when the response stream closes without end or error", async () => {
    const dir = await scratch("dsh-env-close-without-end-");
    const source = new Readable({ read() {} });
    const transform = new Transform({
      transform(chunk, _encoding, done) {
        done(null, chunk);
      },
    });
    const writer = createWriteStream(join(dir, "out.bin"));
    const pending = pipeResponseToFile(source, transform, writer);
    source.push("ab");
    source.once("data", () => {
      // Premature close without `end` or `error`: a naive pipe would hang here.
      source.destroy();
    });
    await expect(pending).rejects.toThrow("response stream closed before end");
    expect(await readFile(join(dir, "out.bin"), "utf8")).toBe("ab");
  });

  it("surfaces a writer failure promptly instead of hanging", async () => {
    const dir = await scratch("dsh-env-writer-error-");
    const target = join(dir, "blocked");
    await mkdir(target);
    const source = Readable.from(["payload"]);
    const transform = new Transform({
      transform(chunk, _encoding, done) {
        done(null, chunk);
      },
    });
    // Opening a directory as a file stream fails with EISDIR (or the first
    // write does on POSIX); either way the helper must settle with that error.
    const writer = createWriteStream(target);
    await expect(pipeResponseToFile(source, transform, writer)).rejects.toBeTruthy();
  });

  it("rejects when the writer closes before finishing without an error", async () => {
    const dir = await scratch("dsh-env-writer-close-");
    const source = new Readable({ read() {} });
    const transform = new Transform({
      transform(chunk, _encoding, done) {
        done(null, chunk);
      },
    });
    const writer = createWriteStream(join(dir, "out.bin"));
    const pending = pipeResponseToFile(source, transform, writer);
    writer.destroy();
    await expect(pending).rejects.toThrow("write stream closed before finish");
    source.destroy();
  });

  it("maps an external abort while waiting for headers to E_ABORTED", async () => {
    const dir = await scratch("dsh-env-headers-abort-");
    const url = await serve(() => {
      // Never send headers: the request stays pending until the caller cancels.
    });
    const controller = new AbortController();
    const pending = download(url, join(dir, "archive.tar.gz"), {
      timeoutMs: 5_000,
      retries: 0,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 30);
    await expect(pending).rejects.toMatchObject({ code: ErrorCode.aborted });
  });

  it("maps an external abort during the response body to E_ABORTED", async () => {
    const dir = await scratch("dsh-env-body-abort-");
    const body = "0123456789";
    const url = await serve((_request, response) => {
      response.setHeader("content-length", String(body.length));
      const timer = setInterval(() => response.write("x"), 20);
      response.on("close", () => clearInterval(timer));
    });
    const controller = new AbortController();
    const pending = download(url, join(dir, "archive.tar.gz"), {
      timeoutMs: 5_000,
      retries: 0,
      signal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 70));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: ErrorCode.aborted });
  });

  it("does not retry a decided client error", async () => {
    const dir = await scratch("dsh-env-404-");
    let calls = 0;
    const url = await serve((_request, response) => {
      calls += 1;
      response.statusCode = 404;
      response.end("missing");
    });
    const target = join(dir, "archive.tar.gz");
    await expect(
      download(url, target, { timeoutMs: 5_000, retries: 3, retryDelayMs: 1 }),
    ).rejects.toMatchObject({ code: ErrorCode.network });
    expect(calls).toBe(1);
  });

  it("stops between attempts when the caller cancels", async () => {
    const dir = await scratch("dsh-env-cancel-");
    const controller = new AbortController();
    const url = await serve((_request, response) => {
      response.statusCode = 502;
      response.end("bad gateway");
    });
    const target = join(dir, "archive.tar.gz");
    await expect(
      download(url, target, {
        timeoutMs: 5_000,
        retries: 2,
        retryDelayMs: 50,
        signal: controller.signal,
        onProgress: () => controller.abort(),
      }),
    ).rejects.toMatchObject({ code: ErrorCode.aborted });
  });
});

describe("cache sweep", () => {
  it("removes stale parts and abandoned archives", async () => {
    const dir = await scratch("dsh-env-sweep-");
    const oldPart = join(dir, "a.tar.gz.deadbeef.part");
    const oldArchive = join(dir, "b.tar.gz");
    const fresh = join(dir, "c.tar.gz");
    await writeFile(oldPart, "partial");
    await writeFile(oldArchive, "archive");
    await writeFile(fresh, "fresh");
    const old = new Date(0);
    await utimes(oldPart, old, old);
    await utimes(oldArchive, old, old);

    const result = await sweepCache(dir, { maxAgeMs: 60_000, maxBytes: 0 });
    expect(result).toEqual({ removed: 2, bytes: "partial".length + "archive".length });
    expect(await exists(oldPart)).toBe(false);
    expect(await exists(oldArchive)).toBe(false);
    expect(await exists(fresh)).toBe(true);
  });

  it("removes files larger than the per-file cap", async () => {
    const dir = await scratch("dsh-env-sweep-size-");
    const big = join(dir, "big.tar.gz");
    await writeFile(big, "0123456789");
    expect(await sweepCache(dir, { maxAgeMs: 0, maxBytes: 5 })).toEqual({
      removed: 1,
      bytes: 10,
    });
  });

  it("evicts oldest files over the total budget but keeps young ones", async () => {
    const dir = await scratch("dsh-env-sweep-total-");
    const old = join(dir, "old.tar.gz");
    const young = join(dir, "young.tar.gz");
    await writeFile(old, "a".repeat(600));
    await writeFile(young, "b".repeat(600));
    const past = new Date(Date.now() - 60 * 60 * 1000);
    await utimes(old, past, past);

    const result = await sweepCache(dir, { maxAgeMs: 0, maxBytes: 0, maxTotalBytes: 600 });
    expect(result).toEqual({ removed: 1, bytes: 600 });
    expect(await exists(old)).toBe(false);
    expect(await exists(young)).toBe(true);
  });

  it("keeps every file when the budget is disabled or satisfied", async () => {
    const dir = await scratch("dsh-env-sweep-keep-");
    await writeFile(join(dir, "one.tar.gz"), "a".repeat(100));
    expect(await sweepCache(dir, { maxAgeMs: 0, maxBytes: 0 })).toEqual({ removed: 0, bytes: 0 });
    expect(await sweepCache(dir, { maxAgeMs: 0, maxBytes: 0, maxTotalBytes: 1024 })).toEqual({
      removed: 0,
      bytes: 0,
    });
    expect(await sweepCache(join(dir, "missing"), {})).toEqual({ removed: 0, bytes: 0 });
  });
});
