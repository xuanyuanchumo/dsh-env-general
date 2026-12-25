import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { Config, EnvRuntimeService } from "../src/index.js";
import type { RuntimeSpec, SourceSpec } from "../src/types.js";

const temporary: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

async function dataDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

function runtime(overrides: Partial<RuntimeSpec> = {}): RuntimeSpec {
  return {
    id: "go",
    displayName: "Go",
    adapter: "native",
    envKey: "DSH_GO_HOME",
    root: "",
    binSubdir: "bin",
    exe: "go",
    versionArgs: ["version"],
    sources: [],
    ...overrides,
  } as RuntimeSpec;
}

function serviceWith(dir: string, runtimes: RuntimeSpec[], options: Partial<Config> = {}) {
  const ctx = new Context();
  ctx.provide("envCore", {
    ledger: async () => ({ managed: {} }),
    resolve: async () => ({ values: {} }),
  } as never);
  return new EnvRuntimeService(ctx, Config({ dataDir: dir, offline: true, runtimes, ...options }));
}

describe("current values, locks and update reports", () => {
  it("reads the env value and rejects invalid or missing locks", async () => {
    const dir = await dataDir("dsh-env-current-");
    const root = join(dir, "go");
    await mkdir(join(root, "1.2.3", "bin"), { recursive: true });
    await writeFile(join(root, "1.2.3", "bin", "go"), "");
    const values: Record<string, { value: string }> = {};
    const ctx = new Context();
    ctx.provide("envCore", {
      ledger: async () => ({ managed: {} }),
      resolve: async () => ({ values }),
    } as never);
    const service = new EnvRuntimeService(
      ctx,
      Config({ dataDir: dir, offline: true, runtimes: [runtime({ root })] }),
    );

    values["DSH_GO_HOME"] = { value: "C:\\tools\\go\\1.2.3" };
    await expect(service.current("go", "project")).resolves.toBe("1.2.3");
    values["DSH_GO_HOME"] = { value: "custom-go" };
    await expect(service.current("go", "project")).resolves.toBe("custom-go");
    delete values["DSH_GO_HOME"];
    await expect(service.current("go", "project")).resolves.toBeUndefined();

    await expect(service.lockVersion("go", "../evil")).rejects.toMatchObject({
      code: "E_VERSION_NOT_FOUND",
    });
    await expect(service.lockVersion("go", "9.9.9")).rejects.toMatchObject({
      code: "E_VERSION_NOT_FOUND",
    });
    await expect(service.lockVersion("go", null)).resolves.toEqual({ runtimeId: "go" });
  });

  it("reports empty, available and up-to-date update checks", async () => {
    const dir = await dataDir("dsh-env-check-");
    const spec = runtime({
      id: "node",
      displayName: "Node",
      root: join(dir, "node"),
      sources: [{ id: "s", kind: "custom", url: "https://index.test", format: "json" }],
    });
    const service = serviceWith(dir, [spec], { offline: false });
    const internals = service as unknown as {
      sourceIndex: {
        indexFor(runtimeId: string, source: SourceSpec): Promise<Array<Record<string, unknown>>>;
      };
    };
    const index = vi.spyOn(internals.sourceIndex, "indexFor");

    index.mockResolvedValueOnce([]);
    const empty = await service.checkUpdates({ runtimeIds: ["node"] });
    expect(empty.runtimes[0]).toMatchObject({
      status: "unavailable",
      warning: "no version rows",
    });

    index.mockResolvedValueOnce([{ version: "1.0.0", url: "https://x" }]);
    const available = await service.checkUpdates();
    expect(available.runtimes[0]).toMatchObject({ status: "available", latest: "1.0.0" });

    await mkdir(join(dir, "node", "2.0.0", "bin"), { recursive: true });
    await writeFile(join(dir, "node", "2.0.0", "bin", "go"), "");
    (internals as unknown as { invalidateRuntime(id: string): void }).invalidateRuntime("node");
    index.mockResolvedValueOnce([{ version: "1.0.0", url: "https://x" }]);
    const current = await service.checkUpdates({ runtimeIds: ["node"] });
    expect(current.runtimes[0]).toMatchObject({ status: "current", current: "2.0.0" });
  });

  it("handles no-row and already-current major updates", async () => {
    const dir = await dataDir("dsh-env-update-more-");
    const spec = runtime({ id: "node", displayName: "Node", root: join(dir, "node") });
    const service = serviceWith(dir, [spec], { offline: false });
    const current = vi.spyOn(service, "current").mockResolvedValue("22.1.0");
    vi.spyOn(service, "versions").mockResolvedValue({ versions: [] });
    await expect(service.update("node", { scope: "project" })).resolves.toMatchObject({
      status: "unavailable",
      warning: "no version rows",
    });

    current.mockResolvedValue("22.1.0");
    vi.spyOn(service, "versions").mockResolvedValue({
      versions: [{ version: "22.1.0", display: "v22.1.0", installed: true, active: true }],
    });
    await expect(
      service.update("node", { scope: "project", allowMajor: true }),
    ).resolves.toMatchObject({ status: "current", current: "22.1.0" });
  });
});

