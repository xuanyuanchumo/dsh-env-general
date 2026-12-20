import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "dsh-env-core";
import {
  Config,
  EnvRuntimeService,
  assertSafeEntryName,
  download,
  extractArchive,
  metricsSnapshot,
  partialPath,
  resetMetrics,
  sweepPartials,
  type RuntimeSpec,
} from "../src/index.js";

const execFileAsync = promisify(execFile);
const temporary: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))),
  );
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
  delete process.env.DSH_DEMO_HOME;
});

async function serve(
  payload: string | (() => string),
  archive?: string,
  signature?: Buffer,
  indexSignature?: (body: string) => Buffer,
) {
  const text = () => (typeof payload === "function" ? payload() : payload);
  const server = createServer(async (request, response) => {
    if (request.url === "/index.json.sig" && indexSignature) {
      response.end(indexSignature(text()));
      return;
    }
    if (request.url === "/index.json") {
      const etag = `"${createHash("sha1").update(text()).digest("hex").slice(0, 12)}"`;
      response.setHeader("content-type", "application/json");
      response.setHeader("etag", etag);
      if (request.headers["if-none-match"] === etag) {
        response.statusCode = 304;
        response.end();
        return;
      }
      response.end(text());
      return;
    }
    if (request.url === "/demo.tgz.sig" && signature) {
      response.end(signature);
      return;
    }
    if (request.url === "/demo.tgz" && archive) {
      const bytes = await readFile(archive);
      const range = request.headers.range;
      const match = /^bytes=(\d+)-$/u.exec(range ?? "");
      const start = match ? Number(match[1]) : 0;
      response.setHeader("content-type", "application/gzip");
      if (start > 0 && start < bytes.length) {
        response.statusCode = 206;
        response.setHeader("content-range", `bytes ${start}-${bytes.length - 1}/${bytes.length}`);
        response.setHeader("content-length", String(bytes.length - start));
        response.end(bytes.subarray(start));
        return;
      }
      response.end(bytes);
      return;
    }
    response.statusCode = 404;
    response.end("missing");
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server did not bind");
  return `http://127.0.0.1:${address.port}`;
}

async function buildArchive(dir: string): Promise<{ file: string; sha256: string }> {
  const stage = join(dir, "stage");
  await mkdir(join(stage, "demo", "bin"), { recursive: true });
  await writeFile(join(stage, "demo", "bin", "demo"), "#!/bin/sh\necho demo 1.2.3\n");
  const file = join(dir, "demo.tgz");
  await execFileAsync("tar", ["-czf", file, "-C", stage, "demo"]);
  const sha256 = createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
  return { file, sha256 };
}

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

describe("runtime service native lifecycle", () => {
  it("installs, lists, switches and removes a runtime through a real archive", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-flow-"));
    temporary.push(dataDir);
    const archive = await buildArchive(dataDir);
    const base = await serve(
      () =>
        JSON.stringify([
          { version: "1.2.3", url: `${base}/demo.tgz`, sha256: archive.sha256 },
          { version: "1.2.4", url: `${base}/demo.tgz`, sha256: archive.sha256 },
        ]),
      archive.file,
    );

    const ctx = new Context();
    const core = new EnvService(
      ctx,
      {
        storageBackend: "json",
        dataDir,
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const spec: RuntimeSpec = {
      id: "demo",
      displayName: "Demo",
      adapter: "native",
      envKey: "DSH_DEMO_HOME",
      root: join(dataDir, "runtimes", "demo"),
      binSubdir: "bin",
      exe: "demo",
      versionArgs: ["--version"],
      sources: [{ id: "local", kind: "custom", url: `${base}/index.json`, format: "json" }],
    };
    const service = new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [spec] }));

    const installed = await service.install("demo", "1.2.3");
    expect(installed).toMatchObject({ runtimeId: "demo", version: "1.2.3", source: "local" });
    expect(installed.bytes).toBeGreaterThan(0);

    const second = await service.install("demo", "1.2.4");
    expect(second.version).toBe("1.2.4");
    const ranged = await service.install("demo", "1.2.x");
    expect(ranged.version).toBe("1.2.4");
    expect(ranged.source).toBe("installed");
    await expect(service.install("demo", "9.9.9")).rejects.toMatchObject({
      code: "E_VERSION_NOT_FOUND",
    });

    const rows = await service.list();
    expect(rows[0]?.installed).toEqual(["1.2.4", "1.2.3"]);
    expect(rows[0]?.selected).toBe(true);
    expect(rows[0]?.active).toBeUndefined();
    expect(rows[0]?.nativeRoot).toBe(join(dataDir, "runtimes", "demo"));
    expect(rows[0]?.adapterRoot).toBeUndefined();
    expect(rows[0]?.nativeInstalled).toEqual(["1.2.4", "1.2.3"]);

    const versions = await service.versions("demo");
    expect(versions.versions.map((row) => [row.version, row.installed])).toEqual(
      expect.arrayContaining([
        ["1.2.3", true],
        ["1.2.4", true],
      ]),
    );
    expect(versions).toMatchObject({
      adapter: "native",
      root: join(dataDir, "runtimes", "demo"),
      nativeRoot: join(dataDir, "runtimes", "demo"),
      nativeInstalled: ["1.2.4", "1.2.3"],
    });
    expect(versions.adapterRoot).toBeUndefined();

    const preview = await service.use("demo", "1.2.3", "project", { dryRun: true });
    expect(preview).toMatchObject({ dryRun: true, applied: 0 });
    expect(preview.planId).toBeTruthy();
    expect(await service.current("demo", "project")).toBeUndefined();

    await service.use("demo", "1.2.3", "project");
    expect(await service.current("demo", "project")).toBe("1.2.3");
    expect((await service.list())[0]?.active).toBe("1.2.3");

    await expect(service.remove("demo", "1.2.3")).rejects.toMatchObject({
      message: expect.stringContaining("active"),
    });
    await service.remove("demo", "1.2.4");
    expect((await service.list())[0]?.installed).toEqual(["1.2.3"]);

    process.env.DSH_DEMO_HOME = "7.7.7";
    expect(await service.detect("demo")).toEqual({
      version: "7.7.7",
      path: "7.7.7",
      raw: "7.7.7",
    });
    expect(await core.ready()).toBeUndefined();
  });

  it("falls back to the built-in downloader when the external manager cannot install", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-fallback-"));
    temporary.push(dataDir);
    const archive = await buildArchive(dataDir);
    let base = "";
    const url = await serve(
      () =>
        JSON.stringify([
          { version: "1.2.3", url: `${base}/demo.tgz`, sha256: archive.sha256 },
          { version: "1.2.4", url: `${base}/demo.tgz`, sha256: archive.sha256 },
        ]),
      archive.file,
    );
    base = url;
    const ctx = new Context();
    const core = new EnvService(
      ctx,
      {
        storageBackend: "json",
        dataDir,
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const spec: RuntimeSpec = {
      id: "demo",
      displayName: "Demo",
      adapter: "nvm",
      envKey: "DSH_DEMO_HOME",
      root: join(dataDir, "runtimes", "demo"),
      binSubdir: "bin",
      exe: "demo",
      versionArgs: ["--version"],
      sources: [{ id: "local", kind: "custom", url: `${base}/index.json`, format: "json" }],
    };
    const service = new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [spec] }));
    const internals = service as unknown as {
      runCommand: (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
    };
    vi.spyOn(internals, "runCommand").mockRejectedValue(
      new Error("nvm failed: Node.js v1.2.3 is not yet released or is not available"),
    );
    const progress: string[] = [];
    const result = await service.install("demo", "1.2.3", undefined, undefined, (line) =>
      progress.push(line),
    );
    expect(result).toMatchObject({
      runtimeId: "demo",
      version: "1.2.3",
      source: "local",
    });
    expect(progress.some((line) => line.includes("改用内置下载"))).toBe(true);
    expect(await readFile(join(spec.root!, "1.2.3", "bin", "demo"), "utf8")).toContain(
      "demo 1.2.3",
    );
    const rows = await service.list();
    expect(rows[0]?.installed).toEqual(["1.2.3"]);
    expect(rows[0]?.adapter).toBe("nvm");
    expect(rows[0]?.nativeRoot).toBe(join(dataDir, "runtimes", "demo"));
    expect(rows[0]?.adapterRoot).toBeTruthy();
    expect(rows[0]?.root).toBe(rows[0]?.adapterRoot);
    expect(rows[0]?.nativeInstalled).toEqual(["1.2.3"]);
    const listed = await service.versions("demo");
    expect(listed).toMatchObject({
      adapter: "nvm",
      root: rows[0]?.adapterRoot,
      adapterRoot: rows[0]?.adapterRoot,
      nativeRoot: join(dataDir, "runtimes", "demo"),
      nativeInstalled: ["1.2.3"],
    });
    expect(await core.ready()).toBeUndefined();
  });

  it("installs from an Ed25519-signed source and fails closed with a wrong key", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-signed-"));
    temporary.push(dataDir);
    const archive = await buildArchive(dataDir);
    const pair = generateKeyPairSync("ed25519");
    const digest = createHash("sha256")
      .update(await readFile(archive.file))
      .digest();
    const signature = sign(null, digest, pair.privateKey);
    const jwk = pair.publicKey.export({ format: "jwk" });
    if (!jwk.x) throw new Error("missing Ed25519 JWK x");
    const publicKey = Buffer.from(jwk.x, "base64url").toString("base64");
    const indexSignature = (body: string): Buffer =>
      sign(null, createHash("sha256").update(body).digest(), pair.privateKey);

    let version = "1.2.3";
    let base = "";
    const url = await serve(
      () => JSON.stringify([{ version, url: `${base}/demo.tgz`, sha256: archive.sha256 }]),
      archive.file,
      signature,
      indexSignature,
    );
    base = url;
    const spec: RuntimeSpec = {
      id: "demo",
      displayName: "Demo",
      adapter: "native",
      envKey: "DSH_DEMO_HOME",
      root: join(dataDir, "runtimes", "demo"),
      binSubdir: "bin",
      exe: "demo",
      versionArgs: ["--version"],
      sources: [
        {
          id: "signed",
          kind: "custom",
          url: `${base}/index.json`,
          format: "json",
          signature: {
            algorithm: "ed25519-sha256",
            publicKey,
            url: "{url}.sig",
          },
          indexSignature: {
            algorithm: "ed25519-sha256",
            publicKey,
            url: "{url}.sig",
          },
        },
      ],
    };
    const ctx = new Context();
    new EnvService(
      ctx,
      {
        storageBackend: "json",
        dataDir,
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const service = new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [spec] }));
    expect(await service.install("demo", "1.2.3")).toMatchObject({
      runtimeId: "demo",
      version: "1.2.3",
      source: "signed",
    });

    version = "1.2.4";
    const wrongJwk = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" });
    if (!wrongJwk.x) throw new Error("missing wrong Ed25519 JWK x");
    const wrongKey = Buffer.from(wrongJwk.x, "base64url").toString("base64");
    const ctx2 = new Context();
    new EnvService(
      ctx2,
      {
        storageBackend: "json",
        dataDir,
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const wrongService = new EnvRuntimeService(
      ctx2,
      Config({
        dataDir,
        runtimes: [
          {
            ...spec,
            sources: [
              {
                id: "signed",
                kind: "custom",
                url: `${base}/index.json`,
                format: "json",
                signature: {
                  algorithm: "ed25519-sha256",
                  publicKey: wrongKey,
                  url: "{url}.sig",
                },
                indexSignature: {
                  algorithm: "ed25519-sha256",
                  publicKey: wrongKey,
                  url: "{url}.sig",
                },
              },
            ],
          },
        ],
      }),
    );
    await expect(wrongService.install("demo", "1.2.4")).rejects.toMatchObject({
      code: "E_SIGNATURE_INVALID",
    });
    expect((await wrongService.list())[0]?.installed).toEqual(["1.2.3"]);
  });

  it("falls back to the next source when the first download fails", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-failover-"));
    temporary.push(dataDir);
    const archive = await buildArchive(dataDir);
    let badBase = "";
    const bad = await serve(() =>
      JSON.stringify([{ version: "1.2.3", url: `${badBase}/missing.tgz`, sha256: archive.sha256 }]),
    );
    badBase = bad;
    let goodBase = "";
    const good = await serve(
      () =>
        JSON.stringify([{ version: "1.2.3", url: `${goodBase}/demo.tgz`, sha256: archive.sha256 }]),
      archive.file,
    );
    goodBase = good;
    const ctx = new Context();
    new EnvService(
      ctx,
      {
        storageBackend: "json",
        dataDir,
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const spec: RuntimeSpec = {
      id: "demo",
      displayName: "Demo",
      adapter: "native",
      envKey: "DSH_DEMO_HOME",
      root: join(dataDir, "runtimes", "demo"),
      binSubdir: "bin",
      exe: "demo",
      versionArgs: ["--version"],
      sources: [
        { id: "bad", kind: "custom", url: `${bad}/index.json`, format: "json", priority: 10 },
        { id: "good", kind: "custom", url: `${good}/index.json`, format: "json", priority: 0 },
      ],
    };
    const service = new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [spec] }));
    const result = await service.install("demo", "1.2.3");
    expect(result.source).toBe("good");
    expect(result.version).toBe("1.2.3");
  });

  it("reuses a partial left by an interrupted source with a Range request", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-part-"));
    temporary.push(dataDir);
    const archive = await buildArchive(dataDir);
    const bytes = await readFile(archive.file);
    const prefixBytes = Math.floor(bytes.length / 2);
    let base = "";
    const index = () =>
      JSON.stringify([{ version: "1.2.3", url: `${base}/demo.tgz`, sha256: archive.sha256 }]);
    base = await serve(index, archive.file);

    const ctx = new Context();
    new EnvService(
      ctx,
      {
        storageBackend: "json",
        dataDir,
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const spec: RuntimeSpec = {
      id: "demo",
      displayName: "Demo",
      adapter: "native",
      envKey: "DSH_DEMO_HOME",
      root: join(dataDir, "runtimes", "demo"),
      binSubdir: "bin",
      exe: "demo",
      versionArgs: ["--version"],
      sources: [{ id: "lifecycle", kind: "custom", url: `${base}/index.json`, format: "json" }],
    };
    const service = new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [spec] }));
    const archiveTarget = join(spec.root, ".cache", "demo.tgz");
    const part = partialPath(`${base}/demo.tgz`, archiveTarget);
    await mkdir(join(spec.root, ".cache"), { recursive: true });
    await writeFile(part, bytes.subarray(0, prefixBytes));

    const result = await service.install("demo", "1.2.3");
    expect(result).toMatchObject({ runtimeId: "demo", version: "1.2.3", source: "lifecycle" });
    expect(await readFile(join(spec.root, "1.2.3", "bin", "demo"), "utf8")).toContain("demo 1.2.3");
  });

  it("reuses an installed directory, rejects unsafe versions and supports background jobs", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-flow-"));
    temporary.push(dataDir);
    const ctx = new Context();
    new EnvService(
      ctx,
      {
        storageBackend: "json",
        dataDir,
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const root = join(dataDir, "runtimes", "demo");
    await mkdir(join(root, "1.0.0", "bin"), { recursive: true });
    await writeFile(join(root, "1.0.0", "bin", "demo"), "x");
    const spec: RuntimeSpec = {
      id: "demo",
      displayName: "Demo",
      adapter: "native",
      envKey: "DSH_DEMO_HOME",
      root,
      binSubdir: "bin",
      exe: "demo",
      versionArgs: ["--version"],
      sources: [],
    };
    const service = new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [spec] }));

    const reused = await service.install("demo", "1.0.0");
    expect(reused.source).toBe("installed");
    await expect(service.install("demo", "../../etc")).rejects.toMatchObject({
      code: "E_VERSION_NOT_FOUND",
    });
    await expect(service.install("demo", "2.0.0")).rejects.toMatchObject({
      code: "E_VERSION_NOT_FOUND",
    });

    const job = service.installBackground("demo", "2.0.0");
    expect(job).toMatch(/[0-9a-f-]{8}/);
    await new Promise((done) => setTimeout(done, 60));
    expect(service.jobGet(job)?.status).toBe("failed");
    expect(service.jobList()).toHaveLength(1);
    expect(service.jobCancel(job)).toBe(false);
  });

  it("adds, updates, probes and removes sources while rejecting unsafe URLs", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-source-"));
    temporary.push(dataDir);
    const base = await serve(JSON.stringify([{ version: "1.0.0", url: "/x.tgz" }]));
    const ctx = new Context();
    new EnvService(
      ctx,
      {
        storageBackend: "json",
        dataDir,
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const spec: RuntimeSpec = {
      id: "demo",
      displayName: "Demo",
      adapter: "native",
      envKey: "DSH_DEMO_HOME",
      root: join(dataDir, "rt"),
      binSubdir: "",
      exe: "demo",
      versionArgs: ["--version"],
      sources: [{ id: "official", kind: "official", url: `${base}/index.json`, format: "json" }],
    };
    const service = new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [spec] }));
    const jwk = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" });
    if (!jwk.x) throw new Error("missing Ed25519 JWK x");
    const publicKey = Buffer.from(jwk.x, "base64url").toString("base64");

    const added = await service.addSource("demo", {
      id: "local",
      kind: "custom",
      url: `${base}/index.json`,
      format: "json",
    });
    expect(added.id).toBe("local");
    expect(await service.testSources("demo", "local")).toEqual([
      { id: "local", ok: true, count: 1, latencyMs: expect.any(Number) },
    ]);
    const scored = await service.sources("demo");
    expect(scored.find((source) => source.id === "official")?.score).toBe(80);
    const local = scored.find((source) => source.id === "local");
    expect(local?.health?.confidence).toBe(0.65);
    expect(local?.health?.latencyMs).toBeGreaterThanOrEqual(1);
    expect(local?.score).toBeGreaterThan(72);
    const customDefault = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, runtimes: [spec], defaultMirror: "custom" }),
    );
    expect((await customDefault.sources("demo"))[0]?.score).toBe(70);
    await expect(
      service.addSource("demo", {
        id: "official",
        kind: "custom",
        url: `${base}/index.json`,
        format: "json",
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(service.removeSource("demo", "official")).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    const updated = await service.addSource("demo", {
      id: "local",
      kind: "custom",
      url: "https://x.test/index.json",
      format: "json",
    });
    expect(updated.url).toBe("https://x.test/index.json");
    expect((await service.sources("demo")).map(({ id, builtin }) => ({ id, builtin }))).toEqual([
      { id: "official", builtin: true },
      { id: "local", builtin: false },
    ]);
    await expect(
      service.addSource("demo", { id: "bad", kind: "custom", url: "ftp://x", format: "json" }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      service.addSource("demo", {
        id: "bad-format",
        kind: "custom",
        url: "https://x.test/index",
        format: "yaml" as never,
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      service.addSource("demo", {
        id: "bad id",
        kind: "custom",
        url: "https://x.test/index",
        format: "json",
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      service.addSource("demo", {
        id: "bad-priority",
        kind: "custom",
        url: "https://x.test/index",
        format: "json",
        priority: Number.NaN,
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    const signed = await service.addSource("demo", {
      id: "signed",
      kind: "custom",
      url: "https://x.test/index",
      format: "json",
      signature: {
        algorithm: "ed25519-sha256",
        publicKey,
        url: "{url}.sig",
      },
      indexSignature: {
        algorithm: "ed25519-sha256",
        publicKey,
        url: "{url}.idx.sig",
      },
    });
    expect(signed.signature?.algorithm).toBe("ed25519-sha256");
    expect(signed.indexSignature?.url).toBe("{url}.idx.sig");
    expect(signed.indexSignature?.format).toBe("raw");
    const manifest = await service.addSource("demo", {
      id: "manifest",
      kind: "custom",
      url: "https://x.test/manifest-index",
      format: "json",
      indexSignature: {
        algorithm: "ed25519-sha256",
        publicKey,
        url: "{url}.sig",
        format: "manifest",
      },
    });
    expect(manifest.indexSignature?.format).toBe("manifest");
    await expect(
      service.addSource("demo", {
        id: "manifest-archive",
        kind: "custom",
        url: "https://x.test/archive",
        format: "json",
        signature: {
          algorithm: "ed25519-sha256",
          publicKey,
          url: "{url}.sig",
          format: "manifest",
        },
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      service.addSource("demo", {
        id: "bad-format",
        kind: "custom",
        url: "https://x.test/index",
        format: "json",
        indexSignature: {
          algorithm: "ed25519-sha256",
          publicKey,
          url: "{url}.sig",
          format: "bundle" as never,
        },
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      service.addSource("demo", {
        id: "bad-algorithm",
        kind: "custom",
        url: "https://x.test/index",
        format: "json",
        signature: { algorithm: "rsa-sha256" as never, publicKey, url: "https://x.test/sig" },
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      service.addSource("demo", {
        id: "bad-key",
        kind: "custom",
        url: "https://x.test/index",
        format: "json",
        signature: {
          algorithm: "ed25519-sha256",
          publicKey: "not-a-key",
          url: "https://x.test/sig",
        },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });
    await expect(
      service.addSource("demo", {
        id: "bad-index-key",
        kind: "custom",
        url: "https://x.test/index",
        format: "json",
        indexSignature: {
          algorithm: "ed25519-sha256",
          publicKey: "not-a-key",
          url: "{url}.sig",
        },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });
    await expect(
      service.addSource("demo", {
        id: "bad-signature-url",
        kind: "custom",
        url: "https://x.test/index",
        format: "json",
        signature: {
          algorithm: "ed25519-sha256",
          publicKey,
          url: "file:///tmp/sig",
        },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });
    expect(await service.removeSource("demo", "local")).toEqual({
      runtimeId: "demo",
      sourceId: "local",
      removed: true,
    });
    await expect(service.removeSource("demo", "local")).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
  });

  it("validates GPG, threshold and revocation-list source policy and exposes metrics", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-policy-"));
    temporary.push(dataDir);
    const ctx = new Context();
    new EnvService(
      ctx,
      {
        storageBackend: "json",
        dataDir,
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const spec: RuntimeSpec = {
      id: "demo",
      displayName: "Demo",
      adapter: "native",
      envKey: "DSH_DEMO_HOME",
      root: join(dataDir, "rt"),
      binSubdir: "",
      exe: "demo",
      versionArgs: ["--version"],
      sources: [],
    };
    const service = new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [spec] }));
    const jwk = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" });
    if (!jwk.x) throw new Error("missing Ed25519 JWK x");
    const publicKey = Buffer.from(jwk.x, "base64url").toString("base64");
    const base = {
      id: "p",
      kind: "custom" as const,
      url: "https://x.test/index",
      format: "json" as const,
    };

    // GPG requires a keyring and is archive-only.
    await expect(
      service.addSource("demo", {
        ...base,
        id: "gpg-no-ring",
        signature: { algorithm: "gpg", url: "{url}.asc" },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });
    await expect(
      service.addSource("demo", {
        ...base,
        id: "gpg-index",
        indexSignature: { algorithm: "gpg", gpgKeyring: "/ring.gpg", url: "{url}.asc" } as never,
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    const gpg = await service.addSource("demo", {
      ...base,
      id: "gpg-ok",
      signature: { algorithm: "gpg", gpgKeyring: "/ring.gpg", url: "{url}.asc" },
    });
    expect(gpg.signature?.algorithm).toBe("gpg");
    await expect(
      service.addSource("demo", {
        ...base,
        id: "gpg-manifest",
        signature: {
          algorithm: "gpg",
          gpgKeyring: "/ring.gpg",
          url: "{url}.asc",
          format: "manifest",
        },
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      service.addSource("demo", {
        ...base,
        id: "gpg-threshold",
        signature: { algorithm: "gpg", gpgKeyring: "/ring.gpg", url: "{url}.asc", threshold: 2 },
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });

    // Threshold bounds and key-count / format constraints fail closed.
    for (const threshold of [0, 9, 1.5]) {
      await expect(
        service.addSource("demo", {
          ...base,
          id: `thr-${threshold}`,
          signature: { algorithm: "ed25519-sha256", publicKey, url: "{url}.sig", threshold },
        }),
      ).rejects.toThrow();
    }
    await expect(
      service.addSource("demo", {
        ...base,
        id: "thr-exceeds",
        signature: { algorithm: "ed25519-sha256", publicKey, url: "{url}.sig", threshold: 2 },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });
    await expect(
      service.addSource("demo", {
        ...base,
        id: "thr-manifest",
        indexSignature: {
          algorithm: "ed25519-sha256",
          publicKey,
          url: "{url}.sig",
          format: "manifest",
          threshold: 2,
        },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });

    // Revocation list ids are validated and persisted as trust policy.
    await expect(
      service.addSource("demo", {
        ...base,
        id: "crl-bad",
        signature: {
          algorithm: "ed25519-sha256",
          publicKey,
          url: "{url}.sig",
          revokedKeyIds: ["bad id!"],
        },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });
    const otherJwk = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" });
    if (!otherJwk.x) throw new Error("missing Ed25519 JWK x");
    const otherPublicKey = Buffer.from(otherJwk.x, "base64url").toString("base64");
    const crl = await service.addSource("demo", {
      ...base,
      id: "crl-ok",
      signature: {
        algorithm: "ed25519-sha256",
        publicKeys: [
          { id: "a", publicKey },
          { id: "b", publicKey: otherPublicKey },
        ],
        url: "{url}.sig",
        revokedKeyIds: ["a"],
      },
    });
    expect(crl.signature?.revokedKeyIds).toContain("a");

    // Observability surface: counters and canonical audit export.
    resetMetrics();
    const metrics = service.metrics();
    expect(metrics.signatureAttempts).toBe(0);
    const audit = service.metricsAudit();
    expect(audit.rows.length).toBeGreaterThan(0);
    expect(audit.generatedAt).toBeTruthy();
    expect(audit.rows[0]).toHaveProperty("metric");
    expect(audit.rows[0]).toHaveProperty("value");
    expect(metricsSnapshot().signatureAttempts).toBe(0);
  });

  it("deduplicates concurrent cache-miss index requests", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-inflight-"));
    temporary.push(dataDir);
    let requests = 0;
    const server = createServer(async (request, response) => {
      if (request.url !== "/index.json") {
        response.statusCode = 404;
        response.end("missing");
        return;
      }
      requests += 1;
      await new Promise((done) => setTimeout(done, 60));
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify([{ version: "1.0.0", url: "https://example.test/demo.tgz" }]));
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind");
    const base = `http://127.0.0.1:${address.port}`;
    const ctx = new Context();
    new EnvService(
      ctx,
      {
        storageBackend: "json",
        dataDir,
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const spec: RuntimeSpec = {
      id: "demo",
      displayName: "Demo",
      adapter: "native",
      envKey: "DSH_DEMO_HOME",
      root: join(dataDir, "rt"),
      binSubdir: "",
      exe: "demo",
      versionArgs: ["--version"],
      sources: [{ id: "official", kind: "official", url: `${base}/index.json`, format: "json" }],
    };
    const service = new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [spec] }));

    const [left, right] = await Promise.all([service.versions("demo"), service.versions("demo")]);
    expect(requests).toBe(1);
    expect(left.versions.map((row) => row.version)).toContain("1.0.0");
    expect(right.versions.map((row) => row.version)).toContain("1.0.0");
  });

  it("revalidates indexes with ETag and falls back to cached rows offline", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-etag-"));
    temporary.push(dataDir);
    const base = await serve(
      JSON.stringify([
        { version: "1.0.0", url: "/x.tgz" },
        { version: "1.2.0", url: "/y.tgz" },
      ]),
    );
    const ctx = new Context();
    new EnvService(
      ctx,
      {
        storageBackend: "json",
        dataDir,
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const spec: RuntimeSpec = {
      id: "demo",
      displayName: "Demo",
      adapter: "native",
      envKey: "DSH_DEMO_HOME",
      root: join(dataDir, "rt"),
      binSubdir: "",
      exe: "demo",
      versionArgs: ["--version"],
      sources: [{ id: "official", kind: "official", url: `${base}/index.json`, format: "json" }],
    };
    const service = new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [spec] }));

    const first = await service.versions("demo", { force: true });
    expect(first.versions.map((row) => row.version)).toEqual(
      expect.arrayContaining(["1.0.0", "1.2.0"]),
    );
    const firstHealth = (await service.sources("demo"))[0];
    expect(firstHealth?.health?.etag).toBeTruthy();
    expect(firstHealth?.health?.confidence).toBe(0.65);
    expect(firstHealth?.score).toBe(82);

    const second = await service.versions("demo", { force: true });
    expect(second.versions.map((row) => row.version)).toEqual(
      expect.arrayContaining(["1.0.0", "1.2.0"]),
    );
    const secondHealth = (await service.sources("demo"))[0];
    expect(secondHealth?.health?.ok).toBe(true);
    expect(secondHealth?.health?.confidence).toBe(0.755);

    const server = servers.at(-1)!;
    await new Promise<void>((done) => server.close(() => done()));
    const offline = await service.versions("demo", { force: true });
    expect(offline.versions.map((row) => row.version)).toEqual(
      expect.arrayContaining(["1.0.0", "1.2.0"]),
    );
    expect(offline.warning).toContain("离线");
    const offlineHealth = (await service.sources("demo"))[0];
    expect(offlineHealth?.health).toMatchObject({
      ok: false,
      stale: true,
      confidence: 0.529,
    });
    expect(offlineHealth?.score).toBe(65);
  });

  it("checks several runtimes in one batch and isolates failures", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-update-"));
    temporary.push(dataDir);
    const base = await serve(JSON.stringify([{ version: "1.2.5", url: "/x.tgz" }]));
    const ctx = new Context();
    ctx.provide("envCore", {
      ledger: async () => ({ managed: {} }),
      resolve: async () => ({ values: {} }),
    } as never);
    const demoRoot = join(dataDir, "runtimes", "demo");
    await mkdir(join(demoRoot, "1.2.3", "bin"), { recursive: true });
    await writeFile(join(demoRoot, "1.2.3", "bin", "demo"), "");
    const config = Config({
      dataDir,
      runtimes: [
        {
          id: "demo",
          displayName: "Demo",
          adapter: "native",
          envKey: "DSH_DEMO_HOME",
          root: demoRoot,
          binSubdir: "bin",
          exe: "demo",
          versionArgs: ["--version"],
          sources: [{ id: "local", kind: "custom", url: `${base}/index.json`, format: "json" }],
        },
        {
          id: "bare",
          displayName: "Bare",
          adapter: "native",
          envKey: "DSH_BARE_HOME",
          root: join(dataDir, "runtimes", "bare"),
          binSubdir: "bin",
          exe: "bare",
          versionArgs: ["--version"],
          sources: [],
        },
      ],
    });
    const service = new EnvRuntimeService(ctx, config);

    const report = await service.checkUpdates({ runtimeIds: ["demo", "bare"], concurrency: 2 });
    expect(Date.parse(report.checkedAt)).toBeGreaterThan(0);
    expect(report.runtimes.map((row) => [row.runtimeId, row.status, row.latest])).toEqual([
      ["demo", "update", "1.2.5"],
      ["bare", "unavailable", undefined],
    ]);
    expect(report.runtimes[0]).toMatchObject({
      current: "1.2.3",
      currentSource: "installed",
      latestInstalled: false,
      latestSameMajor: "1.2.5",
    });
    expect(report.runtimes[1]?.warning).toContain("no source configured");

    const unknown = await service.checkUpdates({ runtimeIds: ["missing"] });
    expect(unknown.runtimes[0]).toMatchObject({ runtimeId: "missing", status: "unavailable" });
    expect(unknown.warnings[0]).toContain("unknown runtime");
  });

  it("previews and applies same-major updates without removing the current version", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-upgrade-"));
    temporary.push(dataDir);
    const spec: RuntimeSpec = {
      id: "node",
      displayName: "Node",
      adapter: "native",
      envKey: "DSH_NODE_HOME",
      root: join(dataDir, "node"),
      binSubdir: "",
      exe: "node",
      versionArgs: ["--version"],
      sources: [],
    };
    const service = new EnvRuntimeService(new Context(), Config({ dataDir, runtimes: [spec] }));
    vi.spyOn(service, "current").mockResolvedValue("22.1.0");
    vi.spyOn(service, "versions").mockResolvedValue({
      versions: [
        { version: "24.1.0", display: "v24.1.0", installed: false, active: false },
        { version: "22.3.0", display: "v22.3.0", installed: false, active: false },
        { version: "22.2.0", display: "v22.2.0", installed: true, active: false },
        { version: "22.1.0", display: "v22.1.0", installed: true, active: true },
      ],
    });
    const install = vi.spyOn(service, "install").mockResolvedValue({
      runtimeId: "node",
      version: "22.2.0",
      installed: true,
    } as never);
    const activation = {
      scope: "project",
      revision: 2,
      applied: 1,
      skipped: 0,
      diff: [],
      verified: true,
      warnings: [],
    };
    const use = vi.spyOn(service, "use").mockResolvedValue(activation as never);

    const preview = await service.update("node", { scope: "project" });
    expect(preview).toMatchObject({
      status: "preview",
      current: "22.1.0",
      target: "22.3.0",
      latest: "22.3.0",
      nextMajor: "24.1.0",
      installed: false,
    });
    expect(install).not.toHaveBeenCalled();
    expect(use).not.toHaveBeenCalled();

    const applied = await service.update("node", {
      scope: "project",
      apply: true,
      sourceId: "mirror",
    });
    expect(applied).toMatchObject({
      status: "updated",
      current: "22.1.0",
      target: "22.3.0",
      installed: true,
      activation,
    });
    expect(install).toHaveBeenCalledWith("node", "22.3.0", "mirror", undefined, undefined);
    expect(use).toHaveBeenCalledWith("node", "22.3.0", "project", {
      force: undefined,
      actor: "tool:runtime_update",
    });
  });

  it("keeps newer majors explicit and reports current or unavailable states", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-upgrade-state-"));
    temporary.push(dataDir);
    const spec: RuntimeSpec = {
      id: "node",
      displayName: "Node",
      adapter: "native",
      envKey: "DSH_NODE_HOME",
      root: join(dataDir, "node"),
      binSubdir: "",
      exe: "node",
      versionArgs: ["--version"],
      sources: [],
    };
    const service = new EnvRuntimeService(new Context(), Config({ dataDir, runtimes: [spec] }));
    vi.spyOn(service, "current").mockResolvedValue("22.1.0");
    const versions = vi.spyOn(service, "versions");

    versions.mockResolvedValue({
      versions: [
        { version: "24.1.0", display: "v24.1.0", installed: false, active: false },
        { version: "22.1.0", display: "v22.1.0", installed: true, active: true },
      ],
    });
    await expect(service.update("node", { scope: "user" })).resolves.toMatchObject({
      status: "major-available",
      current: "22.1.0",
      latest: "22.1.0",
      nextMajor: "24.1.0",
    });
    await expect(
      service.update("node", { scope: "user", allowMajor: true }),
    ).resolves.toMatchObject({ status: "preview", target: "24.1.0" });

    versions.mockResolvedValue({
      versions: [{ version: "22.1.0", display: "v22.1.0", installed: true, active: true }],
    });
    await expect(service.update("node", { scope: "user" })).resolves.toMatchObject({
      status: "current",
      current: "22.1.0",
      latest: "22.1.0",
    });

    versions.mockResolvedValue({
      versions: [{ version: "22.1.0", display: "v22.1.0", installed: true, active: true }],
      warning: "no source configured",
    });
    await expect(service.update("node", { scope: "user" })).resolves.toMatchObject({
      status: "unavailable",
      warning: "no source configured",
    });

    versions.mockResolvedValue({
      versions: [
        { version: "24.1.0", display: "v24.1.0", installed: false, active: false },
        { version: "22.5.0", display: "v22.5.0", installed: false, active: false },
      ],
    });
    vi.spyOn(service, "current").mockResolvedValue("22.9.0");
    await expect(service.update("node", { scope: "user" })).resolves.toMatchObject({
      status: "major-available",
      current: "22.9.0",
      latest: "22.9.0",
      nextMajor: "24.1.0",
    });

    vi.spyOn(service, "current").mockResolvedValue(undefined);
    versions.mockResolvedValue({ versions: [] });
    await expect(service.update("node", { scope: "user" })).rejects.toMatchObject({
      code: "E_VERSION_NOT_FOUND",
    });
  });

  it("refuses an update that would bypass a version lock unless forced", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-upgrade-lock-"));
    temporary.push(dataDir);
    const spec: RuntimeSpec = {
      id: "node",
      displayName: "Node",
      adapter: "native",
      envKey: "DSH_NODE_HOME",
      root: join(dataDir, "node"),
      binSubdir: "",
      exe: "node",
      versionArgs: ["--version"],
      sources: [],
    };
    const service = new EnvRuntimeService(new Context(), Config({ dataDir, runtimes: [spec] }));
    vi.spyOn(service, "current").mockResolvedValue("22.1.0");
    vi.spyOn(service, "versions").mockResolvedValue({
      versions: [
        { version: "22.2.0", display: "v22.2.0", installed: false, active: false },
        { version: "22.1.0", display: "v22.1.0", installed: true, active: true },
      ],
    });
    const install = vi.spyOn(service, "install").mockResolvedValue({
      runtimeId: "node",
      version: "22.2.0",
      installed: true,
    } as never);
    const use = vi.spyOn(service, "use").mockResolvedValue({} as never);
    (service as unknown as { doc: { locks: Record<string, string> } }).doc.locks = {
      node: "22.1.0",
    };

    await expect(service.update("node", { scope: "project", apply: true })).rejects.toMatchObject({
      code: "E_VERSION_LOCKED",
    });
    expect(install).not.toHaveBeenCalled();

    await expect(
      service.update("node", { scope: "project", apply: true, force: true }),
    ).resolves.toMatchObject({ status: "updated", target: "22.2.0" });
    expect(use).toHaveBeenCalledWith("node", "22.2.0", "project", {
      force: true,
      actor: "tool:runtime_update",
    });
  });
});
