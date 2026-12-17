import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore, keyId } from "dsh-env-core";
import { Config, EnvRuntimeService, type RuntimeSpec } from "../src/index.js";

const WINDOWS = process.platform === "win32";
const SEP = WINDOWS ? ";" : ":";
const temporary: string[] = [];
const originalPath = process.env.PATH;

afterEach(async () => {
  process.env.PATH = originalPath;
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

async function temp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

function spec(
  id: string,
  exe: string,
  root: string,
  overrides: Partial<RuntimeSpec> = {},
): RuntimeSpec {
  return {
    id,
    displayName: id,
    adapter: "native",
    envKey: `DSH_${id.toUpperCase()}_HOME`,
    root,
    binSubdir: "",
    exe,
    versionArgs: ["--version"],
    sources: [],
    ...overrides,
  };
}

async function fakeBinary(dir: string, name: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), WINDOWS ? "@echo off\n" : "#!/bin/sh\n");
}

const nodeName = WINDOWS ? "node.exe" : "node";

describe("manual PATH selection", () => {
  it("persists scopes and manual roots, and validates input", async () => {
    const dataDir = await temp("dsh-env-pathcfg-");
    const root = join(dataDir, "node");
    const ctx = new Context();
    ctx.provide("envCore", { resolve: async () => ({ values: {} }) } as never);
    const service = new EnvRuntimeService(
      ctx,
      Config({ dataDir, runtimes: [spec("node", nodeName, root)] }),
    );

    expect(await service.pathSettings()).toEqual({
      sources: ["process", "user"],
      roots: [],
      verify: true,
    });

    const manual = join(dataDir, "extra");
    await mkdir(manual, { recursive: true });
    const saved = await service.setPathSettings({ sources: ["process", "sys"], addRoot: manual });
    expect(saved.sources).toEqual(["process", "sys"]);
    expect(saved.roots).toEqual([manual]);

    await expect(service.setPathSettings({ sources: ["session"] })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(
      service.setPathSettings({ addRoot: join(dataDir, "missing") }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });

    expect((await service.setPathSettings({ removeRoot: manual })).roots).toEqual([]);
    const stored = await service.pathSettings();
    expect(stored.sources).toEqual(["process", "sys"]);
  });

  it("reads user and sys PATH from envSystem and expands placeholders", async () => {
    const base = await temp("dsh-env-scopes-");
    const userBin = join(base, "user", "v24.11.0");
    const sysBin = join(base, "sys");
    await fakeBinary(userBin, nodeName);
    await fakeBinary(sysBin, nodeName);
    const ctx = new Context();
    ctx.provide("envCore", {
      resolve: async () => ({ values: {} }),
      ledger: async () => ({ managed: {} }),
    } as never);
    const placeholder = WINDOWS
      ? "%DSH_TEST_ROOT%\\user\\v24.11.0"
      : "$DSH_TEST_ROOT/user/v24.11.0";
    const pathKey = WINDOWS ? "Path" : "PATH";
    ctx.provide("envSystem", {
      read: async (scope: "user" | "sys") =>
        scope === "user"
          ? { [pathKey]: `${placeholder}${SEP}${join(base, "gone")}`, DSH_TEST_ROOT: base }
          : { PATH: sysBin },
    } as never);

    const service = new EnvRuntimeService(
      ctx,
      Config({ dataDir: base, runtimes: [spec("node", nodeName, join(base, "root"))] }),
    );
    const probe = await service.pathProbe({ sources: ["user", "sys"], verify: false });

    expect(probe.sources.map((row) => [row.source, row.available])).toEqual([
      ["user", true],
      ["sys", true],
    ]);
    expect(probe.segments[0]).toMatchObject({ source: "user", dir: userBin, exists: true });
    expect(probe.segments[1]).toMatchObject({ source: "user", exists: false });
    expect(probe.segments[2]).toMatchObject({ source: "sys", dir: sysBin, exists: true });
    expect(probe.segments[0]?.hits[0]).toMatchObject({
      runtimeId: "node",
      version: "24.11.0",
      shadowed: false,
    });
    expect(probe.segments[2]?.hits[0]).toMatchObject({ shadowed: true });
    expect(probe.conflicts[0]).toMatchObject({ runtimeId: "node", segments: [0, 2] });
  });
});

describe("version recognition across roots, manual roots and PATH", () => {
  it("merges every origin and marks the PATH winner", async () => {
    const base = await temp("dsh-env-scan-");
    const root = join(base, "runtimes", "node");
    for (const version of ["1.0.0", "2.0.0"]) {
      await fakeBinary(join(root, version), nodeName);
    }
    const manual = join(base, "manual");
    await fakeBinary(join(manual, "v3.0.0"), nodeName);
    const external = join(base, "external", "v4.0.0");
    await fakeBinary(external, nodeName);
    process.env.PATH = `${external}${SEP}${join(base, "usr", "bin")}`;

    const ctx = new Context();
    ctx.provide("envCore", {
      resolve: async () => ({ values: {} }),
      ledger: async () => ({ managed: {} }),
    } as never);
    const service = new EnvRuntimeService(
      ctx,
      Config({ dataDir: base, runtimes: [spec("node", nodeName, root)] }),
    );
    await service.setPathSettings({ sources: ["process"], addRoot: manual });

    const scan = await service.scanVersions("node", { verify: false });
    expect(scan.root).toBe(root);
    expect(scan.activePath).toBe(external);
    expect(scan.activeVersion).toBe("4.0.0");
    expect(scan.rows.map((row) => [row.version, row.origins.join(","), row.active])).toEqual([
      ["4.0.0", "path", true],
      ["3.0.0", "manual", false],
      ["2.0.0", "root", false],
      ["1.0.0", "root", false],
    ]);
    expect(scan.rows.find((row) => row.origins.includes("path"))?.pathIndex).toBe(0);
    expect(scan.warnings.some((line) => line.includes("不存在"))).toBe(true);
  });

  it("lists a manual directory that is itself an install", async () => {
    const base = await temp("dsh-env-manual-row-");
    const manual = join(base, "tools", "v6.0.0");
    await fakeBinary(manual, nodeName);
    process.env.PATH = "";
    const ctx = new Context();
    ctx.provide("envCore", {
      resolve: async () => ({ values: {} }),
      ledger: async () => ({ managed: {} }),
    } as never);
    const service = new EnvRuntimeService(
      ctx,
      Config({ dataDir: base, runtimes: [spec("node", nodeName, join(base, "root"))] }),
    );
    await service.setPathSettings({ sources: ["process"], addRoot: manual });

    const scan = await service.scanVersions("node", { verify: false });
    expect(scan.rows.map((row) => [row.version, row.origins.join(","), row.active])).toEqual([
      ["6.0.0", "manual", false],
    ]);
  });

  it("resolves the directory that currently wins on PATH", async () => {
    const base = await temp("dsh-env-resolve-");
    const external = join(base, "v5.0.0");
    await fakeBinary(external, nodeName);
    process.env.PATH = external;
    const ctx = new Context();
    ctx.provide("envCore", {
      resolve: async () => ({ values: {} }),
      ledger: async () => ({ managed: {} }),
    } as never);
    const service = new EnvRuntimeService(
      ctx,
      Config({ dataDir: base, runtimes: [spec("node", nodeName, join(base, "root"))] }),
    );

    const resolution = await service.resolveOnPath("node", { verify: false });
    expect(resolution).toMatchObject({
      dir: external,
      exePath: join(external, nodeName),
      version: "5.0.0",
      verified: false,
      source: "path",
      segmentIndex: 0,
    });
  });
});

describe("switching an external directory", () => {
  it("adopts a directory found on PATH as the managed segment", async () => {
    const dataDir = await temp("dsh-env-usepath-");
    const external = join(dataDir, "external", "v4.0.0");
    await fakeBinary(external, nodeName);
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
    const service = new EnvRuntimeService(
      ctx,
      Config({ dataDir, runtimes: [spec("node", nodeName, join(dataDir, "runtimes", "node"))] }),
    );

    const preview = await service.usePath("node", external, "project", {
      verify: false,
      dryRun: true,
    });
    expect(preview.dryRun).toBe(true);
    expect(preview.planId).toBeTruthy();
    expect(await ctx.envCore.rawEntries("project")).toEqual({});
    expect(await service.current("node", "project")).toBeUndefined();

    const result = await service.usePath("node", external, "project", { verify: false });
    expect(result.verified).toBe(false);
    expect(result.warnings).toEqual([]);
    const view = await ctx.envCore.resolve("project");
    const head = view.values[keyId("PATH")]?.value?.split(SEP)[0] ?? "";
    expect(head).toBe(WINDOWS ? "%DSH_NODE_HOME%" : "$DSH_NODE_HOME");
    const resolvedFirst = head.replace(
      WINDOWS ? "%DSH_NODE_HOME%" : "$DSH_NODE_HOME",
      view.values[keyId("DSH_NODE_HOME")]?.value ?? "",
    );
    expect(resolvedFirst).toBe(external);
    expect(view.values[keyId("DSH_NODE_HOME")]?.value).toBe(external);
    expect(await service.current("node", "project")).toBe("4.0.0");
    expect((await ctx.envCore.ledger("project")).managed.node).toBe(external);

    await expect(
      service.usePath("node", join(dataDir, "missing"), "project"),
    ).rejects.toMatchObject({
      code: "E_VERSION_NOT_FOUND",
    });
  });

  it("rolls back when the OS write fails", async () => {
    const dataDir = await temp("dsh-env-syncfail-");
    const chosen = join(dataDir, "chosen", "v4.0.0");
    await fakeBinary(chosen, nodeName);

    const snaps = ["snap-0"];
    const rolled: string[] = [];
    let revision = 0;
    const ctx = new Context();
    ctx.provide("envCore", {
      resolve: async () => ({ values: {} }),
      ledger: async () => ({ managed: {} }),
      planBatch: async () => ({ id: "plan-sync" }),
      apply: async () => {
        revision += 1;
        snaps.unshift(`snap-${revision}`);
        return { scope: "user", revision, applied: 1, skipped: 0, diff: [] };
      },
      snapshots: async () => snaps.map((ref) => ({ ref })),
      rollback: async (ref: string) => {
        rolled.push(ref);
        return { scope: "user", revision, applied: 1, skipped: 0, diff: [] };
      },
      rawEntries: async () => ({
        [keyId("PATH")]: { key: "PATH", value: chosen },
        [keyId("DSH_NODE_HOME")]: { key: "DSH_NODE_HOME", value: chosen },
      }),
    } as never);
    ctx.provide("envSystem", {
      capabilities: () => ({ writes: ["user"] }),
      read: async () => ({}),
      write: async () => {
        throw new Error("registry denied");
      },
    } as never);
    const service = new EnvRuntimeService(
      ctx,
      Config({ dataDir, runtimes: [spec("node", nodeName, join(dataDir, "runtimes", "node"))] }),
    );

    await expect(service.usePath("node", chosen, "user", { verify: false })).rejects.toThrow(
      /registry denied/,
    );
    // The profile half must not survive when the OS half is unwritten.
    expect(rolled).toEqual(["snap-1"]);
  });

  it("warns instead of claiming an OS write that the provider refused", async () => {
    const dataDir = await temp("dsh-env-osskip-");
    const chosen = join(dataDir, "chosen", "v4.0.0");
    await fakeBinary(chosen, nodeName);
    const ctx = new Context();
    ctx.provide("envCore", {
      resolve: async () => ({ values: {} }),
      ledger: async () => ({ managed: {} }),
      planBatch: async () => ({ id: "plan-skip" }),
      apply: async () => ({ scope: "user", revision: 1, applied: 1, skipped: 0, diff: [] }),
      rawEntries: async () => ({ [keyId("PATH")]: { key: "PATH", value: chosen } }),
    } as never);
    ctx.provide("envSystem", {
      capabilities: () => ({ writes: [] }),
      read: async () => ({}),
      write: async () => undefined,
    } as never);
    const service = new EnvRuntimeService(
      ctx,
      Config({ dataDir, runtimes: [spec("node", nodeName, join(dataDir, "runtimes", "node"))] }),
    );

    const result = await service.usePath("node", chosen, "user", { verify: false });
    expect(result.warnings.some((line) => line.includes("系统环境未写入"))).toBe(true);
  });

  it("keeps one variable reference instead of the absolute directory across switches", async () => {
    const dataDir = await temp("dsh-env-refswitch-");
    const first = join(dataDir, "first", "v4.0.0");
    const second = join(dataDir, "second", "v5.0.0");
    await fakeBinary(first, nodeName);
    await fakeBinary(second, nodeName);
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
    const service = new EnvRuntimeService(
      ctx,
      Config({ dataDir, runtimes: [spec("node", nodeName, join(dataDir, "runtimes", "node"))] }),
    );

    await service.usePath("node", first, "project", { verify: false });
    await service.usePath("node", second, "project", { verify: false });

    const view = await ctx.envCore.resolve("project");
    const segments = (view.values[keyId("PATH")]?.value ?? "").split(SEP);
    const ref = WINDOWS ? "%DSH_NODE_HOME%" : "$DSH_NODE_HOME";
    expect(segments.filter((row) => row.includes("DSH_NODE_HOME"))).toHaveLength(1);
    expect(segments[0]).toBe(ref);
    expect(segments.some((row) => row.includes(dataDir))).toBe(false);
    expect(view.values[keyId("DSH_NODE_HOME")]?.value).toBe(second);
  });

  it("falls back to the literal directory when the template points elsewhere", async () => {
    const dataDir = await temp("dsh-env-template-");
    const external = join(dataDir, "external", "v4.0.0");
    await fakeBinary(external, nodeName);
    let captured: Record<string, string> | undefined;
    const ctx = new Context();
    ctx.provide("envCore", {
      resolve: async () => ({ values: {} }),
      ledger: async () => ({ managed: {} }),
      planBatch: async (_scope: string, values: Record<string, string>) => {
        captured = values;
        return { id: "plan-template" };
      },
      apply: async () => ({ scope: "project", revision: 1, applied: 1, skipped: 0, diff: [] }),
    } as never);
    const service = new EnvRuntimeService(
      ctx,
      Config({
        dataDir,
        runtimes: [
          spec("node", nodeName, join(dataDir, "runtimes", "node"), {
            pathTemplate: WINDOWS ? "{env}\\elsewhere" : "{env}/elsewhere",
          }),
        ],
      }),
    );

    const result = await service.usePath("node", external, "project", { verify: false });
    expect(captured?.PATH?.split(SEP)[0]).toBe(external);
    expect(result.warnings.some((line) => line.includes("模板"))).toBe(true);
  });

  it("prepends every configured segment and skips missing secondary directories", async () => {
    const dataDir = await temp("dsh-env-segments-");
    const external = join(dataDir, "external", "v4.0.0");
    await fakeBinary(external, nodeName);
    await mkdir(join(external, "Scripts"), { recursive: true });
    let captured: Record<string, string> | undefined;
    const ctx = new Context();
    ctx.provide("envCore", {
      resolve: async () => ({ values: {} }),
      ledger: async () => ({ managed: {} }),
      planBatch: async (_scope: string, values: Record<string, string>) => {
        captured = values;
        return { id: "plan-segments" };
      },
      apply: async () => ({ scope: "project", revision: 1, applied: 1, skipped: 0, diff: [] }),
    } as never);
    const service = new EnvRuntimeService(
      ctx,
      Config({
        dataDir,
        runtimes: [
          spec("node", nodeName, join(dataDir, "runtimes", "node"), {
            pathSegments: ["{env}/{bin}", "{env}/Scripts", "{env}/Missing"],
          }),
        ],
      }),
    );

    const result = await service.usePath("node", external, "project", { verify: false });
    const segments = (captured?.PATH ?? "").split(SEP);
    const ref = WINDOWS ? "%DSH_NODE_HOME%" : "$DSH_NODE_HOME";
    expect(segments.slice(0, 2)).toEqual([ref, `${ref}${WINDOWS ? "\\" : "/"}Scripts`]);
    expect(segments.some((row) => row.includes("Missing"))).toBe(false);
    expect(result.warnings.some((line) => line.includes("目录不存在"))).toBe(true);
  });

  it("does not report secondary PATH segments as separate versions", async () => {
    const dataDir = await temp("dsh-env-companion-scan-");
    const home = join(dataDir, "external", "v1.0.0");
    await fakeBinary(home, nodeName);
    await fakeBinary(join(home, "Companion"), nodeName);
    process.env.PATH = `${home}${SEP}${join(home, "Companion")}`;
    const ctx = new Context();
    ctx.provide("envCore", {
      resolve: async () => ({ values: {} }),
      ledger: async () => ({ managed: { node: home } }),
    } as never);
    const service = new EnvRuntimeService(
      ctx,
      Config({
        dataDir,
        runtimes: [
          spec("node", nodeName, join(dataDir, "runtimes", "node"), {
            pathSegments: ["{env}/{bin}", "{env}/Companion"],
          }),
        ],
      }),
    );

    const scan = await service.scanVersions("node", { verify: false, sources: ["process"] });
    const pathRows = scan.rows.filter((row) => row.origins.includes("path"));
    expect(pathRows.map((row) => row.path)).toEqual([home]);
    expect(scan.activePath).toBe(home);
  });

  it("forgets a user-added family only after installed versions are acknowledged", async () => {
    const dataDir = await temp("dsh-env-forget-");
    const root = join(dataDir, "custom", "node");
    await fakeBinary(join(root, "1.0.0"), nodeName);
    const ctx = new Context();
    ctx.provide("envCore", {
      resolve: async () => ({ values: {} }),
      ledger: async () => ({ managed: {} }),
    } as never);
    const service = new EnvRuntimeService(
      ctx,
      Config({ dataDir, runtimes: [spec("node", nodeName, join(dataDir, "runtimes", "node"))] }),
    );

    await service.addRuntime(spec("extra", nodeName, root, { displayName: "Extra" }));
    const extra = (await service.list()).find((row) => row.id === "extra");
    expect(extra).toMatchObject({ custom: true, selected: true, sources: [] });
    await expect(service.removeRuntime("extra")).rejects.toMatchObject({
      code: "E_STATE_INCONSISTENT",
    });
    await expect(service.removeRuntime("extra", { force: true })).resolves.toEqual({
      runtimeId: "extra",
      removed: true,
    });
    expect(() => service.spec("extra")).toThrow(/unknown runtime/u);
  });

  it("rolls back when an auxiliary variable is not read back", async () => {
    const dataDir = await temp("dsh-env-auxrollback-");
    const root = join(dataDir, "runtimes", "go");
    const versionRoot = join(root, "1.24.0");
    await fakeBinary(join(versionRoot, "bin"), WINDOWS ? "go.exe" : "go");
    const pathValue = WINDOWS ? "%DSH_GO_HOME%\\bin" : "$DSH_GO_HOME/bin";

    const rolled: string[] = [];
    let applied = false;
    const ctx = new Context();
    ctx.provide("envCore", {
      resolve: async () => ({
        values: applied
          ? {
              [keyId("PATH")]: { value: pathValue },
              [keyId("DSH_GO_HOME")]: { value: versionRoot },
            }
          : { [keyId("PATH")]: { value: "" } },
      }),
      ledger: async () => ({ managed: {} }),
      planBatch: async () => ({ id: "plan-aux" }),
      apply: async () => {
        applied = true;
        return { scope: "project", revision: 1, applied: 1, skipped: 0, diff: [] };
      },
      snapshots: async () => [{ ref: "snap-aux" }],
      rollback: async (ref: string) => {
        rolled.push(ref);
        return { scope: "project", revision: 1, applied: 1, skipped: 0, diff: [] };
      },
    } as never);
    const service = new EnvRuntimeService(
      ctx,
      Config({
        dataDir,
        offline: true,
        runtimes: [
          spec("go", WINDOWS ? "go.exe" : "go", root, {
            binSubdir: "bin",
            envKey: "DSH_GO_HOME",
            env: [{ key: "GOROOT", value: "{home}" }],
          }),
        ],
      }),
    );

    await expect(service.use("go", "1.24.0", "project")).rejects.toMatchObject({
      code: "E_VERIFY_FAILED",
    });
    expect(rolled).toEqual(["snap-aux"]);
  });

  it("rolls back when the written PATH does not win", async () => {
    const dataDir = await temp("dsh-env-rollback-");
    const chosen = join(dataDir, "chosen", "v4.0.0");
    const other = join(dataDir, "other", "v3.0.0");
    await fakeBinary(chosen, nodeName);
    await fakeBinary(other, nodeName);

    const snaps: string[] = [];
    const rolled: string[] = [];
    let revision = 0;
    const ctx = new Context();
    ctx.provide("envCore", {
      resolve: async () => ({
        values: {
          [keyId("PATH")]: { value: other },
          [keyId("DSH_NODE_HOME")]: { value: other },
        },
      }),
      ledger: async () => ({ managed: {} }),
      planBatch: async () => ({ id: "plan-rollback" }),
      apply: async () => {
        revision += 1;
        snaps.unshift(`snap-${revision}`);
        return { scope: "project", revision, applied: 1, skipped: 0, diff: [] };
      },
      snapshots: async () => snaps.map((ref) => ({ ref })),
      rollback: async (ref: string) => {
        rolled.push(ref);
        return { scope: "project", revision, applied: 1, skipped: 0, diff: [] };
      },
    } as never);
    const service = new EnvRuntimeService(
      ctx,
      Config({ dataDir, runtimes: [spec("node", nodeName, join(dataDir, "runtimes", "node"))] }),
    );

    await expect(
      service.usePath("node", chosen, "project", { verify: false }),
    ).rejects.toMatchObject({ code: "E_VERIFY_FAILED" });
    expect(rolled).toEqual(["snap-1"]);
  });

  it("keeps package-manager segments ahead of Node across switches", async () => {
    const dataDir = await temp("dsh-env-priority-");
    const nodeRoot = join(dataDir, "runtimes", "node");
    const npmRoot = join(dataDir, "runtimes", "npm");
    const npmName = WINDOWS ? "npm.cmd" : "npm";
    await fakeBinary(join(nodeRoot, "24.0.0"), nodeName);
    await fakeBinary(join(nodeRoot, "24.1.0"), nodeName);
    await fakeBinary(join(npmRoot, "11.0.0"), npmName);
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
    const service = new EnvRuntimeService(
      ctx,
      Config({
        dataDir,
        runtimes: [
          spec("node", nodeName, nodeRoot),
          spec("npm", npmName, npmRoot, { pathPriority: 100 }),
        ],
      }),
    );

    await service.use("node", "24.0.0", "project", { verify: false });
    await service.use("npm", "11.0.0", "project", { verify: false });
    const first = await ctx.envCore.resolve("project");
    const head = first.values[keyId("PATH")]?.value?.split(SEP)[0] ?? "";
    expect(head).toBe(WINDOWS ? "%DSH_NPM_HOME%" : "$DSH_NPM_HOME");

    await service.use("node", "24.1.0", "project", { verify: false });
    const second = await ctx.envCore.resolve("project");
    const segments = second.values[keyId("PATH")]?.value?.split(SEP) ?? [];
    expect(segments[0]).toBe(WINDOWS ? "%DSH_NPM_HOME%" : "$DSH_NPM_HOME");
    expect(segments[1]).toBe(WINDOWS ? "%DSH_NODE_HOME%" : "$DSH_NODE_HOME");
  });
});
