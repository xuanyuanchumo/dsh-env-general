import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "dsh-env-core";
import { Config, EnvRuntimeService, type RuntimeSpec } from "../src/index.js";

const temporary: string[] = [];
const WINDOWS = process.platform === "win32";
const SEP = WINDOWS ? ";" : ":";
const pathKey = WINDOWS ? "Path" : "PATH";

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

async function setup(initial: {
  userPath?: string;
  sysPath?: string;
  envUser?: Record<string, string>;
  envSys?: Record<string, string>;
  failNextWrite?: boolean;
}) {
  const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-runtime-r23-"));
  temporary.push(dataDir);
  const ctx = new Context();
  const core = new EnvService(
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
  const state: Record<"user" | "sys", Record<string, string>> = {
    user: {
      ...(initial.userPath ? { [pathKey]: initial.userPath } : {}),
      ...initial.envUser,
    },
    sys: {
      ...(initial.sysPath ? { [pathKey]: initial.sysPath } : {}),
      ...initial.envSys,
    },
  };
  const writes: Array<{
    scope: "user" | "sys";
    set: Record<string, string>;
    unset: string[];
    allowPathShrink?: boolean;
  }> = [];
  let failNextWrite = initial.failNextWrite === true;
  const reads = { count: 0 };
  ctx.provide("envSystem", {
    capabilities: () => ({
      platform: process.platform,
      reads: WINDOWS ? ["user", "sys"] : ["user"],
      writes: WINDOWS ? ["user", "sys"] : ["user"],
    }),
    read: async (scope: "user" | "sys") => {
      reads.count += 1;
      return { ...state[scope] };
    },
    write: async () => undefined,
    writeReport: async (
      scope: "user" | "sys",
      changes: { set: Record<string, string>; unset: readonly string[]; allowPathShrink?: boolean },
    ) => {
      writes.push({
        scope,
        set: { ...changes.set },
        unset: [...changes.unset],
        ...(changes.allowPathShrink === true ? { allowPathShrink: true } : {}),
      });
      if (failNextWrite) {
        failNextWrite = false;
        throw new Error("simulated registry failure");
      }
      for (const [key, value] of Object.entries(changes.set)) state[scope][key] = value;
      for (const key of changes.unset) delete state[scope][key];
      return { scope, warnings: [] };
    },
  } as never);
  const spec: RuntimeSpec = {
    id: "demo",
    displayName: "Demo",
    adapter: "native",
    envKey: "DSH_DEMO_HOME",
    root: join(dataDir, "runtimes", "demo"),
    binSubdir: "bin",
    exe: WINDOWS ? "demo.exe" : "demo",
    versionArgs: ["--version"],
    sources: [],
  };
  const service = new EnvRuntimeService(ctx, Config({ dataDir, offline: true, runtimes: [spec] }));
  const install = async (version: string) => {
    const bin = join(spec.root, version, "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, spec.exe), "demo");
    return bin;
  };
  return { core, service, spec, state, writes, install, reads };
}

describe("runtime current version follows live OS environment", () => {
  it("reports system and user versions from OS values before stale ledgers", async () => {
    const { service, core, spec, state, reads } = await setup({});
    const stale = await core.planBatch(
      "user",
      { DSH_DEMO_HOME: join(spec.root, "9.9.9") },
      { actor: "test", managed: { demo: join(spec.root, "9.9.9") }, order: ["demo"] },
    );
    await core.apply(stale.id, "test");
    const userPath = join(tmpdir(), "keep-user");
    const sysPath = join(tmpdir(), "keep-sys");
    state.user[pathKey] = `${userPath}${SEP}${join(spec.root, "1.2.3")}`;
    state.sys[pathKey] = `${sysPath}${SEP}${join(spec.root, "1.2.4")}`;

    expect(await service.current("demo", "user")).toBe("1.2.3");
    if (WINDOWS) {
      expect(await service.current("demo", "sys")).toBe("1.2.4");
      expect((await service.list())[0]?.active).toBe("1.2.4");
    } else {
      // System scope is Windows-only; POSIX reports only the readable user OS env.
      expect(await service.current("demo", "sys")).toBeUndefined();
      expect((await service.list())[0]?.active).toBe("1.2.3");
    }
    reads.count = 0;
    await service.list();
    expect(reads.count).toBe(WINDOWS ? 2 : 1);
  });

  it("parses a version from the family env key when PATH has no versioned segment", async () => {
    const scope = WINDOWS ? "sys" : "user";
    const { service, reads } = await setup(
      WINDOWS
        ? { envSys: { DSH_DEMO_HOME: "3.4.5" }, sysPath: "C:\\Windows" }
        : { envUser: { DSH_DEMO_HOME: "3.4.5" }, userPath: "/usr/bin" },
    );
    expect(await service.current("demo", scope)).toBe("3.4.5");
    reads.count = 0;
    expect(await service.currentMany(["demo"], scope)).toEqual({ demo: "3.4.5" });
    expect(reads.count).toBe(1);
  });
});

describe("runtime activation preserves live OS PATH", () => {
  it("merges unmanaged user PATH entries and keeps the guard armed", async () => {
    const keepA = join(tmpdir(), "keep-a");
    const keepB = join(tmpdir(), "keep-b");
    const baseline = `${keepA}${SEP}${keepB}`;
    const { service, spec, state, writes, install } = await setup({ userPath: baseline });
    const bin = await install("1.2.3");

    await service.use("demo", "1.2.3", "user", { verify: false });

    const written = state.user[pathKey] ?? "";
    const segments = written.split(SEP);
    expect(segments).toContain(keepA);
    expect(segments).toContain(keepB);
    expect(segments).toHaveLength(3);
    expect(writes[0]?.set.DSH_DEMO_HOME).toContain("1.2.3");
    expect(bin.startsWith(join(spec.root, "1.2.3"))).toBe(true);
    expect(writes[0]?.scope).toBe("user");
    expect(writes[0]?.allowPathShrink).toBeUndefined();
    expect(await service.current("demo", "user")).toBe("1.2.3");
  });

  it("restores the pre-activation OS PATH when the mirror write fails", async () => {
    const keepA = join(tmpdir(), "keep-fail-a");
    const keepB = join(tmpdir(), "keep-fail-b");
    const baseline = `${keepA}${SEP}${keepB}`;
    const { service, core, state, install } = await setup({
      userPath: baseline,
      failNextWrite: true,
    });
    await install("1.2.3");

    await expect(service.use("demo", "1.2.3", "user", { verify: false })).rejects.toThrow();
    expect(state.user[pathKey]).toBe(baseline);
    const ledger = await core.ledger("user");
    expect(ledger.managed.demo).toBeUndefined();
  });
});
