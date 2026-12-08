import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "dsh-env-core";
import {
  Config,
  EnvRuntimeService,
  download,
  extractArchive,
  type RuntimeSpec,
} from "../src/index.js";

const execFileAsync = promisify(execFile);
const temporary: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))),
  );
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  delete process.env.DSH_DEMO_HOME;
});

async function serve(payload: string | (() => string), archive?: string) {
  const text = () => (typeof payload === "function" ? payload() : payload);
  const server = createServer(async (request, response) => {
    if (request.url === "/index.json") {
      response.setHeader("content-type", "application/json");
      response.end(text());
      return;
    }
    if (request.url === "/demo.tgz" && archive) {
      response.setHeader("content-type", "application/gzip");
      response.end(await readFile(archive));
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
    await expect(service.install("demo", "9.9.9")).rejects.toMatchObject({
      code: "E_VERSION_NOT_FOUND",
    });

    const rows = await service.list();
    expect(rows[0]?.installed).toEqual(["1.2.4", "1.2.3"]);
    expect(rows[0]?.selected).toBe(true);
    expect(rows[0]?.active).toBeUndefined();

    const versions = await service.versions("demo");
    expect(versions.versions.map((row) => [row.version, row.installed])).toEqual(
      expect.arrayContaining([
        ["1.2.3", true],
        ["1.2.4", true],
      ]),
    );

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

  it("adds sources, probes them and rejects duplicates or unsafe URLs", async () => {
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
      sources: [],
    };
    const service = new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [spec] }));

    const added = await service.addSource("demo", {
      id: "local",
      kind: "custom",
      url: `${base}/index.json`,
      format: "json",
    });
    expect(added.id).toBe("local");
    expect(await service.testSources("demo", "local")).toEqual([
      { id: "local", ok: true, count: 1 },
    ]);
    await expect(
      service.addSource("demo", { id: "local", kind: "custom", url: "https://x", format: "json" }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      service.addSource("demo", { id: "bad", kind: "custom", url: "ftp://x", format: "json" }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
  });
});