describe("adapter-backed versions and update edges", () => {
  it("merges manager output and reports a remote failure as a warning", async () => {
    const dir = await dataDir("dsh-env-adapter-versions-");
    const spec = runtime({
      id: "node",
      displayName: "Node",
      root: join(dir, "node"),
      envKey: "DSH_NODE_HOME",
      exe: "node",
      adapter: "fnm",
    });
    const service = serviceWith(dir, [spec], { offline: false });
    const internals = service as unknown as {
      runCommand: (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
    };
    const run = vi.spyOn(internals, "runCommand").mockImplementation(async (_command, args) => {
      if (args[0] === "list") return { stdout: "* 1.2.3", stderr: "" };
      if (args[0] === "list-remote") return { stdout: "v1.2.4\nv1.2.3", stderr: "" };
      throw new Error(`unexpected ${args.join(" ")}`);
    });
    const merged = await service.versions("node");
    expect(merged.versions.map((row) => [row.version, row.installed])).toEqual([
      ["1.2.4", false],
      ["1.2.3", true],
    ]);

    run.mockImplementation(async (_command, args) => {
      if (args[0] === "list") return { stdout: "1.2.3", stderr: "" };
      throw new Error("remote down");
    });
    const warned = await service.versions("node");
    expect(warned.warning).toContain("remote down");
  });

  it("reports offline, unparseable and already-installed update paths", async () => {
    const dir = await dataDir("dsh-env-update-edges-");
    const spec = runtime({ id: "node", displayName: "Node", root: join(dir, "node") });
    const offline = serviceWith(dir, [spec], { offline: true });
    vi.spyOn(offline, "current").mockResolvedValue("22.1.0");
    vi.spyOn(offline, "versions").mockResolvedValue({
      versions: [{ version: "22.1.0", display: "v22.1.0", installed: true, active: true }],
    });
    await expect(offline.update("node", { scope: "project" })).resolves.toMatchObject({
      status: "unavailable",
      warning: expect.stringContaining("offline"),
    });

    const service = serviceWith(dir, [spec], { offline: false });
    vi.spyOn(service, "current").mockResolvedValue("nightly");
    vi.spyOn(service, "versions").mockResolvedValue({
      versions: [
        { version: "24.1.0", display: "v24.1.0", installed: false, active: false },
        { version: "nightly", display: "nightly", installed: true, active: true },
      ],
    });
    await expect(service.update("node", { scope: "project" })).resolves.toMatchObject({
      status: "unavailable",
      warning: expect.stringContaining("cannot parse"),
    });

    vi.spyOn(service, "current").mockResolvedValue("22.1.0");
    vi.spyOn(service, "versions").mockResolvedValue({
      versions: [
        { version: "22.2.0", display: "v22.2.0", installed: true, active: false },
        { version: "22.1.0", display: "v22.1.0", installed: true, active: true },
      ],
    });
    const install = vi.spyOn(service, "install");
    const use = vi.spyOn(service, "use").mockResolvedValue({} as never);
    await expect(service.update("node", { scope: "project", apply: true })).resolves.toMatchObject({
      status: "updated",
      target: "22.2.0",
      installed: true,
    });
    expect(install).not.toHaveBeenCalled();
    expect(use).toHaveBeenCalled();
  });
});
