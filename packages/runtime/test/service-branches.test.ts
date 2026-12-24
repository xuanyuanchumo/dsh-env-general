import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { Config, EnvRuntimeService } from "../src/index.js";
import type { RuntimeSpec, SourceHealth, SourceSpec } from "../src/types.js";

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

describe("runtime document loading and defaults", () => {
  it("falls back to built-in families and the default data directory", async () => {
    const dir = await dataDir("dsh-env-defaults-");
    const service = serviceWith(dir, []);
    expect(service.spec("node").id).toBe("node");
    expect(service.spec("java").id).toBe("java");

    const previous = process.env.DSH_HOME;
    process.env.DSH_HOME = dir;
    try {
      const fallback = new EnvRuntimeService(new Context(), Config({ offline: true }));
      expect(fallback.spec("node").id).toBe("node");
    } finally {
      if (previous === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = previous;
    }
  });

  it("repairs a document without locks and rejects a corrupt one", async () => {
    const dir = await dataDir("dsh-env-doc-");
    await writeFile(
      join(dir, "runtime.json"),
      JSON.stringify({ version: 1, sources: {}, selected: [] }),
    );
    const service = serviceWith(dir, [runtime({ root: join(dir, "go") })]);
    await service.list();
    const doc = (service as unknown as { doc: { locks: Record<string, string> } }).doc;
    expect(doc.locks).toEqual({});

    await writeFile(join(dir, "runtime.json"), "{broken");
    const corrupt = serviceWith(dir, [runtime({ root: join(dir, "go") })]);
    await expect(corrupt.list()).rejects.toThrow(SyntaxError);
  });
});

describe("adapter resolution", () => {
  it("selects an available manager, then falls back to native", async () => {
    const dir = await dataDir("dsh-env-adapter-");
    const spec = runtime({
      id: "node",
      displayName: "Node",
      envKey: "DSH_NODE_HOME",
      root: join(dir, "node"),
      exe: "node",
      adapter: "auto",
    });
    const service = serviceWith(dir, [spec]);
    const internals = service as unknown as {
      runCommand: (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
    };
    vi.spyOn(internals, "runCommand").mockResolvedValue({ stdout: "", stderr: "" });
    await expect(service.adapter(spec)).resolves.toBe("nvm");

    const unavailable = serviceWith(dir, [spec]);
    const failed = unavailable as unknown as {
      runCommand: (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
    };
    vi.spyOn(failed, "runCommand").mockRejectedValue(new Error("missing"));
    await expect(unavailable.adapter(spec)).resolves.toBe("native");
  });

  it("returns native immediately for families without a known manager", async () => {
    const dir = await dataDir("dsh-env-adapter-native-");
    const spec = runtime({ id: "deno", root: join(dir, "deno"), adapter: "auto" });
    const service = serviceWith(dir, [spec]);
    await expect(service.adapter(spec)).resolves.toBe("native");
  });
});

describe("install-root management guards", () => {
  it("rejects custom, adapter-owned, duplicate and excessive roots", async () => {
    const dir = await dataDir("dsh-env-roots-guard-");
    const root = join(dir, "go");
    const extra = join(dir, "vendor");
    await mkdir(root, { recursive: true });
    const service = serviceWith(dir, [
      runtime({ id: "go", root }),
      runtime({
        id: "node",
        displayName: "Node",
        envKey: "DSH_NODE_HOME",
        root: join(dir, "node"),
        exe: "node",
        adapter: "nvm",
      }),
    ]);

    await expect(service.addInstallRoot("deno", extra)).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(service.addInstallRoot("go", "   ")).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(service.removeInstallRoot("go", "   ")).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    // A manager-owned family still accepts read-only scan roots; only the
    // primary install root stays owned by the manager.
    const addedNode = await service.addInstallRoot("node", extra);
    expect(addedNode.extraRoots).toEqual([extra]);
    await expect(service.addInstallRoot("go", root)).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(service.setInstallRoot("node", extra)).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });

    const internals = service as unknown as { doc: { extraRoots?: Record<string, string[]> } };
    internals.doc.extraRoots = {
      go: Array.from({ length: 8 }, (_, index) => join(dir, `extra-${index}`)),
    };
    await expect(service.addInstallRoot("go", extra)).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
      message: expect.stringContaining("at most 8"),
    });

    internals.doc.extraRoots = { go: [extra] };
    const removed = await service.removeInstallRoot("go", extra);
    expect(removed.extraRoots).toEqual([]);
    expect(internals.doc.extraRoots?.go).toBeUndefined();
  });
});

