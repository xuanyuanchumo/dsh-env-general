import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  EnvService,
  MemoryStateStore,
  createEntry,
  createState,
  joinPath,
  type Config,
  type EnvState,
} from "../src/index.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

const config: Config = {
  storageBackend: "json",
  defaultProjectFile: ".dshenv.toml",
  planTtlMs: 600_000,
  maxSnapshots: 5,
  journalLimit: 100,
};

describe("engine initialization", () => {
  it("creates the default file store when neither a store nor host storage exists", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-default-"));
    temporary.push(dataDir);
    const ctx = new Context();
    (ctx as unknown as { get: () => undefined }).get = () => undefined;
    const core = new EnvService(ctx, { ...config, dataDir });
    expect((await core.listScopes()).map((node) => node.id)).toContain("sys");
    await core.apply((await core.planSet("user", "A", "1")).id);
    const saved = JSON.parse(await readFile(join(dataDir, "state.json"), "utf8")) as EnvState;
    expect(saved.entries.user?.A?.value).toBe("1");
    await core.dispose();
  });

  it("uses the host KV unit when ctx.storage opens one", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-kv-"));
    temporary.push(dataDir);
    const unit = {
      loadAll: vi.fn(async () => ({ tables: { state: { main: createState() } } })),
      putRecord: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
    };
    const open = vi.fn(async () => unit);
    const ctx = new Context();
    (ctx as unknown as { get: (name: string) => unknown }).get = (name) =>
      name === "storage" ? { backend: { get: () => ({ kv: { open } }) } } : undefined;
    const core = new EnvService(ctx, { ...config, dataDir });
    await core.ready();
    await core.apply((await core.planSet("user", "A", "1")).id);
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ name: "env_state", tables: ["state"], layout: "single" }),
    );
    expect(unit.putRecord).toHaveBeenCalledWith("state", "main", expect.any(Object));
    await core.dispose();
    expect(unit.close).toHaveBeenCalledTimes(1);
  });

  it("falls back to the file store when the backend exposes no KV unit", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-nokv-"));
    temporary.push(dataDir);
    const ctx = new Context();
    (ctx as unknown as { get: (name: string) => unknown }).get = (name) =>
      name === "storage" ? { backend: { get: () => ({}) } } : undefined;
    const core = new EnvService(ctx, { ...config, dataDir });
    await core.ready();
    await core.apply((await core.planSet("user", "A", "1")).id);
    const saved = JSON.parse(await readFile(join(dataDir, "state.json"), "utf8")) as EnvState;
    expect(saved.entries.user?.A?.value).toBe("1");
    await core.dispose();
  });

  it("never persists session plans or snapshots", async () => {
    const store = new MemoryStateStore();
    const first = new EnvService(new Context(), config, { store });
    await first.planSet("session:s1", "PENDING", "1");
    await first.apply((await first.planSet("session:s1", "APPLIED", "2")).id);
    const persisted = await store.load();
    expect(Object.keys(persisted.plans).length).toBe(0);
    expect(Object.keys(persisted.snapshots).length).toBe(0);
    expect(Object.keys(persisted.entries)).not.toContain("session:s1");

    const second = new EnvService(new Context(), config, { store });
    await second.ready();
    const state = await store.load();
    expect(Object.keys(state.scopes)).not.toContain("session:s1");
    expect(state.plans).toEqual({});
    expect(state.snapshots).toEqual({});
    await second.dispose();
  });

  it("purges session scopes written by older releases", async () => {
    const legacy = createState();
    legacy.scopes["session:old"] = {
      id: "session:old",
      kind: "session",
      label: "old",
      parent: "profile:desktop",
    };
    legacy.entries["session:old"] = {
      OLD: {
        key: "OLD",
        value: "1",
        kind: "string",
        strategy: "replace",
        priority: 0,
        updatedAt: new Date().toISOString(),
      },
    };
    legacy.revisions["session:old"] = 1;
    legacy.plans["plan-old"] = {
      id: "plan-old",
      scope: "session:old",
      baseRevision: 0,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      author: "tool:env_set",
      ops: [],
      diff: [],
      warnings: [],
    };
    legacy.snapshots["snap-old"] = {
      ref: "snap-old",
      scope: "session:old",
      createdAt: new Date().toISOString(),
      reason: "apply",
      kind: "string",
      count: 1,
      digest: "x",
      size: 1,
      entries: legacy.entries["session:old"],
    };
    legacy.plans["plan-user"] = {
      ...legacy.plans["plan-old"]!,
      id: "plan-user",
      scope: "user",
    };
    legacy.snapshots["snap-user"] = {
      ...legacy.snapshots["snap-old"]!,
      ref: "snap-user",
      scope: "user",
    };
    legacy.seq = 2;
    legacy.journal.push({
      seq: 1,
      ts: new Date().toISOString(),
      op: "apply",
      scope: "session:old",
      actor: "tool:env_apply",
      result: "ok",
      warnings: [],
      keys: ["OLD"],
      diff: [],
    });
    legacy.journalSegments = {
      old: {
        id: "old",
        from: 1,
        to: 1,
        count: 1,
        records: [
          {
            seq: 1,
            ts: new Date().toISOString(),
            op: "apply",
            scope: "session:old",
            actor: "tool:env_apply",
            result: "ok",
            warnings: [],
            keys: ["OLD"],
            diff: [],
          },
        ],
      },
    };
    const store = new MemoryStateStore(legacy);
    const core = new EnvService(new Context(), config, { store });
    await core.ready();
    const state = await store.load();
    expect(Object.keys(state.scopes)).not.toContain("session:old");
    expect(state.entries["session:old"]).toBeUndefined();
    expect(Object.keys(state.plans)).toEqual(["plan-user"]);
    expect(Object.keys(state.snapshots)).toEqual(["snap-user"]);
    expect(state.journal).toEqual([]);
    expect(state.journalSegments).toEqual({});
  });
});

