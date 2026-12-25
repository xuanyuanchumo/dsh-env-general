import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { Config, EnvRuntimeService } from "../src/index.js";
import type { RuntimeSpec } from "../src/types.js";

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
