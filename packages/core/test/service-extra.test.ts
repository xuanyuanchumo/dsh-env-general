import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  EnvService,
  FileStateStore,
  MemoryStateStore,
  createState,
  mountProjectAutoActivation,
} from "../src/index.js";
import type { Config } from "../src/index.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const config: Config = {
  storageBackend: "json",
  defaultProjectFile: ".dshenv.toml",
  planTtlMs: 600_000,
  maxSnapshots: 5,
  journalLimit: 100,
};

function service(): EnvService {
  const ctx = new Context();
  return new EnvService(ctx, config, { store: new MemoryStateStore() });
}

describe("service accessors", () => {
  it("filters by prefix, caps the limit and marks truncation", async () => {
    const core = service();
    for (const key of ["APP_A", "APP_B", "APP_C", "DB_URL"]) {
      await core.apply((await core.planSet("project", key, key.toLowerCase())).id);
    }
    const page = await core.list("project", { prefix: "app_", limit: 2 });
    expect(page.entries.map((entry) => entry.key)).toEqual(["APP_A", "APP_B"]);
    expect(page.total).toBe(3);
    expect(page.truncated).toBe(true);
    expect(page.revision).toBe(4);
    expect((await core.list("project", { prefix: "app_", limit: 10 })).truncated).toBe(false);
  });

  it("throws for a missing key and resolves a plain map", async () => {
    const core = service();
    await core.apply((await core.planSet("project", "FOO", "bar")).id);
    await expect(core.get("MISSING", "project")).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    expect(await core.resolvedMap("project")).toEqual({ FOO: "bar" });
    expect((await core.rawEntries("project")).FOO?.value).toBe("bar");
  });

  it("commits an external provider snapshot as a new revision", async () => {
    const core = service();
    await core.apply((await core.planSet("user", "OLD", "1")).id);
    const revision = await core.commitExternal("user", { NEW: "2" });
    expect(revision).toBe(2);
    const rows = await core.list("user");
    expect(rows.entries.map((entry) => entry.key)).toEqual(["NEW"]);
  });

  it("builds a PATH plan and merges the runtime ledger", async () => {
    const core = service();
    const first = await core.planPath("project", "C:\\one\\bin;C:\\keep", { node: "C:\\one" }, [
      "node",
    ]);
    await core.apply(first.id);
    expect((await core.ledger("project")).managed).toEqual({ node: "C:\\one" });
    const second = await core.planPath("project", "C:\\two\\bin;C:\\keep", { python: "C:\\two" }, [
      "python",
    ]);
    expect(second.diff.find((row) => row.key === "PATH")?.action).toBe("update");
    await core.apply(second.id);
    const ledger = await core.ledger("project");
    expect(ledger.managed).toEqual({ node: "C:\\one", python: "C:\\two" });
    expect(ledger.order).toEqual(["node", "python"]);
  });

  it("filters the journal by op and scope and clamps the limit", async () => {
    const core = service();
    await core.apply((await core.planSet("project", "A", "1")).id);
    await core.apply((await core.planSet("user", "B", "2")).id);
    const snapshot = (await core.snapshots("project"))[0]!;
    await core.rollback(snapshot.ref);
    const applies = await core.journal({ op: "apply", limit: 1 });
    expect(applies.records).toHaveLength(1);
    expect(applies.records[0]?.op).toBe("apply");
    expect(applies.total).toBeGreaterThan(0);
    expect(applies.summary.byOp.rollback).toBe(1);
    expect(await core.journal({ limit: 0 })).toMatchObject({ records: expect.any(Array) });
    expect(await core.journal({ scope: "user" })).toMatchObject({
      records: [expect.objectContaining({ scope: "user" })],
    });
  });

  it("archives journal records outside the live window", async () => {
    const store = new MemoryStateStore();
    const core = new EnvService(new Context(), { ...config, journalLimit: 2 }, { store });
    for (const key of ["A", "B", "C"]) {
      await core.apply((await core.planSet("project", key, key)).id);
    }
    const journal = await core.journal({ limit: 500 });
    expect(journal.total).toBe(3);
    expect(journal.records.map((row) => row.seq)).toEqual([3, 2, 1]);
    expect(journal.summary.byOp.apply).toBe(3);
    const state = await store.load();
    expect(state.journal).toHaveLength(2);
    expect(Object.values(state.journalSegments ?? {})).toHaveLength(1);
    expect(Object.values(state.journalSegments ?? {})[0]?.records).toHaveLength(1);
    await core.dispose();
  });

  it("rejects a persisted journal with a sequence gap", async () => {
    const state = createState();
    state.journal = [
      {
        seq: 1,
        ts: new Date(0).toISOString(),
        op: "apply",
        scope: "project",
        actor: "test",
        result: "ok",
        warnings: [],
      },
      {
        seq: 3,
        ts: new Date(0).toISOString(),
        op: "apply",
        scope: "project",
        actor: "test",
        result: "ok",
        warnings: [],
      },
    ];
    state.seq = 3;
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore(state) });
    await expect(core.ready()).rejects.toMatchObject({ code: "E_JOURNAL_GAP" });
    await core.dispose();
  });

  it("closes the store on dispose", async () => {
    const close = vi.fn(async () => undefined);
    const ctx = new Context();
    const core = new EnvService(ctx, config, {
      store: {
        load: async () => createState(),
        save: async () => undefined,
        close,
      },
    });
    await core.dispose();
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe("file-backed snapshots and journal", () => {
  it("stores snapshot payloads in content-addressed files and keeps state metadata small", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-snap-"));
    temporary.push(dataDir);
    const core = new EnvService(
      new Context(),
      { ...config, dataDir, maxSnapshots: 2 },
      { store: new FileStateStore(dataDir) },
    );
    for (const value of ["one", "two", "three", "four"]) {
      await core.apply((await core.planSet("project", "FOO", value)).id);
    }
    const state = JSON.parse(await readFile(join(dataDir, "state.json"), "utf8")) as {
      snapshots: Record<string, { entries?: unknown; keyCount?: number; digest?: string }>;
    };
    const rows = Object.values(state.snapshots);
    expect(rows.length).toBe(2);
    expect(rows.every((row) => row.entries === undefined && row.keyCount === 1)).toBe(true);
    expect((await readdir(join(dataDir, "snapshots"))).length).toBe(2);

    const snapshots = await core.snapshots("project");
    expect(snapshots[0]?.entries?.FOO?.value).toBe("three");
    const restored = await core.rollback(snapshots[0]!.ref);
    expect(restored.revision).toBe(5);
    expect((await core.get("FOO", "project")).value).toBe("three");
    await core.dispose();
  });

  it("mirrors journal segments to ndjson and prunes beyond the segment window", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-journal-"));
    temporary.push(dataDir);
    const core = new EnvService(
      new Context(),
      {
        ...config,
        dataDir,
        journalLimit: 1,
        journalMaxSegments: 2,
        journalRetentionDays: 0,
      },
      { store: new FileStateStore(dataDir) },
    );
    for (const key of ["A", "B", "C", "D"]) {
      await core.apply((await core.planSet("project", key, key)).id);
    }
    const state = JSON.parse(await readFile(join(dataDir, "state.json"), "utf8")) as {
      journalSegments: Record<string, { file?: string; records?: unknown[] }>;
    };
    expect(Object.values(state.journalSegments).length).toBe(2);
    const files = await readdir(join(dataDir, "journal"));
    expect(files.length).toBe(2);
    expect(Object.values(state.journalSegments).every((row) => row.file)).toBe(true);
    const journal = await core.journal({ limit: 100 });
    expect(journal.total).toBe(3);
    expect(journal.records.map((row) => row.seq).sort()).toEqual([2, 3, 4]);
    await core.dispose();
  });
});