describe("fresh and legacy scopes", () => {
  it("resolves, lists, plans and applies on a scope without entries or revision", async () => {
    const state = createState();
    state.scopes["profile:ghost"] = {
      id: "profile:ghost",
      kind: "profile",
      label: "ghost",
      parent: "dshGlobal",
    };
    const store = new MemoryStateStore(state);
    const core = new EnvService(new Context(), config, { store });
    expect(await core.revision("profile:ghost")).toBe(0);
    expect(await core.resolve("profile:ghost")).toMatchObject({ revision: 0, values: {} });
    expect(await core.list("profile:ghost")).toMatchObject({ entries: [], total: 0 });
    expect((await core.list("profile:ghost", { prefix: "A" })).truncated).toBe(false);
    expect(await core.ledger("profile:ghost")).toEqual({ managed: {}, order: [] });
    expect(await core.snapshots()).toEqual([]);
    expect(await core.snapshots("profile:ghost")).toEqual([]);

    const plan = await core.planSet("profile:ghost", "A", "1");
    await core.apply(plan.id);
    expect((await core.get("A", "profile:ghost")).value).toBe("1");
    expect((await core.snapshots()).length).toBe(1);
    expect((await core.snapshots("profile:ghost")).length).toBe(1);

    const unset = await core.planUnset("profile:fresh", ["MISSING"]);
    expect(unset.actor).toBe("tool:env_unset");
    expect((await core.apply(unset.id)).applied).toBe(0);

    const batch = await core.planBatch(
      "profile:batch",
      { PATH: joinPath(["C:\\one"]) },
      { managed: { node: "C:\\node" } },
    );
    await core.apply(batch.id);
    expect((await core.ledger("profile:batch")).order).toEqual(["node"]);

    const ops = await core.planOps("profile:ops", [{ op: "set", entry: createEntry("X", "1") }]);
    await core.apply(ops.id);
    expect((await core.rawEntries("profile:ops")).X?.value).toBe("1");
    expect(await core.rawEntries("profile:absent")).toEqual({});
    expect(await core.commitExternal("profile:ext", { Y: "2" })).toBe(1);
    expect(await core.commitExternal("profile:ext", { Y: "3" })).toBe(2);
    expect(await core.fixPath("profile:absent")).toBeUndefined();
    await core.dispose();
  });

  it("rejects every staging path on a read-only scope", async () => {
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    await core.ready();
    const code = { code: "E_SCOPE_NOT_WRITABLE" };
    await expect(core.planSet("sys", "A", "1")).rejects.toMatchObject(code);
    await expect(core.planUnset("sys", ["A"])).rejects.toMatchObject(code);
    await expect(core.planBatch("sys", { A: "1" })).rejects.toMatchObject(code);
    await expect(
      core.planPath("sys", "C:\\bin", { node: "C:\\node" }, ["node"]),
    ).rejects.toMatchObject(code);
    await expect(
      core.planOps("sys", [{ op: "set", entry: createEntry("A", "1") }]),
    ).rejects.toMatchObject(code);
    await expect(core.fixIssues("sys")).rejects.toMatchObject(code);
  });
});

