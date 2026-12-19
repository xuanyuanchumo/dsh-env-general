import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { Config, EnvRuntimeService, type RuntimeSpec } from "../src/index.js";

const WINDOWS = process.platform === "win32";
const SEP = WINDOWS ? ";" : ":";
const temporary: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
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

function spec(id: string, envKey: string, root: string): RuntimeSpec {
  return {
    id,
    displayName: id,
    adapter: "native",
    envKey,
    root,
    // Node uses a flat Windows layout; every other family keeps `bin`.
    binSubdir: WINDOWS && id === "node" ? "" : "bin",
    exe: `${id}${WINDOWS ? ".exe" : ""}`,
    versionArgs: ["--version"],
    sources: [],
  };
}

function fakeCore() {
  return {
    resolve: async () => ({ values: {} }),
    ledger: async () => ({ managed: {} }),
    snapshots: async () => [],
  };
}

describe("R27 tool-named HOME defaults", () => {
  it("uses <TOOL>_HOME as the built-in default for all nine runtime families", async () => {
    const dataDir = await temp("dsh-env-r27-home-");
    const ctx = new Context();
    ctx.provide("envCore", fakeCore() as never);
    const service = new EnvRuntimeService(ctx, Config({ dataDir, offline: true }));
    vi.spyOn(service, "adapter").mockResolvedValue("native");

    const rows = await service.list();
    const expected: Record<string, string> = {
      node: "NODE_HOME",
      npm: "NPM_HOME",
      pnpm: "PNPM_HOME",
      python: "PYTHON_HOME",
      java: "JAVA_HOME",
      maven: "MAVEN_HOME",
      gradle: "GRADLE_HOME",
      go: "GO_HOME",
      rust: "RUST_HOME",
    };
    for (const [id, envKey] of Object.entries(expected)) {
      const row = rows.find((item) => item.id === id);
      expect(row, id).toBeDefined();
      expect(row?.envKey, id).toBe(envKey);
      expect(row?.defaultEnvKey, id).toBe(envKey);
      expect(row?.envKeyOverride, id).toBeUndefined();
    }
    const go = rows.find((item) => item.id === "go");
    expect(go?.env).toEqual([{ key: "GOROOT", value: "{home}" }]);
  });

  it("drops a stale persisted override that now equals the built-in default", async () => {
    const dataDir = await temp("dsh-env-r27-override-");
    await writeFile(
      join(dataDir, "runtime.json"),
      JSON.stringify({
        version: 1,
        sources: {},
        locks: {},
        envKeyOverrides: { node: "NODE_HOME", python: "PYTHON_CUSTOM" },
      }),
    );
    const ctx = new Context();
    ctx.provide("envCore", fakeCore() as never);
    const service = new EnvRuntimeService(ctx, Config({ dataDir, offline: true }));
    vi.spyOn(service, "adapter").mockResolvedValue("native");

    const rows = await service.list();
    const node = rows.find((item) => item.id === "node");
    expect(node?.envKey).toBe("NODE_HOME");
    expect(node?.defaultEnvKey).toBe("NODE_HOME");
    expect(node?.envKeyOverride).toBeUndefined();
    const python = rows.find((item) => item.id === "python");
    expect(python?.envKey).toBe("PYTHON_CUSTOM");
    expect(python?.envKeyOverride).toBe("PYTHON_CUSTOM");

    // A subsequent save must not resurrect the stale override from disk.
    await service.configureRuntime("python", { adapter: "native" });
    const stored = JSON.parse(await readFile(join(dataDir, "runtime.json"), "utf8"));
    expect(stored.envKeyOverrides).toEqual({ python: "PYTHON_CUSTOM" });
    expect(stored.adapterOverrides).toEqual({ python: "native" });
  });
});

