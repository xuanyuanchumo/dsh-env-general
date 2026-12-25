import { copyFile, mkdir, writeFile } from "node:fs/promises";

import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { keyId } from "dsh-env-core";

import type { RuntimeSpec } from "../src/types.js";
import {
  WINDOWS,
  cleanupServiceCoverage,
  dataDir,
  internals,
  runtime,
  setup,
} from "./service-coverage-support.js";
afterEach(cleanupServiceCoverage);
describe("runtime helpers and detection", () => {
  it("renders runtime env, parses segments and picks adapter bin subdirs", async () => {
    const dir = await dataDir("dsh-env-runtime-helpers-");
    const spec = runtime({
      id: "java",
      envKey: "JAVA_HOME",
      root: join(dir, "java"),
      binSubdir: "bin",
      env: [
        { key: " ", value: "ignored" },
        { key: "M2_HOME", value: "{home}" },
        { key: "JAVA_VERSION", value: "{version}" },
      ],
    });
    const { service } = setup(dir, [spec]);
    const api = internals(service);
    expect(api.runtimeEnv(spec, join(dir, "home"), "1.2.3")).toEqual({
      M2_HOME: join(dir, "home"),
      JAVA_VERSION: "1.2.3",
    });
    expect(api.versionOfSegment("1.2.3")).toBe("1.2.3");
    expect(api.versionOfSegment(`${join(dir, "1.2.3")}${WINDOWS ? "\\" : "/"}bin`)).toBe("1.2.3");
    expect(api.versionOfSegment(`${join(dir, "custom")}${WINDOWS ? "\\" : "/"}bin`)).toBe("bin");
    expect(api.versionOfSegment("")).toBe("");

    const adapter = runtime({ id: "node", adapter: "fnm", root: join(dir, "node"), exe: "node" });
    const adapterService = setup(dir, [adapter]).service;
    vi.spyOn(
      adapterService as unknown as { versionPath: () => Promise<string> },
      "versionPath",
    ).mockResolvedValue(join(dir, "fnm", "1.2.3"));
    expect(await adapterService.binaryPath(adapter, "1.2.3")).toBe(
      join(dir, "fnm", "1.2.3", WINDOWS ? "" : "bin", "node"),
    );
    expect(
      await adapterService.adapter({ ...adapter, id: "deno", adapter: undefined } as RuntimeSpec),
    ).toBe("native");
  });

  it("detects versions from an installed binary and from the home variable", async () => {
    const dir = await dataDir("dsh-env-detect-");
    const root = join(dir, "go");
    const exe = basename(process.execPath);
    await mkdir(join(root, "1.2.3"), { recursive: true });
    await copyFile(process.execPath, join(root, "1.2.3", exe));
    const spec = runtime({
      root,
      binSubdir: "",
      exe,
      versionArgs: ["--version"],
      probeHidden: false,
    });
    const { service } = setup(dir, [spec]);
    vi.spyOn(service, "resolveOnPath").mockResolvedValue({
      runtimeId: "go",
      verified: false,
      warnings: [],
    });
    const detected = await service.detect("go");
    expect(detected?.version).toMatch(/^\d+\.\d+\.\d+/u);
    expect(detected?.path).toBe(join(root, "1.2.3", exe));

    const internals = service as unknown as {
      installedCache: Map<string, { at: number; versions: string[] }>;
    };
    internals.installedCache.set("go", { at: Date.now(), versions: ["9.9.9"] });
    expect(await service.detect("go")).toBeUndefined();

    const empty = runtime({
      root: join(dir, "empty"),
      binSubdir: "",
      exe,
      versionArgs: ["--version"],
    });
    const second = setup(dir, [empty]).service;
    vi.spyOn(second, "resolveOnPath").mockResolvedValue(undefined as never);
    delete process.env.DSH_GO_HOME;
    expect(await second.detect("go")).toBeUndefined();

    process.env.DSH_GO_HOME = "nightly";
    try {
      expect(await second.detect("go")).toBeUndefined();
    } finally {
      delete process.env.DSH_GO_HOME;
    }

    process.env.DSH_GO_HOME = "9.9.9";
    try {
      expect(await second.detect("go")).toMatchObject({ version: "9.9.9", raw: "9.9.9" });
    } finally {
      delete process.env.DSH_GO_HOME;
    }
  });

  it("resolves a home variable with and without a bin subdir", async () => {
    const dir = await dataDir("dsh-env-resolve-");
    const root = join(dir, "go");
    const version = join(root, "1.2.3");
    await mkdir(join(version, "bin"), { recursive: true });
    await writeFile(join(version, "bin", "go"), "");
    const binSpec = runtime({ root, binSubdir: "bin" });
    const binSetup = setup(dir, [binSpec]);
    vi.spyOn(binSetup.service, "pathProbe").mockResolvedValue({
      segments: [],
      conflicts: [],
      warnings: [],
    } as never);
    binSetup.state.values[keyId("DSH_GO_HOME")] = { value: version };
    expect(await binSetup.service.resolveOnPath("go", { scope: "project" })).toMatchObject({
      dir: join(version, "bin"),
      source: "env",
      version: "1.2.3",
    });

    const flatSpec = runtime({ root, binSubdir: "", exe: "go" });
    const flatSetup = setup(dir, [flatSpec]);
    vi.spyOn(flatSetup.service, "pathProbe").mockResolvedValue({
      segments: [],
      conflicts: [],
      warnings: [],
    } as never);
    flatSetup.state.values[keyId("DSH_GO_HOME")] = { value: version };
    expect(await flatSetup.service.resolveOnPath("go", { scope: "project" })).toMatchObject({
      runtimeId: "go",
      verified: false,
    });
    expect((await flatSetup.service.resolveOnPath("go", { scope: "project" })).dir).toBeUndefined();

    flatSetup.state.values[keyId("DSH_GO_HOME")] = { value: join(dir, "missing") };
    expect(await flatSetup.service.resolveOnPath("go", { scope: "project" })).toMatchObject({
      runtimeId: "go",
      verified: false,
    });

    delete flatSetup.state.values[keyId("DSH_GO_HOME")];
    const unresolved = await flatSetup.service.resolveOnPath("go", { scope: "project" });
    expect(unresolved.dir).toBeUndefined();
  });
});
describe("update and lock edges", () => {
  it("reports offline checks with active and installed current sources", async () => {
    const dir = await dataDir("dsh-env-check-offline-");
    const root = join(dir, "go");
    await mkdir(join(root, "2.0.0", "bin"), { recursive: true });
    await writeFile(join(root, "2.0.0", "bin", "go"), "");
    const spec = runtime({ root });
    const { service, state } = setup(dir, [spec], { offline: true });
    state.managed.go = join(root, "2.0.0");
    const active = await service.checkUpdates({ runtimeIds: ["go"] });
    expect(active.runtimes[0]).toMatchObject({
      status: "unavailable",
      currentSource: "active",
      current: "2.0.0",
    });

    state.managed = {};
    const installed = await service.checkUpdates({ runtimeIds: ["go"] });
    expect(installed.runtimes[0]).toMatchObject({
      status: "unavailable",
      currentSource: "installed",
      current: "2.0.0",
    });
  });

  it("refuses an applied update while the family is locked", async () => {
    const dir = await dataDir("dsh-env-update-lock-");
    const { service } = setup(dir, [runtime({ root: join(dir, "go") })], { offline: false });
    const api = service as unknown as { doc: { locks?: Record<string, string> } };
    api.doc.locks = { go: "22.0.0" };
    vi.spyOn(service, "current").mockResolvedValue("22.1.0");
    vi.spyOn(service, "versions").mockResolvedValue({
      versions: [{ version: "22.2.0", display: "v22.2.0", installed: true, active: false }],
    });
    await expect(service.update("go", { scope: "project", apply: true })).rejects.toMatchObject({
      code: "E_VERSION_LOCKED",
    });
  });

  it("unlocks even when the document has no lock map and rejects unparsable versions", async () => {
    const dir = await dataDir("dsh-env-lock-edge-");
    const { service } = setup(dir, [runtime({ root: join(dir, "go") })]);
    await service.list();
    const api = service as unknown as { doc: { locks?: Record<string, string> } };
    api.doc.locks = undefined;
    await expect(service.lockVersion("go", null)).resolves.toEqual({ runtimeId: "go" });
    await expect(service.lockVersion("go", "nightly")).rejects.toMatchObject({
      code: "E_VERSION_NOT_FOUND",
    });

    const managed = runtime({
      id: "node",
      displayName: "Node",
      adapter: "fnm",
      root: join(dir, "node"),
      exe: "node",
    });
    const adapter = setup(dir, [managed]).service;
    vi.spyOn(adapter, "installedVersions").mockResolvedValue(["1.2.3"]);
    await expect(adapter.lockVersion("node", " 1.2.3 ")).resolves.toEqual({
      runtimeId: "node",
      locked: "1.2.3",
    });
  });
});