describe("custom runtime validation and cleanup", () => {
  it("rejects invalid env keys, duplicate aux keys and missing version args", async () => {
    const dir = await dataDir("dsh-env-custom-guard-");
    const service = serviceWith(dir, [runtime({ root: join(dir, "go") })]);
    const valid = {
      id: "deno",
      displayName: "Deno",
      adapter: "native" as const,
      envKey: "DSH_DENO_HOME",
      root: join(dir, "deno"),
      binSubdir: "",
      exe: "deno",
      versionArgs: ["--version"],
      sources: [],
    };

    await expect(service.addRuntime({ ...valid, envKey: "9BAD" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(
      service.addRuntime({ ...valid, env: [{ key: "BAD KEY", value: "x" }] }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      service.addRuntime({
        ...valid,
        env: [
          { key: "DENO_HOME", value: "x" },
          { key: "DENO_HOME", value: "y" },
        ],
      }),
    ).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
      message: expect.stringContaining("duplicate"),
    });
    await expect(
      service.addRuntime({ ...valid, versionArgs: undefined as never }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
  });

  it("clears stale overrides when re-adding and when forgetting a family", async () => {
    const dir = await dataDir("dsh-env-custom-clean-");
    const service = serviceWith(dir, [runtime({ root: join(dir, "go") })]);
    const spec = runtime({
      id: "deno",
      displayName: "Deno",
      root: join(dir, "deno"),
      binSubdir: "",
      exe: "deno",
      envKey: "DSH_DENO_HOME",
      versionArgs: ["--version"],
    });
    await service.addRuntime(spec);
    const internals = service as unknown as {
      doc: {
        locks?: Record<string, string>;
        installs?: Record<string, string>;
        rootOverrides?: Record<string, string>;
        envKeyOverrides?: Record<string, string>;
        adapterOverrides?: Record<string, string>;
        extraRoots?: Record<string, string[]>;
      };
    };
    internals.doc.locks = { deno: "1.0.0" };
    internals.doc.installs = { deno: join(dir, "deno") };
    internals.doc.rootOverrides = { deno: join(dir, "old") };
    internals.doc.envKeyOverrides = { deno: "OLD_DENO_HOME" };
    internals.doc.adapterOverrides = { deno: "native" };
    internals.doc.extraRoots = { deno: [join(dir, "extra")] };

    await service.addRuntime(spec);
    expect(internals.doc.rootOverrides?.deno).toBeUndefined();
    expect(internals.doc.envKeyOverrides?.deno).toBeUndefined();
    expect(internals.doc.adapterOverrides?.deno).toBeUndefined();
    expect(internals.doc.extraRoots?.deno).toBeUndefined();

    internals.doc.installs = { deno: join(dir, "deno") };
    internals.doc.rootOverrides = { deno: join(dir, "old") };
    internals.doc.envKeyOverrides = { deno: "OLD_DENO_HOME" };
    internals.doc.adapterOverrides = { deno: "native" };
    internals.doc.extraRoots = { deno: [join(dir, "extra")] };
    await service.removeRuntime("deno", { force: true });
    expect(internals.doc.locks?.deno).toBeUndefined();
    expect(internals.doc.installs?.deno).toBeUndefined();
    expect(internals.doc.rootOverrides?.deno).toBeUndefined();
    expect(internals.doc.envKeyOverrides?.deno).toBeUndefined();
    expect(internals.doc.adapterOverrides?.deno).toBeUndefined();
    expect(internals.doc.extraRoots?.deno).toBeUndefined();
  });
});

describe("source scoring and native scans", () => {
  it("scores availability, priority and mirror preference", async () => {
    const dir = await dataDir("dsh-env-score-");
    const service = serviceWith(dir, [runtime({ root: join(dir, "go") })]);
    const internals = service as unknown as {
      sourceIndex: { score(source: SourceSpec, health?: SourceHealth): number };
    };
    const source = (overrides: Partial<SourceSpec>): SourceSpec => ({
      id: "s",
      kind: "custom",
      url: "https://example.test",
      format: "json",
      ...overrides,
    });

    expect(internals.sourceIndex.score(source({}))).toBe(70);
    expect(internals.sourceIndex.score(source({ priority: 150 }), { ok: true, at: 0 })).toBe(1100);
    expect(internals.sourceIndex.score(source({}), { ok: true, at: 0, confidence: 0.65 })).toBe(72);
    expect(internals.sourceIndex.score(source({}), { ok: true, at: 0, confidence: 1 })).toBe(100);
    expect(internals.sourceIndex.score(source({}), { ok: true, at: 0, confidence: 0 })).toBe(20);
    expect(
      internals.sourceIndex.score(source({}), { ok: false, stale: true, at: 0, confidence: 1 }),
    ).toBe(55);
    expect(internals.sourceIndex.score(source({}), { ok: false, stale: true, at: 0 })).toBe(55);
    expect(internals.sourceIndex.score(source({}), { ok: false, stale: false, at: 0 })).toBe(20);
    expect(internals.sourceIndex.score(source({ kind: "official" }))).toBe(80);
    expect(internals.sourceIndex.score(source({ kind: "mirror" }))).toBe(70);
    (service.config as unknown as { defaultMirror: string }).defaultMirror = "custom";
    expect(internals.sourceIndex.score(source({ kind: "custom" }))).toBe(80);
  });

  it("prefers the highest-scored source for duplicate version metadata", async () => {
    const dir = await dataDir("dsh-env-source-order-");
    const spec = runtime({
      sources: [
        {
          id: "official",
          kind: "official",
          url: "https://official.test/index.json",
          format: "json",
          priority: 0,
        },
        {
          id: "mirror",
          kind: "custom",
          url: "https://mirror.test/index.json",
          format: "json",
          priority: 5,
        },
      ],
    });
    const service = serviceWith(dir, [spec], { offline: false });
    const internals = service as unknown as {
      sourceIndex: {
        indexFor: (
          id: string,
          source: SourceSpec,
        ) => Promise<Array<{ version: string; url: string; sha256: string }>>;
      };
    };
    vi.spyOn(internals.sourceIndex, "indexFor").mockImplementation(async (_id, source) =>
      source.id === "mirror"
        ? [{ version: "20.1.0", url: "https://mirror.test/node.zip", sha256: "mirror" }]
        : [{ version: "20.1.0", url: "https://official.test/node.zip", sha256: "official" }],
    );
    const result = await service.versions("go");
    expect(result.versions[0]).toMatchObject({
      version: "20.1.0",
      url: "https://mirror.test/node.zip",
      sha256: "mirror",
      sourceId: "mirror",
    });
  });

  it("ranks directory names, probes, name heuristics and extra roots", async () => {
    const dir = await dataDir("dsh-env-native-scan-");
    const primary = join(dir, "jdk");
    const extra = join(dir, "vendor");
    for (const path of [
      join(primary, "1.2.3", "bin"),
      join(primary, "empty", "bin"),
      join(primary, "jdk-17", "bin"),
      join(primary, "trunk", "bin"),
      join(extra, "17.0.0", "bin"),
    ]) {
      await mkdir(path, { recursive: true });
    }
    await writeFile(join(primary, "notes.txt"), "");
    for (const path of [
      join(primary, "1.2.3", "bin", "java"),
      join(primary, "jdk-17", "bin", "java"),
      join(primary, "trunk", "bin", "java"),
      join(extra, "17.0.0", "bin", "java"),
    ]) {
      await writeFile(path, "");
    }
    const spec = runtime({
      id: "java",
      displayName: "Java",
      root: primary,
      installRoots: [extra],
      envKey: "JAVA_HOME",
      exe: "java",
      versionArgs: ["-version"],
      probeUnknown: false,
    });
    const service = serviceWith(dir, [spec]);
    expect(await service.installedVersions(spec)).toEqual(["17.0.0", "1.2.3"]);
    expect(await service.versionPath(spec, "17.0.0")).toBe(join(extra, "17.0.0"));
    expect(await service.versionPath(spec, "9.9.9")).toBe(join(primary, "9.9.9"));
    // Second call exercises the cache branch.
    expect(await service.installedVersions(spec)).toEqual(["17.0.0", "1.2.3"]);
  });

  it("probes unknown directories and skips names without any version", async () => {
    const dir = await dataDir("dsh-env-native-probe-");
    const root = join(dir, "probe");
    for (const name of ["custom", "trunk", "1.0.0"]) {
      await mkdir(join(root, name, "bin"), { recursive: true });
      await writeFile(join(root, name, "bin", "probe"), "");
    }
    const spec = runtime({
      id: "probe",
      displayName: "Probe",
      root,
      envKey: "DSH_PROBE_HOME",
      exe: "probe",
      probeUnknown: true,
    });
    const service = serviceWith(dir, [spec]);
    const internals = service as unknown as {
      tryVersion: (binary: string) => Promise<string | undefined>;
    };
    vi.spyOn(internals, "tryVersion").mockImplementation(async (binary) =>
      binary.includes("custom") ? "9.9.9" : undefined,
    );
    expect(await service.installedVersions(spec)).toEqual(["9.9.9", "1.0.0"]);
  });
});

describe("command, roots and source maintenance", () => {
  it("wraps aborted and failed commands as runtime errors", async () => {
    const dir = await dataDir("dsh-env-command-");
    const service = serviceWith(dir, [runtime({ root: join(dir, "go") })]);
    const internals = service as unknown as {
      runCommand(
        command: string,
        args: string[],
        options: { timeoutMs: number; signal?: AbortSignal },
      ): Promise<{ stdout: string; stderr: string }>;
    };

    const controller = new AbortController();
    controller.abort();
    await expect(
      internals.runCommand(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], {
        timeoutMs: 5_000,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: "E_ABORTED" });

    await expect(
      internals.runCommand(process.execPath, ["-e", "console.error('bad'); process.exit(2)"], {
        timeoutMs: 5_000,
      }),
    ).rejects.toMatchObject({ code: "E_PROVIDER_FAILED" });
    await expect(
      internals.runCommand("definitely-not-a-real-command", [], { timeoutMs: 5_000 }),
    ).rejects.toMatchObject({ code: "E_PROVIDER_FAILED" });
  });

  it("clears an absent root override and keeps remaining extra roots", async () => {
    const dir = await dataDir("dsh-env-roots-more-");
    const root = join(dir, "go");
    const first = join(dir, "one");
    const second = join(dir, "two");
    const service = serviceWith(dir, [runtime({ root })]);
    const restored = await service.setInstallRoot("go", null);
    expect(restored.root).toBe(root);

    const internals = service as unknown as { doc: { extraRoots?: Record<string, string[]> } };
    internals.doc.extraRoots = { go: [first, second] };
    const removed = await service.removeInstallRoot("go", first);
    expect(removed.extraRoots).toEqual([second]);
    expect(internals.doc.extraRoots?.go).toEqual([second]);
  });

  it("configures adapter, envKey and root together for manager-owned families", async () => {
    const dir = await dataDir("dsh-env-configure-");
    const nativeRoot = join(dir, "node-native");
    const customRoot = join(dir, "custom-node");
    const service = serviceWith(dir, [
      runtime({
        id: "node",
        displayName: "Node.js",
        envKey: "DSH_NODE_HOME",
        root: nativeRoot,
        exe: "node",
        adapter: "nvm",
      }),
      runtime({ id: "java", envKey: "JAVA_HOME", root: join(dir, "java") }),
      runtime({
        id: "maven",
        envKey: "MAVEN_HOME",
        root: join(dir, "maven"),
        env: [{ key: "M2_HOME", value: "{home}" }],
      }),
    ]);
    vi.spyOn(
      service as never as {
        runCommand: (
          command: string,
          args: string[],
        ) => Promise<{ stdout: string; stderr: string }>;
      },
      "runCommand",
    ).mockResolvedValue({ stdout: nativeRoot + "\n", stderr: "" });
    const native = await service.configureRuntime("node", {
      adapter: "native",
      root: customRoot,
      envKey: "NODE_HOME",
    });
    expect(native.adapter).toBe("native");
    expect(native.adapterSetting).toBe("native");
    expect(native.adapterOverride).toBe("native");
    expect(native.root).toBe(customRoot);
    expect(native.rootOverride).toBe(customRoot);
    expect(native.defaultRoot).toBe(nativeRoot);
    expect(native.envKey).toBe("NODE_HOME");
    expect(native.envKeyOverride).toBe("NODE_HOME");
    expect(native.defaultEnvKey).toBe("DSH_NODE_HOME");
    expect(service.spec("node")).toMatchObject({
      adapter: "native",
      envKey: "NODE_HOME",
      root: customRoot,
    });

    // Switching back to the configured manager drops the native-only root
    // override, while resetting envKey restores the built-in name.
    const managed = await service.configureRuntime("node", {
      adapter: null,
      envKey: "",
    });
    expect(managed.adapter).toBe("nvm");
    expect(managed.adapterOverride).toBeUndefined();
    expect(managed.root).toBe(nativeRoot);
    expect(managed.rootOverride).toBeUndefined();
    expect(managed.envKey).toBe("DSH_NODE_HOME");
    expect(managed.envKeyOverride).toBeUndefined();
    const doc = (service as unknown as { doc: Record<string, unknown> }).doc;
    expect(doc.rootOverrides).toBeUndefined();
    expect(doc.adapterOverrides).toBeUndefined();
    expect(doc.envKeyOverrides).toBeUndefined();
  });

  it("validates configure patches before writing the runtime document", async () => {
    const dir = await dataDir("dsh-env-configure-guard-");
    const root = join(dir, "go");
    const service = serviceWith(dir, [
      runtime({ root }),
      runtime({ id: "java", envKey: "JAVA_HOME", root: join(dir, "java") }),
    ]);
    await expect(service.configureRuntime("java", { envKey: "DSH_GO_HOME" })).rejects.toMatchObject(
      { code: "E_VALUE_INVALID" },
    );
    await expect(service.configureRuntime("java", { envKey: "PATH" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(service.configureRuntime("java", { envKey: "1BAD" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(
      service.configureRuntime("java", { adapter: "bogus" as never }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(service.configureRuntime("deno", { envKey: "DENO_HOME" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    // Setting a root that resolves to native while overriding an explicit
    // manager is allowed; setting the same as the configured root does not
    // create a redundant override.
    const same = await service.configureRuntime("go", { root });
    expect(same.rootOverride).toBeUndefined();
    const doc = (service as unknown as { doc: Record<string, unknown> }).doc;
    expect(doc.rootOverrides).toBeUndefined();
    expect(doc.envKeyOverrides).toBeUndefined();
    expect(doc.adapterOverrides).toBeUndefined();
  });

  it("switches a built-in family from an explicit native adapter to auto", async () => {
    const dir = await dataDir("dsh-env-configure-auto-");
    const root = join(dir, "go");
    const service = serviceWith(dir, [runtime({ root, adapter: "native" })]);
    const auto = await service.configureRuntime("go", { adapter: "auto" });
    expect(auto.adapterSetting).toBe("auto");
    expect(auto.adapterOverride).toBe("auto");
    expect(auto.defaultAdapter).toBe("native");
    const restored = await service.configureRuntime("go", { adapter: null });
    expect(restored.adapterSetting).toBe("native");
    expect(restored.adapterOverride).toBeUndefined();
  });

  it("marks primary installs as local and keeps duplicate ranks stable", async () => {
    const dir = await dataDir("dsh-env-external-");
    const root = join(dir, "go");
    const extra = join(dir, "vendor");
    for (const base of [root, extra]) {
      await mkdir(join(base, "1.2.3", "bin"), { recursive: true });
      await writeFile(join(base, "1.2.3", "bin", "go"), "");
    }
    const spec = runtime({ root, installRoots: [extra] });
    const service = serviceWith(dir, [spec]);
    const versions = await service.versions("go");
    expect(versions.versions.find((row) => row.version === "1.2.3")?.external).toBe(false);
    expect(await service.installedVersions(spec)).toEqual(["1.2.3"]);
  });

  it("merges native fallbacks with manager versions and removes each copy from its owner", async () => {
    const dir = await dataDir("dsh-env-adapter-native-merge-");
    const nativeRoot = join(dir, "node");
    const adapterRoot = join(dir, "nvm");
    await mkdir(join(nativeRoot, "1.2.3", "bin"), { recursive: true });
    await writeFile(join(nativeRoot, "1.2.3", "bin", "node"), "");
    await mkdir(join(adapterRoot, "v20.1.0"), { recursive: true });
    const spec = runtime({
      id: "node",
      displayName: "Node",
      adapter: "nvm",
      root: nativeRoot,
      envKey: "DSH_NODE_HOME",
      exe: "node",
    });
    const service = serviceWith(dir, [spec]);
    const internals = service as unknown as {
      runCommand: (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
    };
    vi.spyOn(internals, "runCommand").mockImplementation(async (_command, args) => {
      if (args[0] === "list") return { stdout: "       v20.1.0\n", stderr: "" };
      if (args[0] === "root") return { stdout: `${adapterRoot}\n`, stderr: "" };
      if (args[0] === "uninstall") {
        await rm(join(adapterRoot, `v${args[1]}`), { recursive: true, force: true });
        return { stdout: "", stderr: "" };
      }
      return { stdout: "", stderr: "" };
    });
    expect(await service.installedVersions(spec)).toEqual(["20.1.0", "1.2.3"]);
    const versions = await service.versions("node");
    expect(versions.versions.map((row) => row.version)).toEqual(["20.1.0", "1.2.3"]);
    expect(versions.versions.every((row) => row.installed && row.external === false)).toBe(true);
    expect(await service.versionPath(spec, "1.2.3")).toBe(join(nativeRoot, "1.2.3"));
    expect(await service.versionPath(spec, "20.1.0")).toBe(join(adapterRoot, "v20.1.0"));

    await service.remove("node", "1.2.3");
    await expect(stat(join(nativeRoot, "1.2.3"))).rejects.toMatchObject({ code: "ENOENT" });
    await service.remove("node", "20.1.0");
    await expect(stat(join(adapterRoot, "v20.1.0"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps one user source when another is removed", async () => {
    const dir = await dataDir("dsh-env-sources-");
    const root = join(dir, "go");
    const service = serviceWith(dir, [runtime({ root })]);
    const internals = service as unknown as {
      doc: { sources: Record<string, SourceSpec[]> };
    };
    const a: SourceSpec = { id: "a", kind: "custom", url: "https://a.test", format: "json" };
    const b: SourceSpec = { id: "b", kind: "custom", url: "https://b.test", format: "json" };
    internals.doc.sources.go = [a, b];
    await expect(service.removeSource("go", "a")).resolves.toMatchObject({ removed: true });
    expect(internals.doc.sources.go).toEqual([b]);
  });
});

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

describe("install, launcher and removal guards", () => {
  it("rejects unsafe installs and offline work after cleaning a broken launcher install", async () => {
    const dir = await dataDir("dsh-env-install-guards-");
    const nativeRoot = join(dir, "go");
    const broken = join(nativeRoot, "1.2.3", "bin");
    await mkdir(broken, { recursive: true });
    const nativeSpec = runtime({
      root: nativeRoot,
      launchers: [{ name: "go", script: "bin/go.js" }],
    });
    const native = serviceWith(dir, [nativeSpec]);
    await expect(native.install("go", "1.2.3")).rejects.toMatchObject({ code: "E_NETWORK" });
    await expect(stat(join(nativeRoot, "1.2.3"))).rejects.toMatchObject({ code: "ENOENT" });

    const managed = serviceWith(dir, [
      runtime({
        id: "node",
        displayName: "Node",
        root: join(dir, "node"),
        adapter: "fnm",
        exe: "node",
      }),
    ]);
    await expect(managed.install("node", "../evil")).rejects.toMatchObject({
      code: "E_VERSION_NOT_FOUND",
    });
  });

  it("validates and writes package launchers", async () => {
    const dir = await dataDir("dsh-env-launchers-");
    const service = serviceWith(dir, [runtime({ root: join(dir, "go") })]);
    const internals = service as unknown as {
      launchersFor(
        entry: { bin?: Record<string, string> },
        spec: RuntimeSpec,
      ): Array<{ name: string; script: string }>;
      materializeLaunchers(
        target: string,
        launchers: Array<{ name: string; script: string }>,
      ): Promise<void>;
    };
    expect(internals.launchersFor({ bin: {} }, runtime({ root: dir }))).toEqual([]);

    const target = join(dir, "pkg");
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "cli.js"), "");
    await expect(
      internals.materializeLaunchers(target, [{ name: "bad/name", script: "cli.js" }]),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      internals.materializeLaunchers(target, [{ name: "ok", script: "" }]),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      internals.materializeLaunchers(target, [{ name: "ok", script: "../escape.js" }]),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      internals.materializeLaunchers(target, [{ name: "ok", script: "missing.js" }]),
    ).rejects.toMatchObject({ code: "E_VERIFY_FAILED" });

    const dynamic = internals.launchersFor({ bin: { demo: "cli.js" } }, runtime({ root: dir }));
    expect(dynamic).toEqual([{ name: "demo", script: "cli.js" }]);
    await internals.materializeLaunchers(target, dynamic);
    const shim = await readFile(
      join(target, process.platform === "win32" ? "demo.cmd" : "demo"),
      "utf8",
    );
    expect(shim).toContain("cli.js");
  });

  it("refuses to remove a cached path outside every root", async () => {
    const dir = await dataDir("dsh-env-remove-outside-");
    const service = serviceWith(dir, [runtime({ root: join(dir, "go") })]);
    const internals = service as unknown as {
      installedCache: Map<string, { at: number; versions: string[] }>;
      versionPathCache: Map<string, string>;
    };
    internals.installedCache.set("go", { at: Date.now(), versions: ["1.2.3"] });
    internals.versionPathCache.set("go@1.2.3", join(dir, "outside", "1.2.3"));
    await expect(service.remove("go", "1.2.3")).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
      message: expect.stringContaining("outside"),
    });
  });

  it("reports source health snapshots and a missing core service", async () => {
    const dir = await dataDir("dsh-env-source-health-");
    const spec = runtime({
      root: join(dir, "go"),
      sources: [
        { id: "a", kind: "custom", url: "https://a.test", format: "json" },
        { id: "b", kind: "custom", url: "https://b.test", format: "json" },
      ],
    });
    const service = serviceWith(dir, [spec], { offline: false });
    const internals = service as unknown as {
      sourceIndex: {
        indexFor(...args: unknown[]): Promise<Array<Record<string, unknown>>>;
        health: Map<string, SourceHealth>;
      };
    };
    vi.spyOn(internals.sourceIndex, "indexFor").mockResolvedValue([]);
    internals.sourceIndex.health.set("go|a|https://a.test|json|unsigned", {
      ok: false,
      at: 0,
      error: "offline",
      stale: true,
    });
    await expect(service.testSources("go")).resolves.toEqual([
      { id: "a", ok: false, count: 0, error: "offline", stale: true },
      { id: "b", ok: true, count: 0, latencyMs: expect.any(Number) },
    ]);

    const bare = new EnvRuntimeService(
      new Context(),
      Config({ dataDir: dir, offline: true, runtimes: [runtime({ root: join(dir, "go") })] }),
    );
    await expect(bare.current("go", "project")).rejects.toMatchObject({
      code: "E_STATE_INCONSISTENT",
    });
  });
});

describe("signature keyring configuration", () => {
  const rawKey = Buffer.alloc(32, 7).toString("base64");

  it("accepts overlap keyrings and rejects malformed ones at addSource", async () => {
    const dir = await dataDir("dsh-env-keyring-");
    const service = serviceWith(dir, [runtime()]);
    const base = { url: "https://mirror.test/index.json", format: "json" as const };

    const added = await service.addSource("go", {
      ...base,
      id: "signed",
      indexSignature: {
        algorithm: "ed25519-sha256",
        publicKeys: [{ id: "2026-a", publicKey: rawKey }],
        url: "{url}.sig",
        format: "manifest",
        maxValidityMs: 60 * 86_400_000,
      },
    });
    expect(added.indexSignature?.publicKeys).toEqual([{ id: "2026-a", publicKey: rawKey }]);
    expect(added.indexSignature?.maxValidityMs).toBe(60 * 86_400_000);

    await expect(
      service.addSource("go", {
        ...base,
        id: "dup",
        indexSignature: {
          algorithm: "ed25519-sha256",
          publicKeys: [
            { id: "a", publicKey: rawKey },
            { id: "a", publicKey: rawKey },
          ],
          url: "{url}.sig",
        },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });

    await expect(
      service.addSource("go", {
        ...base,
        id: "nokey",
        indexSignature: { algorithm: "ed25519-sha256", url: "{url}.sig" },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });

    await expect(
      service.addSource("go", {
        ...base,
        id: "badcap",
        signature: {
          algorithm: "ed25519-sha256",
          publicKey: rawKey,
          url: "{url}.sig",
          maxValidityMs: 1_000,
        },
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });

    await expect(
      service.addSource("go", {
        ...base,
        id: "rawcap",
        indexSignature: {
          algorithm: "ed25519-sha256",
          publicKey: rawKey,
          url: "{url}.sig",
          maxValidityMs: 1_000,
        },
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });

    await expect(
      service.addSource("go", {
        ...base,
        id: "negcap",
        indexSignature: {
          algorithm: "ed25519-sha256",
          publicKey: rawKey,
          url: "{url}.sig",
          format: "manifest",
          maxValidityMs: -1,
        },
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
  });

  it("keeps the legacy cache fingerprint and extends it only for keyrings", async () => {
    const dir = await dataDir("dsh-env-fingerprint-");
    const service = serviceWith(dir, [runtime()]);
    const internals = service as unknown as {
      sourceIndex: { key(runtimeId: string, source: SourceSpec): string };
    };
    const legacy: SourceSpec = {
      id: "s",
      kind: "custom",
      url: "https://m.test/i.json",
      format: "json",
      indexSignature: {
        algorithm: "ed25519-sha256",
        publicKey: rawKey,
        url: "{url}.sig",
      },
    };
    // The pre-keyring formula must stay byte-for-byte identical so an upgrade
    // keeps cached indexes and accepted manifest sequences.
    const digest = createHash("sha256")
      .update(`ed25519-sha256\0raw\0{url}.sig\0${rawKey}`)
      .digest("hex");
    expect(internals.sourceIndex.key("go", legacy)).toBe(
      `go|s|https://m.test/i.json|json|${digest}`,
    );

    const withRing: SourceSpec = {
      ...legacy,
      indexSignature: {
        ...legacy.indexSignature!,
        publicKeys: [{ id: "b", publicKey: rawKey }],
      },
    };
    expect(internals.sourceIndex.key("go", withRing)).not.toBe(
      internals.sourceIndex.key("go", legacy),
    );

    // maxValidityMs is a local verification policy, not part of the trust
    // root: changing it must not reset the accepted sequence history.
    const withCap: SourceSpec = {
      ...legacy,
      indexSignature: { ...legacy.indexSignature!, maxValidityMs: 0 },
    };
    expect(internals.sourceIndex.key("go", withCap)).toBe(internals.sourceIndex.key("go", legacy));

    // Revocation and key-level expiry are trust policy, not key material: they
    // must not reset the accepted sequence history either.
    const withStatus: SourceSpec = {
      ...legacy,
      indexSignature: {
        ...legacy.indexSignature!,
        publicKeys: [
          { id: "b", publicKey: rawKey, revoked: true, notAfter: "2020-01-01T00:00:00.000Z" },
        ],
      },
    };
    const plainRing: SourceSpec = {
      ...legacy,
      indexSignature: { ...legacy.indexSignature!, publicKeys: [{ id: "b", publicKey: rawKey }] },
    };
    expect(internals.sourceIndex.key("go", withStatus)).toBe(
      internals.sourceIndex.key("go", plainRing),
    );
  });

  it("rejects an all-revoked keyring and preserves key status through addSource", async () => {
    const dir = await dataDir("dsh-env-revoke-");
    const service = serviceWith(dir, [runtime()]);
    const base = { url: "https://mirror.test/index.json", format: "json" as const };

    await expect(
      service.addSource("go", {
        ...base,
        id: "allrevoked",
        indexSignature: {
          algorithm: "ed25519-sha256",
          publicKeys: [{ publicKey: rawKey, revoked: true }],
          url: "{url}.sig",
        },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });

    // A non-canonical notAfter is a signature configuration error.
    await expect(
      service.addSource("go", {
        ...base,
        id: "badexpiry",
        indexSignature: {
          algorithm: "ed25519-sha256",
          publicKeys: [{ publicKey: rawKey, notAfter: "2027-01-01" }],
          url: "{url}.sig",
        },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });

    // A mixed keyring keeps one active key and round-trips the status fields.
    const nextKey = Buffer.alloc(32, 8).toString("base64");
    const added = await service.addSource("go", {
      ...base,
      id: "mixed",
      indexSignature: {
        algorithm: "ed25519-sha256",
        publicKeys: [
          { id: "old", publicKey: rawKey, revoked: true },
          { id: "new", publicKey: nextKey, notAfter: "2027-01-01T00:00:00.000Z" },
        ],
        url: "{url}.sig",
      },
    });
    expect(added.indexSignature?.publicKeys).toEqual([
      { id: "old", publicKey: rawKey, revoked: true },
      { id: "new", publicKey: nextKey, notAfter: "2027-01-01T00:00:00.000Z" },
    ]);
  });
});
