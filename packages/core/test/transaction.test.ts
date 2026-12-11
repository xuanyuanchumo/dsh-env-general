import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  EnvService,
  MemoryStateStore,
  type Config,
  type EnvState,
  type StateStore,
} from "../src/index.js";

const config: Config = {
  storageBackend: "json",
  defaultProjectFile: ".dshenv.toml",
  planTtlMs: 600_000,
  maxSnapshots: 10,
  journalLimit: 100,
};

function service(store: StateStore = new MemoryStateStore()): EnvService {
  return new EnvService(new Context(), config, { store });
}

describe("commit serialization", () => {
  it("applies one plan exactly once when two callers race", async () => {
    const core = service();
    const plan = await core.planSet("project", "A", "1");
    const results = await Promise.allSettled([core.apply(plan.id), core.apply(plan.id)]);
    expect(results.filter((row) => row.status === "fulfilled")).toHaveLength(1);
    expect(results.find((row) => row.status === "rejected")).toMatchObject({
      reason: { code: "E_PLAN_EXPIRED" },
    });
    expect(await core.revision("project")).toBe(1);
    expect((await core.journal()).records).toHaveLength(1);
    expect((await core.list("project")).entries).toHaveLength(1);
    expect((await core.snapshots("project")).length).toBeLessThanOrEqual(1);
  });

  it("restores memory and keeps the plan when the document cannot be saved", async () => {
    const inner = new MemoryStateStore();
    let failNext = false;
    const store: StateStore = {
      load: () => inner.load(),
      save: async (state: EnvState) => {
        if (failNext) {
          failNext = false;
          throw new Error("disk full");
        }
        await inner.save(state);
      },
      blobs: inner.blobs,
    };
    const core = service(store);
    const plan = await core.planSet("project", "A", "1");
    failNext = true;
    await expect(core.apply(plan.id)).rejects.toThrow("disk full");
    expect(await core.revision("project")).toBe(0);
    expect((await core.list("project")).entries).toHaveLength(0);
    expect((await core.journal()).records).toHaveLength(0);
    // The same plan is still valid after the failed write.
    await expect(core.apply(plan.id)).resolves.toMatchObject({ revision: 1 });
    expect((await core.list("project")).entries[0]?.value).toBe("1");
  });

  it("restores memory when a rollback cannot be saved", async () => {
    const inner = new MemoryStateStore();
    let failNext = false;
    const store: StateStore = {
      load: () => inner.load(),
      save: async (state: EnvState) => {
        if (failNext) {
          failNext = false;
          throw new Error("disk full");
        }
        await inner.save(state);
      },
      blobs: inner.blobs,
    };
    const core = service(store);
    await core.apply((await core.planSet("project", "A", "1")).id);
    const second = await core.apply((await core.planSet("project", "A", "2")).id);
    failNext = true;
    await expect(core.rollback(second.snapshotRef!)).rejects.toThrow("disk full");
    expect((await core.get("A", "project")).value).toBe("2");
    await expect(core.rollback(second.snapshotRef!)).resolves.toMatchObject({
      revision: 3,
    });
    expect((await core.get("A", "project")).value).toBe("1");
  });

  it("does not persist a pending session plan", async () => {
    const store = new MemoryStateStore();
    const core = service(store);
    await core.planSet("session:s1", "PENDING", "1");
    expect(Object.keys((await store.load()).plans)).toHaveLength(0);
  });
});

describe("rollback compensation", () => {
  it("captures the replaced state so a rollback can be undone", async () => {
    const core = service();
    await core.apply((await core.planSet("project", "A", "1")).id);
    const second = await core.apply((await core.planSet("project", "A", "2")).id);
    const back = await core.rollback(second.snapshotRef!);
    expect(back.snapshotRef).toBeTruthy();
    expect((await core.get("A", "project")).value).toBe("1");

    const undo = await core.rollback(back.snapshotRef!);
    expect(undo.revision).toBe(back.revision + 1);
    expect((await core.get("A", "project")).value).toBe("2");
  });
});

describe("external provider commits", () => {
  it("keeps layer metadata and writes one audit record", async () => {
    const core = service();
    await core.apply(
      (
        await core.planSet("user", "PATH", "C:\\a", {
          kind: "path",
          strategy: "prepend",
          priority: 3,
        })
      ).id,
    );
    const revision = await core.commitExternal("user", { PATH: "C:\\a;C:\\b" });
    expect(revision).toBe(2);
    const raw = await core.rawEntries("user");
    expect(raw.PATH).toMatchObject({
      kind: "path",
      strategy: "prepend",
      priority: 3,
      value: "C:\\a;C:\\b",
      updatedBy: "provider",
    });
    const journal = await core.journal();
    const external = journal.records.filter((record) => record.op === "external");
    expect(external).toHaveLength(1);
    expect(external[0]).toMatchObject({ scope: "user", actor: "provider" });
    expect(external[0]?.before).toMatch(/^snap-/u);
  });

  it("rejects a read-only scope and still allows an explicit rollback", async () => {
    const core = service();
    await expect(core.commitExternal("sys", { PATH: "C:\\x" })).rejects.toMatchObject({
      code: "E_SCOPE_NOT_WRITABLE",
    });
    const plan = await core.planSet("user", "A", "1");
    await core.apply(plan.id);
    await core.commitExternal("user", { A: "2" });
    const guard = (await core.snapshots("user")).find((row) => row.reason === "external");
    expect(guard).toBeTruthy();
    await core.rollback(guard!.ref);
    expect((await core.get("A", "user")).value).toBe("1");
  });

  it("keeps vault references when an external provider exposes plaintext", async () => {
    const core = service();
    await core.apply(
      (
        await core.planSet("user", "TOKEN", "vault:ref-1", {
          kind: "ref",
        })
      ).id,
    );
    await core.commitExternal("user", { TOKEN: "plaintext-secret" });
    const raw = await core.rawEntries("user");
    expect(raw.TOKEN).toMatchObject({ kind: "ref", value: "vault:ref-1" });
    const external = (await core.journal()).records.find((record) => record.op === "external");
    expect(external?.warnings).toEqual([
      "kept vault reference for TOKEN; external plaintext ignored",
    ]);
  });

  it("serializes concurrent external commits", async () => {
    const core = service();
    const revisions = await Promise.all([
      core.commitExternal("user", { A: "1" }),
      core.commitExternal("user", { B: "2" }),
    ]);
    expect([...revisions].sort()).toEqual([1, 2]);
    const external = (await core.journal()).records.filter((record) => record.op === "external");
    expect(external).toHaveLength(2);
    expect(new Set(external.map((record) => record.seq)).size).toBe(2);
    expect((await core.rawEntries("user")).B?.value).toBe("2");
  });

  it("keeps a failed expired-plan cleanup retryable", async () => {
    const inner = new MemoryStateStore();
    let failNext = false;
    const store: StateStore = {
      load: () => inner.load(),
      save: async (state: EnvState) => {
        if (failNext) {
          failNext = false;
          throw new Error("disk full");
        }
        await inner.save(state);
      },
      blobs: inner.blobs,
    };
    const core = new EnvService(new Context(), { ...config, planTtlMs: -1 }, { store });
    const plan = await core.planSet("user", "A", "1");
    failNext = true;
    await expect(core.apply(plan.id)).rejects.toMatchObject({
      code: "E_STATE_INCONSISTENT",
    });
    expect((await core.getPlan(plan.id)).id).toBe(plan.id);
    expect((await inner.load()).plans[plan.id]?.id).toBe(plan.id);
  });
});
