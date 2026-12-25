import { createServer } from "node:http";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "dsh-env-core";
import { Config, EnvRuntimeService, type RuntimeSpec } from "../src/index.js";
import { cleanupFlows, serve, servers, temporary } from "./flows-support.js";

afterEach(cleanupFlows);
describe("runtime service native lifecycle", () => {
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
