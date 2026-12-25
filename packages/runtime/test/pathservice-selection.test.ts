import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";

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
