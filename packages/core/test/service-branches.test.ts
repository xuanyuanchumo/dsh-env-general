import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  EnvService,
  FileStateStore,
  MemoryStateStore,
  createEntry,
  createState,
  joinPath,
  splitPath,
  type Config,
  type EnvState,
  type JournalRecord,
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

function record(seq: number, ts: string): JournalRecord {
  return {
    seq,
    ts,
    op: "apply",
    scope: "user",
    actor: "test",
    result: "ok",
    warnings: [],
  };
}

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

describe("plans and journal guards", () => {
  it("drops a staged plan without changing entries", async () => {
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    const plan = await core.planSet("user", "STAGED", "value");
    await expect(core.discardPlan(plan.id)).resolves.toBe(true);
    await expect(core.getPlan(plan.id)).rejects.toBeDefined();
    await expect(core.get("STAGED", "user")).rejects.toBeDefined();
    await expect(core.discardPlan(plan.id)).resolves.toBe(false);
  });

  it("rejects missing and expired plans and removes the expired record", async () => {
    const core = new EnvService(
      new Context(),
      { ...config, planTtlMs: -1 },
      {
        store: new MemoryStateStore(),
      },
    );
    await expect(core.getPlan("missing")).rejects.toMatchObject({ code: "E_PLAN_EXPIRED" });
    await expect(core.apply("missing")).rejects.toMatchObject({ code: "E_PLAN_EXPIRED" });
    const plan = await core.planSet("user", "A", "1");
    await expect(core.apply(plan.id)).rejects.toMatchObject({
      code: "E_PLAN_EXPIRED",
      message: expect.stringContaining("expired"),
    });
    await expect(core.getPlan(plan.id)).rejects.toMatchObject({ code: "E_PLAN_EXPIRED" });
  });

  it("refuses to append when a corrupted journal already ends ahead of seq", async () => {
    const state = createState();
    state.journal = [record(5, new Date(0).toISOString())];
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore(state) });
    await core.ready();
    const plan = await core.planSet("user", "A", "1");
    await expect(core.apply(plan.id)).rejects.toMatchObject({
      code: "E_JOURNAL_GAP",
      message: expect.stringContaining("expected seq 6"),
    });
  });

  it("prunes archived segments by age, skips undated ones and deletes their mirror", async () => {
    const state = createState();
    state.journalSegments = {
      "1-1": {
        id: "1-1",
        from: 1,
        to: 1,
        count: 1,
        file: "journal/1-1.ndjson",
        records: [record(1, "2000-01-01T00:00:00.000Z")],
      },
      "2-2": { id: "2-2", from: 2, to: 2, count: 1, records: [record(2, "")] },
      "3-3": {
        id: "3-3",
        from: 3,
        to: 3,
        count: 1,
        records: [record(3, new Date().toISOString())],
      },
    };
    state.seq = 3;
    const store = new MemoryStateStore(state);
    await store.blobs.put("journal/1-1.ndjson", "old");
    const core = new EnvService(new Context(), { ...config, journalRetentionDays: 1 }, { store });
    await core.ready();
    await core.apply((await core.planSet("user", "A", "1")).id);
    const journal = await core.journal({ limit: 100 });
    expect(journal.records.map((row) => row.seq)).toEqual([4, 3, 2]);
    expect(Object.keys((await store.load()).journalSegments ?? {})).toEqual(["2-2", "3-3"]);
    expect(await store.blobs.get("journal/1-1.ndjson")).toBeUndefined();
    await core.dispose();
  });

  it("flushes queued segment deletes when the store has no blobs", async () => {
    const state = createState();
    state.journalSegments = {
      "1-1": {
        id: "1-1",
        from: 1,
        to: 1,
        count: 1,
        file: "journal/1-1.ndjson",
        records: [record(1, "2000-01-01T00:00:00.000Z")],
      },
    };
    state.seq = 1;
    const saves: EnvState[] = [];
    const core = new EnvService(
      new Context(),
      { ...config, journalRetentionDays: 1 },
      {
        store: {
          load: async () => structuredClone(state),
          save: async (next) => {
            saves.push(structuredClone(next));
          },
        },
      },
    );
    await core.ready();
    await core.apply((await core.planSet("user", "A", "1")).id);
    expect(saves.at(-1)?.journalSegments).toEqual({});
    await core.dispose();
  });

  it("filters archived records by the project scope prefix", async () => {
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    await core.bindProject("demo", "C:\\work\\demo");
    await core.apply((await core.planSet("project:demo", "A", "1")).id);
    const journal = await core.journal({ scope: "project" });
    expect(journal.total).toBe(1);
    expect(journal.records[0]?.scope).toBe("project:demo");
    await core.dispose();
  });
});