describe("R27 runtime-aware PATH version attribution", () => {
  it("never reports a Node/nvm PATH entry as the active version of another family", async () => {
    const base = await temp("dsh-env-r27-path-");
    const userPath = [
      // A non-family versioned folder must be ignored even though it appears first.
      join(base, "PyCharm", "2024.1.0"),
      join(base, "JetBrains", "nvm", "v22.22.1"),
      join(base, "JetBrains", "nodejs", "v24.14.0"),
      join(base, "Programs", "Python", "Python312", "Scripts"),
      join(base, "tools", "apache-maven-3.9.9", "bin"),
      join(base, "tools", "go1.22.5", "bin"),
      join(base, "tools", "rust-1.80.0", "bin"),
      join(base, "tools", "deno", "1.46.0"),
    ].join(SEP);
    const values: Record<string, string> = {
      [WINDOWS ? "Path" : "PATH"]: userPath,
    };
    const ctx = new Context();
    ctx.provide("envCore", fakeCore() as never);
    ctx.provide("envSystem", {
      capabilities: () => ({ reads: ["user", "sys"], writes: ["user"] }),
      read: async (scope: "user" | "sys") => (scope === "user" ? values : {}),
    } as never);
    const runtimes = [
      spec("node", "NODE_HOME", join(base, "roots", "node")),
      spec("npm", "NPM_HOME", join(base, "roots", "npm")),
      spec("pnpm", "PNPM_HOME", join(base, "roots", "pnpm")),
      spec("python", "PYTHON_HOME", join(base, "roots", "python")),
      spec("java", "JAVA_HOME", join(base, "roots", "java")),
      spec("maven", "MAVEN_HOME", join(base, "roots", "maven")),
      spec("gradle", "GRADLE_HOME", join(base, "roots", "gradle")),
      spec("go", "GO_HOME", join(base, "roots", "go")),
      spec("rust", "RUST_HOME", join(base, "roots", "rust")),
      spec("deno", "DENO_HOME", join(base, "roots", "deno")),
    ];
    const service = new EnvRuntimeService(ctx, Config({ dataDir: base, offline: true, runtimes }));

    const rows = await service.list();
    const active = Object.fromEntries(rows.map((row) => [row.id, row.active]));
    expect(active).toEqual({
      node: "22.22.1",
      python: "3.12.0",
      maven: "3.9.9",
      go: "1.22.5",
      rust: "1.80.0",
      deno: "1.46.0",
      npm: undefined,
      pnpm: undefined,
      java: undefined,
      gradle: undefined,
    });

    // runtime_list's scopeVersion path (currentMany) uses the same family-aware
    // inference and must not stamp Node's version onto other runtimes.
    const scoped = await service.currentMany(
      ["node", "npm", "pnpm", "python", "java", "maven", "gradle", "go", "rust", "deno"],
      "user",
    );
    expect(scoped).toEqual(active);
  });

  it("removes legacy DSH_*_HOME PATH references on re-activation", async () => {
    const base = await temp("dsh-env-r27-legacy-");
    const newHome = join(base, "new", WINDOWS ? "24.11.0" : "24.11.0");
    const oldHome = join(base, "old", "22.22.1");
    const ctx = new Context();
    ctx.provide("envCore", fakeCore() as never);
    const service = new EnvRuntimeService(
      ctx,
      Config({
        dataDir: base,
        offline: true,
        runtimes: [
          {
            ...spec("node", "NODE_HOME", join(base, "runtimes", "node")),
          },
        ],
      }),
    );
    const internals = service as unknown as {
      managedSegments(
        managed: Record<string, string>,
        env: Record<string, string | undefined>,
      ): string[];
      composePath(
        current: string,
        next: readonly string[],
        own: readonly string[],
        env: Record<string, string | undefined>,
      ): string;
    };
    const newRef = WINDOWS ? "%NODE_HOME%" : "$NODE_HOME/bin";
    const legacyRef = WINDOWS ? "%DSH_NODE_HOME%" : "$DSH_NODE_HOME/bin";
    const keep = join(base, "keep");
    const env = { NODE_HOME: newHome, DSH_NODE_HOME: oldHome };
    const own = internals.managedSegments({ node: newHome }, env);
    expect(own).toContain(legacyRef);
    expect(own).toContain(newRef);

    const composed = internals.composePath([legacyRef, keep, newRef].join(SEP), [newRef], own, env);
    const segments = composed.split(SEP);
    expect(segments[0]).toBe(newRef);
    expect(segments).toContain(keep);
    expect(segments.some((segment) => segment.includes("DSH_NODE_HOME"))).toBe(false);
  });
});
