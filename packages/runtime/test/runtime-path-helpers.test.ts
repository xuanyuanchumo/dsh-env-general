import { mkdir, writeFile } from "node:fs/promises";

import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { keyId } from "dsh-env-core";

import type { PathScanSettings, PathScope } from "../src/types.js";
import {
  SEP,
  cleanupServiceCoverage,
  dataDir,
  internals,
  internalsService,
  pathRef,
  ref,
  runtime,
  setup,
} from "./service-coverage-support.js";
afterEach(cleanupServiceCoverage);
describe("PATH composition helpers", () => {
  it("builds primary and secondary segments, including warnings", async () => {
    const dir = await dataDir("dsh-env-segments-");
    const home = join(dir, "home");
    await mkdir(join(home, "bin"), { recursive: true });
    await mkdir(join(home, "Scripts"), { recursive: true });
    const spec = runtime({
      id: "java",
      envKey: "JAVA_HOME",
      root: join(dir, "java"),
      binSubdir: "bin",
    });
    const api = internals(internalsService(spec, dir));
    const segment = join(home, "bin");
    const env = { JAVA_HOME: home, OTHER: dir };
    const javaBin = pathRef("JAVA_HOME", "bin");
    const scripts = pathRef("JAVA_HOME", "Scripts");

    expect(await api.pathSegmentsFor(spec, "native", home, segment, env)).toEqual({
      segments: [javaBin],
      warnings: [],
    });
    expect(
      await api.pathSegmentsFor(
        { ...spec, pathTemplate: pathRef("OTHER", "bin") },
        "native",
        home,
        segment,
        env,
      ),
    ).toEqual({ segments: [segment], warnings: [expect.stringContaining("不一致")] });

    const unresolved = await api.pathSegmentsFor(
      { ...spec, pathSegments: [pathRef("MISSING", "bin"), scripts] },
      "native",
      home,
      segment,
      env,
    );
    expect(unresolved.segments).toEqual([segment, scripts]);
    expect(unresolved.warnings.join(" ")).toContain("不一致");

    const secondaryMissing = await api.pathSegmentsFor(
      { ...spec, pathSegments: [javaBin, pathRef("MISSING", "bin")] },
      "native",
      home,
      segment,
      env,
    );
    expect(secondaryMissing.segments).toEqual([javaBin]);
    expect(secondaryMissing.warnings.join(" ")).toContain("未定义");

    const duplicate = await api.pathSegmentsFor(
      { ...spec, pathSegments: [javaBin, javaBin] },
      "native",
      home,
      segment,
      env,
    );
    expect(duplicate.segments).toEqual([javaBin]);

    const wrongPrimary = await api.pathSegmentsFor(
      { ...spec, pathSegments: [pathRef("OTHER", "bin")] },
      "native",
      home,
      segment,
      env,
    );
    expect(wrongPrimary.segments).toEqual([segment]);
    expect(wrongPrimary.warnings.join(" ")).toContain("不一致");

    const missingSecondary = await api.pathSegmentsFor(
      { ...spec, pathSegments: [javaBin, pathRef("JAVA_HOME", "missing")] },
      "native",
      home,
      segment,
      env,
    );
    expect(missingSecondary.warnings.join(" ")).toContain("目录不存在");

    const existingSecondary = await api.pathSegmentsFor(
      { ...spec, pathSegments: [javaBin, scripts] },
      "native",
      home,
      segment,
      env,
    );
    expect(existingSecondary.segments).toEqual([javaBin, scripts]);
  });

  it("dedupes composed PATH and removes managed entries", async () => {
    const dir = await dataDir("dsh-env-compose-");
    const home = join(dir, "home");
    const { service } = setup(dir, [
      runtime({ id: "java", envKey: "JAVA_HOME", root: home, binSubdir: "bin" }),
    ]);
    const api = internals(service);
    const env = { JAVA_HOME: home };
    const managed = join(home, "bin");
    const keep = join(dir, "keep");
    const current = [managed, managed, keep, keep, ""].join(SEP);
    const next = [managed, managed, "", join(dir, "new")];
    const output = api.composePath(current, next, [managed], env);
    const parts = output.split(SEP);
    expect(parts[0]).toBe(managed);
    expect(parts).toContain(join(dir, "new"));
    expect(parts.filter((item) => item === keep)).toHaveLength(1);
    expect(parts.filter((item) => item === managed)).toHaveLength(1);
    expect(api.composePath("", [join(dir, "only")], [], env)).toBe(join(dir, "only"));
  });

  it("orders PATH by priority and keeps unmanaged entries", async () => {
    const dir = await dataDir("dsh-env-order-");
    const node = runtime({
      id: "node",
      envKey: "DSH_NODE_HOME",
      root: join(dir, "node"),
      binSubdir: "",
    });
    const npm = runtime({
      id: "npm",
      envKey: "DSH_NPM_HOME",
      root: join(dir, "npm"),
      binSubdir: "",
      pathPriority: 100,
    });
    const { service } = setup(dir, [node, npm]);
    const api = internals(service);
    const nodeHome = join(dir, "node", "1.0.0");
    const npmHome = join(dir, "npm", "1.0.0");
    const other = join(dir, "other");
    const env = { DSH_NODE_HOME: nodeHome, DSH_NPM_HOME: npmHome };
    const managed = { node: nodeHome, npm: npmHome };

    const npmFirst = api.orderPath([npmHome, other, nodeHome].join(SEP), npm, managed, env);
    expect(npmFirst.split(SEP)[1]).toBe(npmHome);

    const nodeFirst = api.orderPath([nodeHome, other, npmHome].join(SEP), node, managed, env);
    expect(nodeFirst.split(SEP)[2]).toBe(nodeHome);

    const noLower = api.orderPath([npmHome, other].join(SEP), npm, managed, env);
    expect(noLower.split(SEP)[0]).toBe(npmHome);
    expect(api.orderPath(nodeHome, npm, managed, env)).toBe(nodeHome);
    expect(api.orderPath([other, nodeHome].join(SEP), npm, { ghost: other }, env)).toBe(
      [other, nodeHome].join(SEP),
    );
  });

  it("renders managed and companion segments for known families", async () => {
    const dir = await dataDir("dsh-env-render-");
    const home = join(dir, "home");
    const python = runtime({
      id: "python",
      envKey: "DSH_PYTHON_HOME",
      root: join(dir, "python"),
      binSubdir: "",
      adapter: "auto",
      pathSegments: ["{env}", "{env}/Scripts"],
      pathTemplate: "{env}/legacy",
    });
    const rust = runtime({
      id: "rust",
      envKey: "CARGO_HOME",
      root: join(dir, "rust"),
      binSubdir: "bin",
      pathSegments: ["{env}/bin", "{env:OTHER}/tools"],
    });
    const { service } = setup(dir, [python, rust]);
    const api = internals(service);
    const env = { DSH_PYTHON_HOME: home, CARGO_HOME: home, OTHER: dir };

    const managed = api.managedSegments({ python: home, ghost: dir }, env);
    expect(managed).toContain(dir);
    expect(managed).toContain(ref("DSH_PYTHON_HOME"));
    expect(managed).toContain(pathRef("DSH_PYTHON_HOME", "legacy"));

    expect(api.companionSegments({ python: home }, env)).toEqual({
      python: [join(home, "Scripts")],
    });
    expect(api.companionSegments({ rust: home, ghost: dir }, env)).toEqual({
      rust: [join(dir, "tools")],
    });
    expect(api.companionSegments({ ghost: dir }, env)).toEqual({});
    expect(api.companionSegments({ rust: home }, { CARGO_HOME: home, OTHER: undefined })).toEqual(
      {},
    );
  });

  it("resolves activation variables with scope and extra precedence", () => {
    const dir = join("C:\\", "dsh-env-env");
    const spec = runtime({ id: "go", envKey: "DSH_GO_HOME", root: join(dir, "go") });
    const { service } = setup(dir, [spec]);
    const env = internals(service).activationEnv(
      {
        PATH: { value: "C:\\scope" },
        EMPTY: {},
        DSH_GO_HOME: { value: "C:\\stale" },
      },
      { go: join(dir, "ledger"), ghost: join(dir, "ghost") },
      spec,
      join(dir, "home"),
      { EXTRA: "1" },
    );
    expect(env.PATH).toBe("C:\\scope");
    expect(env.EMPTY).toBeUndefined();
    expect(env.DSH_GO_HOME).toBe(join(dir, "home"));
    expect(env.EXTRA).toBe("1");
  });
});
describe("PATH settings helpers", () => {
  it("normalizes stored settings, sources and bounded roots", async () => {
    const dir = await dataDir("dsh-env-settings-");
    const { service } = setup(dir, [runtime({ root: join(dir, "go") })]);
    const api = internals(service);
    const doc = (service as unknown as { doc: { pathScan?: PathScanSettings } }).doc;
    doc.pathScan = {
      sources: ["bogus", "process", "process"] as PathScope[],
      roots: [` ${dir} `, "", dir],
      verify: false,
    };
    expect(api.pathSettingsNow()).toEqual({
      sources: ["process"],
      roots: [dir],
      verify: false,
    });
    doc.pathScan = { sources: [], roots: [], verify: true };
    expect(api.pathSettingsNow()).toEqual({
      sources: ["process", "user"],
      roots: [],
      verify: true,
    });

    expect(api.normalizeSources([])).toEqual(["process", "user"]);
    expect(api.normalizeSources(["user", "user"])).toEqual(["user"]);
    expect(() => api.normalizeSources(["bogus"])).toThrow(/unknown PATH scope/u);
    expect(api.cleanRoots(["", ` ${dir} `, dir])).toEqual([dir]);
    const many = Array.from({ length: 65 }, (_, index) => join(dir, `root-${index}`));
    expect(() => api.cleanRoots(many)).toThrow(/capped at 64/u);
  });

  it("merges duplicate manual rows and reports a verify budget timeout", async () => {
    const dir = await dataDir("dsh-env-scan-budget-");
    const root = join(dir, "go");
    await mkdir(join(root, "1.2.3", "bin"), { recursive: true });
    await mkdir(join(root, "notes"), { recursive: true });
    await writeFile(join(root, "1.2.3", "bin", "go"), "");
    await writeFile(join(root, "1.2.3", "go"), "");
    const spec = runtime({ root, installRoots: [root] });
    const { service } = setup(dir, [spec], { probeBudgetMs: 0 });
    const scan = await service.scanVersions("go", {
      sources: ["user"],
      includePath: false,
      verify: true,
    });
    expect(scan.rows).toHaveLength(1);
    expect(scan.rows[0]).toMatchObject({
      version: "1.2.3",
      origins: ["root", "manual"],
      verified: false,
    });
    expect(scan.warnings.join(" ")).toContain("版本校验已超时");
  });

  it("validates manual roots and updates settings", async () => {
    const dir = await dataDir("dsh-env-settings-write-");
    const { service } = setup(dir, [runtime({ root: join(dir, "go") })]);
    const file = join(dir, "file.txt");
    await writeFile(file, "");
    await expect(service.setPathSettings({ addRoot: file })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    const added = await service.setPathSettings({ addRoot: dir, verify: false });
    expect(added.roots).toEqual([dir]);
    expect(added.verify).toBe(false);

    const removed = await service.setPathSettings({ removeRoot: dir, verify: true });
    expect(removed.roots).toEqual([]);
    expect(removed.verify).toBe(true);

    const replaced = await service.setPathSettings({ roots: [dir] });
    expect(replaced.roots).toEqual([dir]);

    await expect(service.setPathSettings({ sources: ["bogus"] })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
  });

  it("reads process, user and sys scopes with warnings", async () => {
    const dir = await dataDir("dsh-env-readpath-");
    const { service, ctx, state } = setup(dir, [runtime({ root: join(dir, "go") })]);
    const read = vi.fn(async (scope: string) => {
      if (scope === "sys") throw new Error("sys unavailable");
      return { PATH: "C:\\user-path" };
    });
    ctx.provide("envSystem", { read } as never);
    state.values[keyId("DSH_GO_HOME")] = { value: join(dir, "go") };
    state.values.EMPTY = {};
    const result = await internals(service).readPathScopes(["sys", "user", "process"], "project");
    expect(result.warnings.join(" ")).toContain("sys unavailable");
    expect(result.values.find((row) => row.source === "user")?.value).toBe("C:\\user-path");
    expect(result.values.find((row) => row.source === "sys")?.available).toBe(false);
    expect(result.values.find((row) => row.source === "process")?.value).toBe(
      process.env.PATH ?? process.env.Path,
    );
  });

  it("marks a user scope without a PATH entry as available but empty", async () => {
    const dir = await dataDir("dsh-env-readpath-empty-");
    const { service, ctx } = setup(dir, [runtime({ root: join(dir, "go") })]);
    ctx.provide("envSystem", { read: vi.fn(async () => ({})) } as never);
    const result = await internals(service).readPathScopes(["user"]);
    expect(result.values).toEqual([
      {
        source: "user",
        value: undefined,
        available: true,
        reason: "user 作用域没有 PATH 变量",
      },
    ]);
  });
});
