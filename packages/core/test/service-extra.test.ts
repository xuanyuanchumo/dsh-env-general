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
  currentSession,
  mountProjectAutoActivation,
} from "../src/index.js";
import type { Config, EnvState } from "../src/index.js";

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

function service(): EnvService {
  const ctx = new Context();
  return new EnvService(ctx, config, { store: new MemoryStateStore() });
}

describe("service accessors", () => {
  it("exposes a fresh host capability report without caching a stale probe", () => {
    const core = service();
    const first = core.hostContract();
    expect(first.capabilities.map((row) => row.id)).toContain("cordis");
    expect(first.missing).toEqual([]);
    expect(first.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
    // The method re-probes: a host that gains a service after mount is visible.
    (core as unknown as { ctx: { get: (name: string) => unknown } }).ctx.get = (name: string) =>
      name === "settings" ? { configure: () => {} } : undefined;
    expect(core.hostContract().degraded).not.toContain("settings");
  });

  it("filters by prefix, caps the limit and marks truncation", async () => {
    const core = service();
    for (const key of ["APP_A", "APP_B", "APP_C", "DB_URL"]) {
      await core.apply((await core.planSet("project", key, key.toLowerCase())).id);
    }
    const page = await core.list("project", { prefix: "APP_", limit: 2 });
    expect(page.entries.map((entry) => entry.key)).toEqual(["APP_A", "APP_B"]);
    expect(page.total).toBe(3);
    expect(page.truncated).toBe(true);
    expect(page.revision).toBe(4);
    expect((await core.list("project", { prefix: "APP_", limit: 10 })).truncated).toBe(false);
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

  it("counts a scope without building a sorted page", async () => {
    const core = service();
    await core.apply((await core.planSet("user", "A", "1")).id);
    await core.apply((await core.planSet("user", "B", "2")).id);
    await expect(core.count("user")).resolves.toEqual({
      scope: "user",
      revision: 2,
      total: 2,
    });
    await expect(core.count("dshGlobal")).resolves.toEqual({
      scope: "dshGlobal",
      revision: 0,
      total: 0,
    });
  });

  it("runs panel work directly when the request has no session id", async () => {
    const core = service();
    await expect(core.runInSession(undefined, () => 7)).resolves.toBe(7);
  });

  it("reports an unknown watch root without closing another watcher", async () => {
    const core = service();
    expect(await core.unwatchProject(join(tmpdir(), "dsh-env-not-watched"))).toEqual({
      cwd: join(tmpdir(), "dsh-env-not-watched"),
      watching: false,
      removed: false,
    });
  });

  it("commits an external provider snapshot as a new revision", async () => {
    const core = service();
    await core.apply((await core.planSet("user", "OLD", "1")).id);
    const revision = await core.commitExternal("user", { NEW: "2" });
    expect(revision).toBe(2);
    const rows = await core.list("user");
    expect(rows.entries.map((entry) => entry.key)).toEqual(["NEW"]);
  });

  it("merges an external provider update without dropping unlisted keys", async () => {
    const core = service();
    await core.apply((await core.planSet("user", "KEEP", "1")).id);
    await core.apply((await core.planSet("user", "CHANGE", "1")).id);
    const revision = await core.commitExternal("user", { CHANGE: "2" }, { mode: "merge" });
    expect(revision).toBe(3);
    const rows = await core.list("user");
    expect(rows.entries.map((entry) => [entry.key, entry.value])).toEqual([
      ["CHANGE", "2"],
      ["KEEP", "1"],
    ]);
  });

  it("keeps one case-insensitive key for an external snapshot on Windows", async () => {
    const core = service();
    await core.commitExternal("user", { FOO: "1", foo: "2" });
    const raw = await core.rawEntries("user");
    if (process.platform === "win32") {
      expect(Object.keys(raw)).toEqual(["FOO"]);
      expect(raw.FOO?.value).toBe("2");
    } else {
      expect(raw.FOO?.value).toBe("1");
      expect(raw.foo?.value).toBe("2");
    }
  });

  it("restores memory and the journal when an external commit cannot persist", async () => {
    const inner = new MemoryStateStore();
    let fail = false;
    const store = {
      load: () => inner.load(),
      save: async (state: EnvState) => {
        if (fail) throw new Error("disk full");
        await inner.save(state);
      },
      blobs: inner.blobs,
    };
    const core = new EnvService(new Context(), config, { store });
    await core.apply((await core.planSet("user", "A", "1")).id);
    fail = true;
    await expect(core.commitExternal("user", { A: "2" })).rejects.toThrow("disk full");
    expect((await core.get("A", "user")).value).toBe("1");
    expect(await core.revision("user")).toBe(1);
    expect((await core.journal()).records.filter((row) => row.op === "external")).toHaveLength(0);
    fail = false;
    expect(await core.commitExternal("user", { A: "2" })).toBe(2);
    expect((await core.get("A", "user")).value).toBe("2");
  });

  it("rejects an unknown external commit mode", async () => {
    const core = service();
    await expect(
      core.commitExternal("user", { A: "1" }, { mode: "append" as never }),
    ).rejects.toThrow("unknown external commit mode");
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

  it("pages the journal newest-first and returns the complete trail on demand", async () => {
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    for (const key of ["A", "B", "C", "D", "E"]) {
      await core.apply((await core.planSet("project", key, key)).id);
    }
    const first = await core.journal({ limit: 2 });
    expect(first).toMatchObject({ total: 5, offset: 0 });
    expect(first.records.map((row) => row.seq)).toEqual([5, 4]);
    const second = await core.journal({ limit: 2, offset: 2 });
    expect(second.records.map((row) => row.seq)).toEqual([3, 2]);
    const third = await core.journal({ limit: 2, offset: 4 });
    expect(third.records.map((row) => row.seq)).toEqual([1]);
    expect((await core.journal({ limit: 2, offset: 99 })).records).toEqual([]);
    const all = await core.journal({ all: true });
    expect(all.records.map((row) => row.seq)).toEqual([5, 4, 3, 2, 1]);
    expect(all).toMatchObject({ total: 5, limit: 5 });
    await core.dispose();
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

  it("keeps the rollback target while creating a compensation snapshot", async () => {
    const core = new EnvService(
      new Context(),
      { ...config, maxSnapshots: 2 },
      {
        store: new MemoryStateStore(),
      },
    );
    for (const value of ["one", "two", "three"]) {
      await core.apply((await core.planSet("project", "FOO", value)).id);
    }
    const target = (await core.snapshots("project")).find(
      (snapshot) => snapshot.entries?.FOO?.value === "one",
    );
    expect(target).toBeDefined();
    await core.rollback(target!.ref);
    const after = await core.snapshots("project");
    expect(after.some((snapshot) => snapshot.ref === target!.ref)).toBe(true);
    expect(after.find((snapshot) => snapshot.ref === target!.ref)?.entries?.FOO?.value).toBe("one");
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
    await rm(join(dataDir, "snapshots"), {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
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

  it("serializes cwd changes for one session", async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sync = vi.fn(async (cwd: string) => {
      if (cwd === "/a") await gate;
      order.push(cwd);
      return { action: "none" as const, cwd };
    });
    let current = "/a";
    let listener: ((payload: unknown, next: () => unknown) => unknown) | undefined;
    const ctx = {
      get: (name: string) => (name === "workingDirectory" ? { get: () => current } : undefined),
      on: (name: string, fn: (payload: unknown, next: () => unknown) => unknown) => {
        if (name === "agent/pre-step") listener = fn;
      },
      logger: { warn: vi.fn() },
    } as unknown as Context;
    expect(
      mountProjectAutoActivation(ctx, { syncProjectDirectory: sync } as unknown as EnvService),
    ).toBe(true);

    const session = {};
    const next = vi.fn(() => undefined);
    const first = listener!({ agent: { session } }, next);
    current = "/b";
    const second = listener!({ agent: { session } }, next);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(order).toEqual([]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["/a", "/b"]);
  });

  it("mounts an agent/pre-step bridge that de-duplicates and survives failures", async () => {
    let seen: object | undefined;
    const sync = vi.fn(async () => {
      seen = currentSession();
      return { action: "none" as const, cwd: "" };
    });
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
    expect(seen).toBe(session);
    await listener!({ agent: { session } }, next);
    expect(sync).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(2);
    directory.get.mockImplementationOnce(() => {
      throw new Error("read failed");
    });
    await listener!({ agent: { session: {} } }, next);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("working directory read failed"));
    sync.mockRejectedValueOnce(new Error("sync failed"));
    const flaky = {};
    await listener!({ agent: { session: flaky } }, next);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("auto activation failed"));
    // A failed sync is not cached; the next pre-step retries the same cwd.
    await listener!({ agent: { session: flaky } }, next);
    expect(sync).toHaveBeenCalledTimes(3);
    expect(next).toHaveBeenCalled();
    expect(
      mountProjectAutoActivation(ctx, { syncProjectDirectory: sync } as unknown as EnvService, {
        enabled: false,
      }),
    ).toBe(false);
  });

  it("writes a shared change marker after a durable apply", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-marker-"));
    temporary.push(dataDir);
    const core = new EnvService(
      new Context(),
      { ...config, dataDir },
      { now: () => new Date("2026-01-02T03:04:05.000Z") },
    );
    const plan = await core.planSet("project", "MARK", "1");
    await core.apply(plan.id);
    const marker = JSON.parse(await readFile(join(dataDir, ".dsh-env-change.json"), "utf8")) as {
      seq?: number;
      at?: string;
    };
    expect(marker).toEqual({ seq: 1, at: "2026-01-02T03:04:05.000Z" });
  });
});
