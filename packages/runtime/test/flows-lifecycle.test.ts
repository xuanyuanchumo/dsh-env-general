import { createHash, generateKeyPairSync, sign } from "node:crypto";

import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "dsh-env-core";
import { Config, EnvRuntimeService, partialPath, type RuntimeSpec } from "../src/index.js";
import { buildArchive, cleanupFlows, serve, temporary } from "./flows-support.js";

afterEach(cleanupFlows);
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
});
