import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { keyId } from "dsh-env-core";
import { Config, EnvRuntimeService } from "../src/index.js";
import type { AdapterId, PathScanSettings, PathScope, RuntimeSpec } from "../src/types.js";

const temporary: string[] = [];
const WINDOWS = process.platform === "win32";
const SEP = WINDOWS ? ";" : ":";

/** Render a variable reference plus subdirectory in the host syntax. */
function ref(key: string): string {
  return WINDOWS ? `%${key}%` : `$${key}`;
}

function pathRef(key: string, sub: string): string {
  return `${ref(key)}${WINDOWS ? "\\" : "/"}${sub}`;
}

async function removeTemporary(path: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (attempt >= 5 || !["EBUSY", "EPERM", "ENOTEMPTY"].includes(code)) throw error;
      // A copied node.exe can stay locked briefly by antivirus or the loader.
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(temporary.splice(0).map((path) => removeTemporary(path)));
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

function setup(dir: string, runtimes: RuntimeSpec[], options: Partial<Config> = {}) {
  const state = {
    values: {} as Record<string, { value?: string } | undefined>,
    managed: {} as Record<string, string>,
    refs: [] as string[],
  };
  const core = {
    resolve: vi.fn(async () => ({ values: state.values })),
    ledger: vi.fn(async () => ({ managed: state.managed })),
    snapshots: vi.fn(async () => state.refs.map((ref) => ({ ref }))),
    rollback: vi.fn(async () => undefined),
  };
  const ctx = new Context();
  ctx.provide("envCore", core as never);
  const service = new EnvRuntimeService(
    ctx,
    Config({ dataDir: dir, offline: true, runtimes, ...options }),
  );
  return { service, core, ctx, state };
}

interface VerifyOptions {
  home: string;
  segment: string;
  version: string;
  actor: string;
  kind: AdapterId;
  extra?: Record<string, string>;
  verifyVersion?: boolean;
  segments?: readonly string[];
  expectedPath?: string;
}

interface Internals {
  verifyActivation(
    spec: RuntimeSpec,
    scope: string,
    options: VerifyOptions,
  ): Promise<{ reported?: string; warnings: string[] }>;
  pathSegmentsFor(
    spec: RuntimeSpec,
    kind: AdapterId,
    home: string,
    segment: string,
    env: Record<string, string | undefined>,
  ): Promise<{ segments: string[]; warnings: string[] }>;
  composePath(
    current: string,
    next: readonly string[],
    own: readonly string[],
    env: Record<string, string | undefined>,
  ): string;
  orderPath(
    current: string,
    spec: RuntimeSpec,
    managed: Record<string, string>,
    env: Record<string, string | undefined>,
  ): string;
  managedSegments(
    managed: Record<string, string>,
    env: Record<string, string | undefined>,
  ): string[];
  companionSegments(
    managed: Record<string, string>,
    env: Record<string, string | undefined>,
  ): Record<string, string[]>;
  activationEnv(
    values: Record<string, { value?: string } | undefined>,
    managed: Record<string, string>,
    spec: RuntimeSpec,
    home: string,
    extra: Record<string, string>,
  ): Record<string, string | undefined>;
  withNotes(error: unknown, notes: readonly string[]): unknown;
  undoActivation(
    scope: string,
    before: readonly string[],
    keys: readonly string[],
  ): Promise<string[]>;
  newestSnapshot(scope: string, before: readonly string[]): Promise<string | undefined>;
  syncScopeKeys(scope: string, keys: readonly string[]): Promise<unknown>;
  pathSettingsNow(): PathScanSettings;
  normalizeSources(sources: readonly string[]): PathScope[];
  cleanRoots(roots: readonly string[]): string[];
  readPathScopes(
    sources: readonly PathScope[],
    scope?: string,
  ): Promise<{
    values: Array<{ source: string; value?: string; available?: boolean; reason?: string }>;
    env: Record<string, string | undefined>;
    warnings: string[];
  }>;
  runtimeEnv(spec: RuntimeSpec, home: string, version: string): Record<string, string>;
  versionOfSegment(segment: string): string;
  tryVersion(
    binary: string,
    args: readonly string[],
    hidden?: boolean,
  ): Promise<string | undefined>;
}

function internals(service: EnvRuntimeService): Internals {
  return service as unknown as Internals;
}

describe("activation verification branches", () => {
  it("skips verification when the core exposes no snapshots", async () => {
    const dir = await dataDir("dsh-env-verify-bare-");
    const ctx = new Context();
    ctx.provide("envCore", {
      resolve: async () => ({ values: {} }),
      ledger: async () => ({ managed: {} }),
    } as never);
    const service = new EnvRuntimeService(
      ctx,
      Config({ dataDir: dir, offline: true, runtimes: [runtime({ root: join(dir, "go") })] }),
    );
    const result = await internals(service).verifyActivation(
      runtime({ root: join(dir, "go") }),
      "project",
      {
        home: join(dir, "home"),
        segment: join(dir, "home", "bin"),
        version: "1.2.3",
        actor: "test",
        kind: "native",
        verifyVersion: false,
      },
    );
    expect(result).toEqual({ warnings: ["核心未暴露快照能力，跳过写后校验"] });
  });

  it("handles an empty PATH and default expected segments", async () => {
    const dir = await dataDir("dsh-env-verify-empty-");
    const root = join(dir, "go");
    const target = join(dir, "target");
    await mkdir(target, { recursive: true });
    const { service, state } = setup(dir, [runtime({ root })]);
    state.values[keyId("DSH_GO_HOME")] = { value: target };
    const api = internals(service);
    const base: VerifyOptions = {
      home: target,
      segment: target,
      version: "1.2.3",
      actor: "test",
      kind: "native",
      verifyVersion: false,
    };
    await expect(api.verifyActivation(runtime({ root }), "project", base)).rejects.toMatchObject({
      code: "E_VERIFY_FAILED",
      message: expect.stringContaining("(空)"),
    });

    state.values[keyId("PATH")] = { value: target };
    const result = await api.verifyActivation(runtime({ root }), "project", {
      ...base,
      segments: [target],
    });
    expect(result.warnings).toEqual([]);
  });

  it("warns when PATH has no executable and falls back when ledger read fails", async () => {
    const dir = await dataDir("dsh-env-verify-warn-");
    const root = join(dir, "go");
    const target = join(dir, "target");
    await mkdir(target, { recursive: true });
    const { service, core, state } = setup(dir, [runtime({ root })]);
    core.ledger.mockRejectedValueOnce(new Error("ledger unavailable"));
    state.values[keyId("PATH")] = { value: join(dir, "other") };
    state.values[keyId("DSH_GO_HOME")] = { value: target };
    const result = await internals(service).verifyActivation(runtime({ root }), "project", {
      home: target,
      segment: target,
      version: "1.2.3",
      actor: "test",
      kind: "native",
      expectedPath: join(dir, "other"),
      verifyVersion: false,
    });
    expect(result.warnings.join(" ")).toContain("没有找到");
  });

  it("rejects a higher-priority winner, missing home and mismatched aux keys", async () => {
    const dir = await dataDir("dsh-env-verify-guards-");
    const root = join(dir, "go");
    const target = join(dir, "target");
    const other = join(dir, "other");
    await mkdir(target, { recursive: true });
    await mkdir(other, { recursive: true });
    await writeFile(join(other, "go"), "");
    const { service, state } = setup(dir, [runtime({ root })]);
    state.values[keyId("PATH")] = { value: other };
    state.values[keyId("DSH_GO_HOME")] = { value: target };
    const api = internals(service);
    const spec = runtime({ root });
    const base: VerifyOptions = {
      home: target,
      segment: target,
      version: "1.2.3",
      actor: "test",
      kind: "native",
      expectedPath: other,
      verifyVersion: false,
    };
    await expect(api.verifyActivation(spec, "project", base)).rejects.toMatchObject({
      code: "E_VERIFY_FAILED",
      message: expect.stringContaining("PATH 首位"),
    });

    state.values[keyId("PATH")] = { value: target };
    delete state.values[keyId("DSH_GO_HOME")];
    await expect(
      api.verifyActivation(spec, "project", { ...base, expectedPath: target }),
    ).rejects.toMatchObject({
      code: "E_VERIFY_FAILED",
      message: expect.stringContaining("写入后未读回"),
    });

    state.values[keyId("DSH_GO_HOME")] = { value: join(dir, "wrong") };
    await expect(
      api.verifyActivation(spec, "project", { ...base, expectedPath: target }),
    ).rejects.toMatchObject({
      code: "E_VERIFY_FAILED",
      message: expect.stringContaining("回读为"),
    });

    state.values[keyId("DSH_GO_HOME")] = { value: target };
    await expect(
      api.verifyActivation(spec, "project", {
        ...base,
        expectedPath: target,
        extra: { GOROOT: target },
      }),
    ).rejects.toMatchObject({
      code: "E_VERIFY_FAILED",
      message: expect.stringContaining("GOROOT 写入后未读回"),
    });

    state.values[keyId("GOROOT")] = { value: other };
    await expect(
      api.verifyActivation(spec, "project", {
        ...base,
        expectedPath: target,
        extra: { GOROOT: target },
      }),
    ).rejects.toMatchObject({
      code: "E_VERIFY_FAILED",
      message: expect.stringContaining("GOROOT 回读为"),
    });
  });

  it("rejects PATH order mismatches and reports unparsable or missing binaries", async () => {
    const dir = await dataDir("dsh-env-verify-path-");
    const root = join(dir, "go");
    const target = join(dir, "target");
    const other = join(dir, "other");
    const third = join(dir, "third");
    for (const path of [target, other, third]) await mkdir(path, { recursive: true });
    const { service, state } = setup(dir, [runtime({ root })]);
    const api = internals(service);
    const spec = runtime({ root });
    state.values[keyId("DSH_GO_HOME")] = { value: target };
    state.values[keyId("PATH")] = { value: `${target};${other}` };

    await expect(
      api.verifyActivation(spec, "project", {
        home: target,
        segment: target,
        version: "1.2.3",
        actor: "test",
        kind: "native",
        expectedPath: target,
        verifyVersion: false,
      }),
    ).rejects.toMatchObject({ message: expect.stringContaining("期望") });

    await expect(
      api.verifyActivation(spec, "project", {
        home: target,
        segment: target,
        version: "1.2.3",
        actor: "test",
        kind: "native",
        expectedPath: `${target};${third}`,
        verifyVersion: false,
      }),
    ).rejects.toMatchObject({ message: expect.stringContaining("期望") });

    state.values[keyId("PATH")] = { value: target };
    const missing = await api.verifyActivation(spec, "project", {
      home: target,
      segment: target,
      version: "1.2.3",
      actor: "test",
      kind: "native",
      expectedPath: target,
    });
    expect(missing.warnings.join(" ")).toContain("未找到");

    await writeFile(join(target, "go"), "");
    vi.spyOn(api, "tryVersion").mockResolvedValue("nightly");
    const unparsable = await api.verifyActivation(spec, "project", {
      home: target,
      segment: target,
      version: "1.2.3",
      actor: "test",
      kind: "native",
      expectedPath: target,
    });
    expect(unparsable.warnings.join(" ")).toContain("无法从输出识别版本");

    vi.spyOn(api, "tryVersion").mockResolvedValue(undefined);
    const failed = await api.verifyActivation(spec, "project", {
      home: target,
      segment: target,
      version: "1.2.3",
      actor: "test",
      kind: "native",
      expectedPath: target,
    });
    expect(failed.warnings.join(" ")).toContain("无法执行");

    vi.spyOn(api, "tryVersion").mockResolvedValue("2.0.0");
    await expect(
      api.verifyActivation(spec, "project", {
        home: target,
        segment: target,
        version: "1.2.3",
        actor: "test",
        kind: "native",
        expectedPath: target,
      }),
    ).rejects.toMatchObject({ code: "E_VERIFY_FAILED", message: expect.stringContaining("期望") });

    vi.spyOn(api, "tryVersion").mockResolvedValue("1.2.3");
    const verified = await api.verifyActivation(spec, "project", {
      home: target,
      segment: target,
      version: "1.2.3",
      actor: "test",
      kind: "native",
      expectedPath: target,
    });
    expect(verified.reported).toBe("1.2.3");
  });
});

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

describe("rollback helpers", () => {
  it("appends notes without losing error kinds", () => {
    const { service } = setup(join("C:\\", "dsh-env-notes"), []);
    const api = internals(service);
    const original = new Error("boom");
    expect(api.withNotes(original, [])).toBe(original);

    const envError = api.withNotes(Object.assign(new Error("bad"), { code: "E_TEST" }), [
      "rolled back",
    ]) as Error & { code?: string };
    expect(envError.message).toContain("rolled back");
    expect(envError.code).toBe("E_TEST");

    const plain = new Error("plain");
    expect(api.withNotes(plain, ["note"])).toBe(plain);
    expect(plain.message).toContain("note");
    expect(api.withNotes("text", ["note"])).toBe("text");
  });

  it("finds the newest snapshot and reports rollback failures", async () => {
    const { service, core, state } = setup(join("C:\\", "dsh-env-snap"), []);
    const api = internals(service);
    expect(await api.newestSnapshot("project", [])).toBeUndefined();
    state.refs = ["a"];
    expect(await api.newestSnapshot("project", [])).toBe("a");
    state.refs = ["a", "b"];
    expect(await api.newestSnapshot("project", ["a"])).toBe("b");
    state.refs = ["a"];
    expect(await api.newestSnapshot("project", ["a"])).toBe("a");

    state.refs = [];
    expect(await api.undoActivation("project", [], ["PATH"])).toEqual(["没有可用快照，未回滚"]);

    state.refs = ["snap"];
    core.rollback.mockRejectedValueOnce(new Error("rollback down"));
    const failed = await api.undoActivation("project", [], ["PATH"]);
    expect(failed.join(" ")).toContain("失败");

    core.rollback.mockResolvedValue(undefined);
    vi.spyOn(api, "syncScopeKeys").mockRejectedValue(new Error("sync down"));
    const unsynced = await api.undoActivation("project", [], ["PATH"]);
    expect(unsynced.join(" ")).toContain("同步系统环境失败");

    vi.spyOn(api, "syncScopeKeys").mockResolvedValue(undefined);
    expect(await api.undoActivation("project", [], ["PATH"])).toEqual(["已回滚到快照 snap"]);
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

function internalsService(spec: RuntimeSpec, dir: string): EnvRuntimeService {
  return setup(dir, [spec]).service;
}
