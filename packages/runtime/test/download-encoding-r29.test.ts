import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { ErrorCode } from "dsh-env-core";
import { download, partialPath } from "../src/index.js";

const temporary: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((done) => {
          server.closeAllConnections();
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
  return `http://127.0.0.1:${address.port}`;
}

async function scratch(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

describe("download raw-byte and unknown-length guarantees (R29)", () => {
  it("requests identity encoding on an initial transfer", async () => {
    const dir = await scratch("dsh-env-identity-initial-");
    const encodings: Array<string | undefined> = [];
    const base = await serve((request, response) => {
      encodings.push(request.headers["accept-encoding"]);
      response.end("payload");
    });
    const target = join(dir, "initial.bin");
    await expect(download(`${base}/initial.bin`, target, { timeoutMs: 5_000 })).resolves.toBe(7);
    expect(encodings).toEqual(["identity"]);
    expect(await readFile(target, "utf8")).toBe("payload");
  });

  it("requests identity encoding on resumed transfers", async () => {
    const dir = await scratch("dsh-env-identity-");
    const requests: Array<{ encoding?: string; range?: string }> = [];
    const body = "hello world";
    const base = await serve((request, response) => {
      requests.push({
        encoding: request.headers["accept-encoding"],
        range: request.headers.range,
      });
      if (request.headers.range === "bytes=6-") {
        response.statusCode = 206;
        response.setHeader("content-range", `bytes 6-${body.length - 1}/${body.length}`);
        response.end(body.slice(6));
        return;
      }
      response.end(body);
    });
    const target = join(dir, "demo.bin");
    const url = `${base}/demo.bin`;
    await writeFile(partialPath(url, target), body.slice(0, 6));
    await expect(
      download(url, target, {
        timeoutMs: 5_000,
        expectedSha256: createHash("sha256").update(body).digest("hex"),
      }),
    ).resolves.toBe(body.length);
    expect(await readFile(target, "utf8")).toBe(body);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.range).toBe("bytes=6-");
    expect(requests[0]?.encoding?.split(",").map((value) => value.trim())).toContain("identity");
  });

  it("refuses a compressed response without retrying or keeping files", async () => {
    const dir = await scratch("dsh-env-encoding-");
    let calls = 0;
    const compressed = gzipSync("compressed archive body");
    const base = await serve((_request, response) => {
      calls += 1;
      response.setHeader("content-encoding", "gzip");
      response.setHeader("content-length", String(compressed.length));
      response.end(compressed);
    });
    const target = join(dir, "demo.tgz");
    const url = `${base}/demo.tgz`;
    await expect(
      download(url, target, { timeoutMs: 5_000, retries: 2, retryDelayMs: 1 }),
    ).rejects.toMatchObject({
      code: ErrorCode.network,
      message: expect.stringContaining("content-encoding gzip"),
      details: { contentEncoding: "gzip", retryable: false },
    });
    expect(calls).toBe(1);
    expect(await exists(target)).toBe(false);
    expect(await exists(partialPath(url, target))).toBe(false);
  });

  it("aborts a chunked transfer when monitored free space drops below the reserve", async () => {
    const dir = await scratch("dsh-env-monitor-");
    const chunk = Buffer.alloc(5 * 1024 * 1024, 97);
    let calls = 0;
    const base = await serve((_request, response) => {
      calls += 1;
      response.write(chunk);
      response.end();
    });
    const target = join(dir, "big.bin");
    const url = `${base}/big.bin`;
    let probes = 0;
    await expect(
      download(url, target, {
        timeoutMs: 5_000,
        retries: 2,
        retryDelayMs: 1,
        diskFree: async () => {
          probes += 1;
          return probes === 1 ? 20 * 1024 * 1024 : 1024;
        },
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.diskFull,
      message: expect.stringContaining("need at least 16777216 bytes free"),
    });
    expect(calls).toBe(1);
    expect(probes).toBeGreaterThanOrEqual(2);
    expect(await exists(target)).toBe(false);
    expect(await exists(partialPath(url, target))).toBe(false);
  });

  it("completes a chunked transfer when monitored free space stays above the reserve", async () => {
    const dir = await scratch("dsh-env-monitor-ok-");
    const chunk = Buffer.alloc(5 * 1024 * 1024, 98);
    let calls = 0;
    const base = await serve((_request, response) => {
      calls += 1;
      response.write(chunk);
      response.end();
    });
    const target = join(dir, "ok.bin");
    const url = `${base}/ok.bin`;
    let probes = 0;
    const size = await download(url, target, {
      timeoutMs: 5_000,
      diskFree: async () => {
        probes += 1;
        return 32 * 1024 * 1024;
      },
    });
    expect(size).toBe(chunk.length);
    expect(calls).toBe(1);
    expect(probes).toBeGreaterThanOrEqual(2);
    expect((await stat(target)).size).toBe(chunk.length);
  });
});