describe("scope data structure invariants", () => {
  it("keeps only one spelling when a Windows key is re-set with different case", async () => {
    if (process.platform !== "win32") return;
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    await core.apply((await core.planSet("user", "Path", "C:\\old")).id);
    await core.apply((await core.planSet("user", "PATH", "C:\\new")).id);
    const listed = await core.list("user");
    expect(listed.entries.map((entry) => entry.key)).toEqual(["PATH"]);
    expect((await core.rawEntries("user")).PATH?.value).toBe("C:\\new");
    expect((await core.diagnose("user")).filter((item) => item.code === "C_amb")).toEqual([]);
  });

  it("filters by prefix case-insensitively on Windows and clamps negative limits", async () => {
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    await core.apply((await core.planBatch("user", { APP_ONE: "1", APP_TWO: "2", OTHER: "3" })).id);
    const upper = await core.list("user", { prefix: "APP_", limit: 1 });
    expect(upper.total).toBe(2);
    expect(upper.entries).toHaveLength(1);
    expect(upper.truncated).toBe(true);
    if (process.platform === "win32") {
      const lower = await core.list("user", { prefix: "app_", limit: 5 });
      expect(lower.total).toBe(2);
    }
    const negative = await core.list("user", { limit: -1 });
    expect(negative.entries).toEqual([]);
    expect(negative.truncated).toBe(true);
  });

  it("includes the active profile in project diagnostics", async () => {
    const core = new EnvService(
      new Context(),
      { ...config, activeProfile: "work" },
      { store: new MemoryStateStore() },
    );
    await core.apply((await core.planSet("profile:work", "FOO", "weak")).id);
    await core.apply((await core.planSet("project:demo", "FOO", "strong")).id);
    const diagnostics = await core.diagnose("project:demo");
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ code: "C_shadow", scope: "project:demo", key: "FOO" }),
    );
  });

  it("drops expired plans from a state document loaded at startup", async () => {
    const state = createState();
    state.plans.stale = {
      id: "stale",
      scope: "user",
      baseRevision: 0,
      createdAt: "2000-01-01T00:00:00.000Z",
      expiresAt: "2000-01-01T00:10:00.000Z",
      ops: [],
      diff: [],
      actor: "test",
    };
    const store = new MemoryStateStore(state);
    const core = new EnvService(new Context(), config, { store });
    await core.ready();
    await expect(core.getPlan("stale")).rejects.toMatchObject({ code: "E_PLAN_EXPIRED" });
    expect((await store.load()).plans.stale).toBeUndefined();
  });

  it("reports update (not add) when a project file key differs only by case on Windows", async () => {
    if (process.platform !== "win32") return;
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-project-case-"));
    temporary.push(dataDir);
    const file = join(dataDir, ".dshenv.toml");
    await writeFile(file, '[project]\nname = "demo"\n[env]\nFOO = "bar"\n');
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    await core.apply((await core.planSet("project:demo", "foo", "old")).id);
    const preview = await core.previewProjectActivation(dataDir);
    expect(preview.set).toContainEqual(expect.objectContaining({ key: "FOO", action: "update" }));
  });
});