describe("snapshot payload fallbacks", () => {
  it("keeps entries inline when the store has no blob backend", async () => {
    const core = new EnvService(new Context(), config, {
      store: {
        load: async () => createState(),
        save: async () => undefined,
      },
    });
    await core.apply((await core.planSet("project", "FOO", "one")).id);
    await core.apply((await core.planSet("project", "FOO", "two")).id);
    const snapshots = await core.snapshots("project");
    const one = snapshots.find((row) => row.keyCount === 1);
    expect(one?.entries).toBeDefined();
    expect(one?.keyCount).toBe(1);
    await core.dispose();
  });

  it("reports a missing blob when rolling back", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-missing-"));
    temporary.push(dataDir);
    const store = new FileStateStore(dataDir);
    const core = new EnvService(new Context(), { ...config, dataDir }, { store });
    await core.apply((await core.planSet("project", "FOO", "one")).id);
    const snapshot = (await core.snapshots("project"))[0]!;
    await rm(join(dataDir, "snapshots"), { recursive: true, force: true });
    const list = await core.snapshots("project");
    expect(list[0]?.entries).toEqual({});
    await expect(core.rollback(snapshot.ref)).rejects.toMatchObject({ code: "E_SNAPSHOT_MISSING" });
    await core.dispose();
  });

  it("ignores snapshot GC failures", async () => {
    const blobs = {
      put: vi.fn(async () => undefined),
      get: vi.fn(async () => undefined),
      delete: vi.fn(async () => undefined),
      list: vi.fn(async () => {
        throw new Error("listing failed");
      }),
    };
    const core = new EnvService(new Context(), config, {
      store: { load: async () => createState(), save: async () => undefined, blobs },
    });
    await core.apply((await core.planSet("project", "FOO", "one")).id);
    expect((await core.snapshots("project")).length).toBe(1);
    await core.dispose();
  });
});

