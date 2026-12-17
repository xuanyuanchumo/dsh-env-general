import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "../src/index.js";
import type { Config } from "../src/index.js";

const config: Config = {
  storageBackend: "json",
  defaultProjectFile: ".dshenv.toml",
  planTtlMs: 600_000,
  maxSnapshots: 5,
  journalLimit: 500,
};

function service(store = new MemoryStateStore()): EnvService {
  return new EnvService(new Context(), config, { store });
}

async function seedSecret(core: EnvService, scope = "user"): Promise<void> {
  await core.apply((await core.planSet(scope, "API_TOKEN", "s3cret-value", { kind: "secret" })).id);
}

describe("reveal audit", () => {
  it("records key names and never the clear-text value or a revision bump", async () => {
    const core = service();
    await seedSecret(core);
    const before = await core.revision("user");
    const result = await core.recordReveal(
      "user",
      ["API_TOKEN", "API_TOKEN", "  "],
      "tool:env_get",
    );
    expect(result).toMatchObject({ recorded: true, keys: ["API_TOKEN"] });
    expect(await core.revision("user")).toBe(before);
    const journal = await core.journal({ op: "reveal" });
    expect(journal.records).toHaveLength(1);
    expect(journal.records[0]).toMatchObject({
      op: "reveal",
      scope: "user",
      actor: "tool:env_get",
      result: "ok",
      keys: ["API_TOKEN"],
    });
    expect(JSON.stringify(journal.records[0])).not.toContain("s3cret-value");
  });

  it("sorts several keys once and keeps the newest record first", async () => {
    const core = service();
    await seedSecret(core);
    await core.recordReveal("user", ["B_KEY", "A_KEY"], "tool:env_list");
    await core.recordReveal("user", ["C_KEY"], "tool:env_export");
    const journal = await core.journal({ op: "reveal", limit: 10 });
    expect(journal.records.map((row) => row.keys)).toEqual([["C_KEY"], ["A_KEY", "B_KEY"]]);
    expect(journal.summary.byOp.reveal).toBe(2);
  });

  it("does not journal session scopes or empty key lists", async () => {
    const core = service();
    expect(await core.recordReveal("user", [], "tool:env_get")).toMatchObject({
      recorded: false,
      keys: [],
      reason: "no-keys",
    });
    expect(await core.recordReveal("session", ["TOKEN"], "tool:env_get")).toMatchObject({
      recorded: false,
      reason: "session",
    });
    expect((await core.journal({ op: "reveal" })).records).toHaveLength(0);
  });

  it("reports a failed durability write but keeps the row for the next save", async () => {
    let fail = false;
    const store = new MemoryStateStore();
    const save = store.save.bind(store);
    store.save = async (state) => {
      if (fail) throw new Error("disk full");
      return save(state);
    };
    const core = service(store);
    await seedSecret(core);
    fail = true;
    const result = await core.recordReveal("user", ["API_TOKEN"], "tool:env_get");
    expect(result).toMatchObject({ recorded: false, reason: "persist-failed" });
    expect((await core.journal({ op: "reveal" })).records).toHaveLength(1);
  });

  it("serializes with commits so a failing apply cannot drop the audit row", async () => {
    let failFirst = true;
    let enterSave: (() => void) | undefined;
    let releaseSave: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => {
      enterSave = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    const store = new MemoryStateStore();
    const save = store.save.bind(store);
    const core = service(store);
    const plan = await core.planSet("user", "FOO", "bar");
    store.save = async (state) => {
      if (failFirst) {
        failFirst = false;
        enterSave?.();
        await gate;
        throw new Error("disk full");
      }
      return save(state);
    };
    const applying = core.apply(plan.id).catch((error: unknown) => error);
    await entered;
    const revealing = core.recordReveal("user", ["API_TOKEN"], "tool:env_get");
    releaseSave?.();
    expect(await applying).toBeInstanceOf(Error);
    expect(await revealing).toMatchObject({ recorded: true, keys: ["API_TOKEN"] });
    const journal = await core.journal({ op: "reveal" });
    expect(journal.records).toHaveLength(1);
    expect(journal.records[0]?.keys).toEqual(["API_TOKEN"]);
  });

  it("exports the secret-key set without leaking it into values", async () => {
    const core = service();
    await seedSecret(core);
    await core.apply((await core.planSet("user", "PLAIN", "visible", { kind: "string" })).id);
    const masked = await core.export("user");
    expect(masked.secretKeys).toEqual(["API_TOKEN"]);
    expect(masked.values.API_TOKEN).toBe("****");
    const clear = await core.export("user", true);
    expect(clear.secretKeys).toEqual(["API_TOKEN"]);
    expect(clear.values.API_TOKEN).toBe("s3cret-value");
  });
});