describe("project lifecycle edges", () => {
  it("throws for a missing marker and an origin conflict", async () => {
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    const empty = await mkdtemp(join(tmpdir(), "dsh-env-activate-empty-"));
    const first = await mkdtemp(join(tmpdir(), "dsh-env-activate-one-"));
    const second = await mkdtemp(join(tmpdir(), "dsh-env-activate-two-"));
    temporary.push(empty, first, second);
    await expect(core.activateProject(empty)).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await core.bindProject("demo", first);
    await writeFile(join(second, ".dshenv.toml"), '[project]\nname = "demo"\n', "utf8");
    await expect(core.activateProject(second)).rejects.toMatchObject({
      code: "E_STATE_INCONSISTENT",
    });
    expect(await core.deactivateProject()).toBe(false);
    await core.dispose();
  });

  it("plans PATH metadata and skips an empty [env] section", async () => {
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    const project = await mkdtemp(join(tmpdir(), "dsh-env-activate-path-"));
    const blank = await mkdtemp(join(tmpdir(), "dsh-env-activate-blank-"));
    temporary.push(project, blank);
    await writeFile(
      join(project, ".dshenv.toml"),
      '[project]\nname = "pathed"\n[env]\nPATH = "C:/one"\n',
      "utf8",
    );
    const result = await core.activateProject(project, { apply: false, watch: false });
    const pathOp = result.plan?.ops.find((op) => op.op === "set" && op.entry.key === "PATH");
    expect(pathOp).toMatchObject({ entry: { kind: "path", strategy: "replace" } });
    expect(result.applied).toBeUndefined();
    expect((await core.rawEntries("project:pathed")).PATH).toBeUndefined();

    await writeFile(join(blank, ".dshenv.toml"), '[project]\nname = "blank"\n', "utf8");
    const empty = await core.activateProject(blank, { apply: true, watch: false });
    expect(empty.plan).toBeUndefined();
    expect(empty.applied).toBeUndefined();
    expect(empty.active.scope).toBe("project:blank");
    await core.dispose();
  });

  it("recomputes project-managed keys from entries when legacy metadata is absent", async () => {
    const store = new MemoryStateStore();
    const project = await mkdtemp(join(tmpdir(), "dsh-env-preview-legacy-"));
    temporary.push(project);
    await writeFile(
      join(project, ".dshenv.toml"),
      '[project]\nname = "demo"\n[env]\nA = "1"\n',
      "utf8",
    );
    const first = new EnvService(new Context(), config, { store });
    await first.activateProject(project, { apply: true, watch: false });
    await first.apply((await first.planSet("project:demo", "MANUAL", "x")).id);
    const state = await store.load();
    delete state.scopes["project:demo"]?.managed;
    await store.save(state);
    await first.dispose();

    const second = new EnvService(new Context(), config, { store });
    const preview = await second.previewProjectActivation(project);
    expect(preview.managed).toEqual(["A"]);
    expect(preview.manual).toBe(1);
    await second.dispose();
  });

  it("reports an active project whose scope disappeared", async () => {
    const state = createState();
    state.activeProject = {
      scope: "project:ghost",
      file: "C:\\ghost\\.dshenv.toml",
      cwd: "C:\\ghost",
      activatedAt: new Date(0).toISOString(),
    };
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore(state) });
    const current = await core.currentProject();
    expect(current.active?.scope).toBe("project:ghost");
    expect(current.project).toBeUndefined();
    expect(current.file).toBeUndefined();
    await core.dispose();
  });
});