describe("project activation preview", () => {
  it("reports a missing marker without changing state", async () => {
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    const empty = await mkdtemp(join(tmpdir(), "dsh-env-preview-empty-"));
    temporary.push(empty);
    const preview = await core.previewProjectActivation(empty);
    expect(preview).toMatchObject({
      found: false,
      bound: false,
      active: false,
      set: [],
      unset: [],
      manual: 0,
    });
    expect(await core.projects()).toEqual([]);
    expect((await core.currentProject()).active).toBeUndefined();
    await core.dispose();
  });

  it("reports adds, updates and stale removals without binding", async () => {
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    const project = await mkdtemp(join(tmpdir(), "dsh-env-preview-"));
    temporary.push(project);
    const marker = join(project, ".dshenv.toml");
    await writeFile(marker, '[project]\nname = "demo"\n[env]\nA = "1"\nB = "2"\n', "utf8");

    const first = await core.previewProjectActivation(project);
    expect(first).toMatchObject({
      found: true,
      bound: false,
      active: false,
      scope: "project:demo",
    });
    expect(first.set).toEqual([
      { key: "A", value: "1", action: "add" },
      { key: "B", value: "2", action: "add" },
    ]);
    expect(await core.projects()).toEqual([]);

    await core.activateProject(project, { apply: true, watch: false });
    await core.apply((await core.planSet("project:demo", "MANUAL", "x")).id);
    await core.apply((await core.planSet("project:demo", "C", "manual")).id);
    await writeFile(marker, '[project]\nname = "demo"\n[env]\nA = "3"\nC = "4"\n', "utf8");

    const second = await core.previewProjectActivation(project);
    expect(second).toMatchObject({ bound: true, active: true, unset: ["B"], manual: 1 });
    expect(second.set).toEqual([
      { key: "A", value: "3", action: "update" },
      { key: "C", value: "4", action: "update" },
    ]);
    const before = await core.resolve("project:demo");
    expect(before.values.A?.value).toBe("1");
    expect(before.values.B?.value).toBe("2");
    expect(before.values.C?.value).toBe("manual");
    await core.dispose();
  });

  it("reports an origin conflict instead of throwing", async () => {
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    const first = await mkdtemp(join(tmpdir(), "dsh-env-preview-one-"));
    const second = await mkdtemp(join(tmpdir(), "dsh-env-preview-two-"));
    temporary.push(first, second);
    for (const directory of [first, second]) {
      await writeFile(join(directory, ".dshenv.toml"), '[project]\nname = "demo"\n', "utf8");
    }
    await core.bindProject("demo", first, []);
    const preview = await core.previewProjectActivation(second);
    expect(preview.bound).toBe(true);
    expect(preview.conflict).toContain("already bound");
    await core.dispose();
  });
});

describe("project directory sync", () => {
  it("returns none without a marker and activates one when present", async () => {
    const service = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    const empty = await mkdtemp(join(tmpdir(), "dsh-env-empty-"));
    const project = await mkdtemp(join(tmpdir(), "dsh-env-project-"));
    temporary.push(empty, project);
    expect((await service.syncProjectDirectory(empty)).action).toBe("none");
    await writeFile(
      join(project, ".dshenv.toml"),
      '[project]\nname = "demo"\n\n[env]\nDEMO = "one"\n',
      "utf8",
    );
    const activated = await service.syncProjectDirectory(project);
    expect(activated.action).toBe("activated");
    expect(activated.active?.scope).toBe("project:demo");
    expect((await service.resolve("project:demo")).values.DEMO?.value).toBe("one");
    expect((await service.syncProjectDirectory(project)).action).toBe("unchanged");
    expect((await service.syncProjectDirectory(empty)).action).toBe("deactivated");
    expect((await service.currentProject()).active).toBeUndefined();
    expect((await service.resolve("project:demo")).values.DEMO?.value).toBe("one");
    await service.dispose();
  });

  it("mounts an agent/pre-step bridge that de-duplicates and survives failures", async () => {
    const sync = vi.fn(async () => ({ action: "none" as const, cwd: "" }));
    const warn = vi.fn();
    let listener: ((payload: unknown, next: () => unknown) => unknown) | undefined;
    const directory = {
      get: vi.fn(() => {
        return "/work";
      }),
    };
    const ctx = {
      get: (name: string) => (name === "workingDirectory" ? directory : undefined),
      on: (name: string, fn: (payload: unknown, next: () => unknown) => unknown) => {
        if (name === "agent/pre-step") listener = fn;
      },
      logger: { warn },
    } as unknown as Context;
    expect(
      mountProjectAutoActivation(ctx, { syncProjectDirectory: sync } as unknown as EnvService),
    ).toBe(true);
    const session = {};
    const next = vi.fn(() => ({ kind: "enter" }));
    await listener!({ agent: { session } }, next);
    expect(sync).toHaveBeenCalledWith("/work");
    await listener!({ agent: { session } }, next);
    expect(sync).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(2);
    directory.get.mockImplementationOnce(() => {
      throw new Error("read failed");
    });
    await listener!({ agent: { session: {} } }, next);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("working directory read failed"));
    sync.mockRejectedValueOnce(new Error("sync failed"));
    await listener!({ agent: { session: {} } }, next);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("auto activation failed"));
    expect(next).toHaveBeenCalled();
    expect(
      mountProjectAutoActivation(ctx, { syncProjectDirectory: sync } as unknown as EnvService, {
        enabled: false,
      }),
    ).toBe(false);
  });
});
