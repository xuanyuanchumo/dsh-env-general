import { describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore, createState } from "../src/index.js";
import type { Config } from "../src/index.js";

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