describe("secret views and snapshot blobs", () => {
  it("masks secrets in list/export until reveal is requested", async () => {
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    await core.apply((await core.planSet("user", "TOKEN", "s3cret", { kind: "secret" })).id);
    const masked = await core.list("user");
    expect(masked.entries[0]).toMatchObject({ masked: true, value: "****" });
    const revealed = await core.list("user", { prefix: "TOK", reveal: true });
    expect(revealed.entries[0]).toMatchObject({ masked: false, value: "s3cret" });
    expect((await core.export("user")).redacted).toBe(true);
    expect((await core.export("user", true)).redacted).toBe(false);
    expect((await core.export("user", true)).values.TOKEN).toBe("s3cret");
    await core.dispose();
  });

  it("reuses a content-addressed snapshot with and without a blob backend", async () => {
    const memory = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    await memory.apply((await memory.planSet("user", "A", "1")).id);
    await memory.apply((await memory.planSet("user", "A", "1")).id);
    await memory.apply((await memory.planSet("user", "A", "1")).id);
    expect((await memory.snapshots("user")).length).toBe(2);
    await memory.dispose();

    const inlineState = createState();
    const inline = new EnvService(new Context(), config, {
      store: {
        load: async () => structuredClone(inlineState),
        save: async () => undefined,
      },
    });
    await inline.apply((await inline.planSet("user", "A", "1")).id);
    await inline.apply((await inline.planSet("user", "A", "1")).id);
    await inline.apply((await inline.planSet("user", "A", "1")).id);
    const snapshots = await inline.snapshots("user");
    expect(snapshots.length).toBe(2);
    expect(snapshots.find((row) => row.keyCount === 1)?.entries?.A?.value).toBe("1");
    await inline.dispose();
  });

  it("re-puts a snapshot blob that disappeared from disk", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-reput-"));
    temporary.push(dataDir);
    const core = new EnvService(
      new Context(),
      { ...config, dataDir },
      {
        store: new FileStateStore(dataDir),
      },
    );
    await core.apply((await core.planSet("user", "A", "1")).id);
    await core.apply((await core.planSet("user", "A", "1")).id);
    await rm(join(dataDir, "snapshots"), {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
    await core.apply((await core.planSet("user", "A", "1")).id);
    expect((await readdir(join(dataDir, "snapshots"))).length).toBe(1);
    await core.dispose();
  });

  it("handles snapshots without a blob backend or payload", async () => {
    const state = createState();
    state.snapshots["snap-legacy"] = {
      ref: "snap-legacy",
      scope: "user",
      revision: 0,
      createdAt: new Date(0).toISOString(),
      keyCount: 0,
    };
    const core = new EnvService(new Context(), config, {
      store: {
        load: async () => structuredClone(state),
        save: async () => undefined,
      },
    });
    expect((await core.snapshots("user"))[0]?.entries).toEqual({});
    await expect(core.rollback("snap-legacy")).rejects.toMatchObject({
      code: "E_SNAPSHOT_MISSING",
      message: expect.stringContaining("payload is unavailable"),
    });
    await core.dispose();

    const blobState = createState();
    blobState.snapshots["snap-empty"] = {
      ref: "snap-empty",
      digest: "empty-digest",
      scope: "user",
      revision: 0,
      createdAt: new Date(0).toISOString(),
      keyCount: 0,
      ledger: { managed: {}, order: [] },
    };
    const store = new MemoryStateStore(blobState);
    await store.blobs.put("snapshots/empty-digest.json", "{}");
    const hydrated = new EnvService(new Context(), config, { store });
    expect((await hydrated.snapshots("user"))[0]?.entries).toEqual({});
    const restored = await hydrated.rollback("snap-empty");
    expect(restored.applied).toBe(0);
    expect((await hydrated.resolve("user")).values).toEqual({});
    await hydrated.dispose();
  });
});

describe("PATH repair and machine opt-in", () => {
  it("drops dangling ledger entries and PATH segments below a missing root", async () => {
    const missing = join(tmpdir(), `dsh-env-missing-${process.pid}-${Date.now()}`);
    const keep = await mkdtemp(join(tmpdir(), "dsh-env-keep-"));
    temporary.push(keep);
    const value = joinPath([missing, join(missing, "bin"), join(missing, "lib"), keep]);
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    const seed = await core.planBatch(
      "user",
      { PATH: value },
      { managed: { ghost: missing }, order: ["ghost"] },
    );
    await core.apply(seed.id);
    const repair = await core.fixIssues("user");
    expect(repair.actions).toEqual(
      expect.arrayContaining([
        expect.stringContaining("drop dangling PATH ledger entry"),
        expect.stringContaining("remove dangling PATH segment"),
      ]),
    );
    await core.apply(repair.plan!.id);
    expect((await core.ledger("user")).managed.ghost).toBeUndefined();
    expect(splitPath((await core.get("PATH", "user")).value ?? "")).toEqual([keep]);
    await core.dispose();
  });

  it("keeps a clean PATH untouched and ignores repeated machine opt-ins", async () => {
    const root = await mkdtemp(join(tmpdir(), "dsh-env-clean-path-"));
    temporary.push(root);
    const a = join(root, "a");
    const b = join(root, "b");
    await mkdir(a);
    await mkdir(b);
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    await core.apply(
      (
        await core.planSet("user", "PATH", joinPath([a, b]), {
          kind: "path",
        })
      ).id,
    );
    expect(await core.fixPath("user")).toBeUndefined();
    await core.setMachineWriteEnabled(true);
    const revision = await core.revision("sys");
    await core.setMachineWriteEnabled(true);
    expect(await core.revision("sys")).toBe(revision);
    await core.dispose();

    const state = createState();
    delete state.revisions.sys;
    const legacy = new EnvService(new Context(), config, { store: new MemoryStateStore(state) });
    await legacy.setMachineWriteEnabled(true);
    expect(await legacy.revision("sys")).toBe(1);
    await legacy.dispose();
  });
});
