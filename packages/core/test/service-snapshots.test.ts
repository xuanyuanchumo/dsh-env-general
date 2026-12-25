import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
import type { Config } from "../src/index.js";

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
