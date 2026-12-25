import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  EnvService,
  FileStateStore,
  MemoryStateStore,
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
