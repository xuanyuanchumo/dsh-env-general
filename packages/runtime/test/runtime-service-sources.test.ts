import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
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
