import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  assertSafeEntryName,
  download,
  extractArchive,
  partialPath,
  sweepPartials,
} from "../src/index.js";
import { buildArchive, cleanupFlows, servers, temporary } from "./flows-support.js";

afterEach(cleanupFlows);
describe("download and archive extraction", () => {
  it("writes the body, reports progress and verifies a checksum", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-download-"));
    temporary.push(dir);
    const body = "hello-runtime";
    const server = createServer((_request, response) => {
      response.setHeader("content-length", String(Buffer.byteLength(body)));
      response.end(body);
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const target = join(dir, "file.txt");
    const progress: Array<[number, number | undefined]> = [];
    const size = await download(`http://127.0.0.1:${address.port}/file.txt`, target, {
      timeoutMs: 5_000,
      expectedSha256: createHash("sha256").update(body).digest("hex"),
      onProgress: (received, total) => progress.push([received, total]),
    });
    expect(size).toBe(Buffer.byteLength(body));
    expect(await readFile(target, "utf8")).toBe(body);
    expect(progress.at(-1)?.[0]).toBe(Buffer.byteLength(body));
  });

  it("verifies an npm-style SHA-512 integrity digest", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-download-"));
    temporary.push(dir);
    const body = "npm-tarball";
    const server = createServer((_request, response) => {
      response.end(body);
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const target = join(dir, "package.tgz");
    await download(`http://127.0.0.1:${address.port}/package.tgz`, target, {
      timeoutMs: 5_000,
      expectedSha512: createHash("sha512").update(body).digest("hex"),
    });
    expect(await readFile(target, "utf8")).toBe(body);
  });

  it("resumes a partial download with a Range request", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-resume-"));
    temporary.push(dir);
    const body = "hello-runtime";
    const prefix = "hello-";
    const ranges: Array<string | undefined> = [];
    const server = createServer((request, response) => {
      const range = request.headers.range;
      ranges.push(range);
      const start = range === `bytes=${prefix.length}-` ? prefix.length : 0;
      response.statusCode = start > 0 ? 206 : 200;
      response.setHeader("content-length", String(body.length - start));
      if (start > 0) {
        response.setHeader("content-range", `bytes ${start}-${body.length - 1}/${body.length}`);
      }
      response.end(body.slice(start));
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const url = `http://127.0.0.1:${address.port}/file.txt`;
    const target = join(dir, "file.txt");
    const part = partialPath(url, target);
    await writeFile(part, prefix);
    const progress: Array<[number, number | undefined]> = [];
    const size = await download(url, target, {
      timeoutMs: 5_000,
      expectedSha256: createHash("sha256").update(body).digest("hex"),
      onProgress: (received, total) => progress.push([received, total]),
    });

    expect(ranges).toEqual([`bytes=${prefix.length}-`]);
    expect(size).toBe(Buffer.byteLength(body));
    expect(await readFile(target, "utf8")).toBe(body);
    await expect(stat(part)).rejects.toMatchObject({ code: "ENOENT" });
    expect(progress.at(-1)?.[0]).toBe(Buffer.byteLength(body));
  });

  it("restarts when a server ignores Range and returns 200", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-ignore-range-"));
    temporary.push(dir);
    const body = "hello-runtime";
    const server = createServer((_request, response) => {
      response.setHeader("content-length", String(Buffer.byteLength(body)));
      response.end(body);
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const url = `http://127.0.0.1:${address.port}/file.txt`;
    const target = join(dir, "file.txt");
    await writeFile(partialPath(url, target), "hello-");
    await download(url, target, {
      timeoutMs: 5_000,
      expectedSha256: createHash("sha256").update(body).digest("hex"),
    });
    expect(await readFile(target, "utf8")).toBe(body);
  });

  it("drops an expired or oversized partial instead of resuming it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-part-limit-"));
    temporary.push(dir);
    const body = "hello-runtime";
    const ranges: Array<string | undefined> = [];
    const server = createServer((request, response) => {
      ranges.push(request.headers.range);
      response.setHeader("content-length", String(Buffer.byteLength(body)));
      response.end(body);
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const url = `http://127.0.0.1:${address.port}/file.txt`;
    const target = join(dir, "file.txt");
    const part = partialPath(url, target);
    await writeFile(part, "hello-");
    await utimes(part, new Date(0), new Date(0));
    await download(url, target, {
      timeoutMs: 5_000,
      expectedSha256: createHash("sha256").update(body).digest("hex"),
      partialMaxAgeMs: 1_000,
    });
    expect(ranges.at(-1)).toBeUndefined();
    expect(await readFile(target, "utf8")).toBe(body);

    await writeFile(part, "hello-");
    await download(url, target, {
      timeoutMs: 5_000,
      expectedSha256: createHash("sha256").update(body).digest("hex"),
      partialMaxBytes: 3,
    });
    expect(ranges.at(-1)).toBeUndefined();
    expect(await readFile(target, "utf8")).toBe(body);
  });

  it("sweeps stale and oversized partials in one cache directory", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-sweep-"));
    temporary.push(dir);
    const stale = join(dir, "stale.part");
    const big = join(dir, "big.part");
    const fresh = join(dir, "fresh.part");
    await writeFile(stale, "stale");
    await writeFile(big, "x".repeat(2_000));
    await writeFile(fresh, "fresh");
    await utimes(
      stale,
      new Date(Date.now() - 48 * 60 * 60 * 1000),
      new Date(Date.now() - 48 * 60 * 60 * 1000),
    );

    expect(await sweepPartials(dir, { maxAgeMs: 24 * 60 * 60 * 1000, maxBytes: 1_000 })).toBe(2);
    await expect(stat(stale)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(big)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await stat(fresh)).size).toBe(5);
    expect(await sweepPartials(dir, { maxAgeMs: 0, maxBytes: 0 })).toBe(0);
  });

  it("rejects HTTP failures and checksum mismatches", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-download-"));
    temporary.push(dir);
    const server = createServer((_request, response) => {
      response.statusCode = 404;
      response.end("missing");
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    await expect(
      download(`http://127.0.0.1:${address.port}/missing`, join(dir, "missing"), {
        timeoutMs: 5_000,
      }),
    ).rejects.toMatchObject({ code: "E_NETWORK" });

    const file = join(dir, "source.txt");
    await writeFile(file, "body");
    await expect(
      download(`file://${file}`, join(dir, "out.txt"), {
        timeoutMs: 5_000,
        expectedSha256: "deadbeef",
      }),
    ).rejects.toBeDefined();
  });

  it("extracts one top-level directory and strips it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-extract-"));
    temporary.push(dir);
    const archive = await buildArchive(dir);
    const target = join(dir, "installed");
    await extractArchive(archive.file, target);
    expect(await readFile(join(target, "bin", "demo"), "utf8")).toContain("demo 1.2.3");
  }, 20_000);

  it("rejects absolute, parent and drive-letter archive entries", () => {
    expect(() => assertSafeEntryName("../escape")).toThrow(/parent-directory/);
    expect(() => assertSafeEntryName("a/../../b")).toThrow(/parent-directory/);
    expect(() => assertSafeEntryName("/etc/passwd")).toThrow(/absolute/);
    expect(() => assertSafeEntryName("C:\\\\Windows\\\\system32")).toThrow(/absolute/);
    expect(() => assertSafeEntryName("bin/demo")).not.toThrow();
  });
});
