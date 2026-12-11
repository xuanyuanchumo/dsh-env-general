import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  EnvService,
  MemoryStateStore,
  createState,
  diagnoseAll,
  diagnoseScope,
  ensureScope,
  interpolateValues,
  matchProjectScope,
  projectMatches,
  scopeChain,
  type Config,
  type EnvEntry,
  type ResolvedValue,
  type Strategy,
} from "../src/index.js";

const config: Config = {
  storageBackend: "json",
  defaultProjectFile: ".dshenv.toml",
  planTtlMs: 600_000,
  maxSnapshots: 5,
  journalLimit: 100,
};

function entry(
  key: string,
  value: string,
  strategy: Strategy = "replace",
  kind: EnvEntry["kind"] = "string",
): EnvEntry {
  return {
    key,
    value,
    kind,
    strategy,
    priority: 0,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function resolved(value: string): ResolvedValue {
  return { key: "X", value, kind: "string", secret: false, sources: [] };
}

describe("interpolation continues past unknown references", () => {
  it("expands known references that follow an unknown name", () => {
    const values = new Map<string, ResolvedValue>([
      ["A", resolved("${MISSING};${B}")],
      ["B", resolved("ok")],
      ["C", resolved("${MISSING}")],
      ["D", resolved("${B}-${MISSING}-${B}")],
    ]);
    interpolateValues(values, false);
    expect(values.get("A")?.value).toBe("${MISSING};ok");
    expect(values.get("B")?.value).toBe("ok");
    expect(values.get("C")?.value).toBe("${MISSING}");
    expect(values.get("D")?.value).toBe("ok-${MISSING}-ok");
  });

  it("still detects a cycle behind an unknown reference", () => {
    const values = new Map<string, ResolvedValue>([
      ["A", resolved("${MISSING}${B}")],
      ["B", resolved("${A}")],
    ]);
    expect(() => interpolateValues(values, false)).toThrow(
      expect.objectContaining({ code: "E_REFERENCE_CYCLE" }),
    );
  });

  it("keeps escaped references literal after a known expansion", () => {
    const values = new Map<string, ResolvedValue>([
      ["A", resolved("${B}-$${B}")],
      ["B", resolved("x")],
    ]);
    interpolateValues(values, false);
    expect(values.get("A")?.value).toBe("x-${B}");
  });
});

describe("named scopes do not stack an active peer", () => {
  const state = createState();
  for (const id of ["profile:work", "profile:other", "session:s1", "session:s2", "project:p"]) {
    ensureScope(state, id);
  }

  it("keeps a named profile free of the active profile", () => {
    expect(scopeChain(state, "profile:other", { profile: "work" }).map((node) => node.id)).toEqual([
      "sys",
      "user",
      "dshGlobal",
      "profile:other",
    ]);
  });

  it("keeps a named session free of the active session but inherits the profile", () => {
    expect(
      scopeChain(state, "session:s2", { profile: "work", session: "s1" }).map((node) => node.id),
    ).toEqual(["sys", "user", "dshGlobal", "profile:work", "session:s2"]);
  });

  it("injects both active pointers into a project chain", () => {
    expect(
      scopeChain(state, "project:p", { profile: "work", session: "s1" }).map((node) => node.id),
    ).toEqual(["sys", "user", "dshGlobal", "profile:work", "session:s1", "project:p"]);
  });

  it("keeps the active selection on top of bare profile/session views", () => {
    expect(
      scopeChain(state, "session", { profile: "work", session: "s1" }).map((node) => node.id),
    ).toEqual(["sys", "user", "dshGlobal", "profile:work", "session:s1", "session"]);
    expect(scopeChain(state, "profile", { profile: "work" }).map((node) => node.id)).toEqual([
      "sys",
      "user",
      "dshGlobal",
      "profile:work",
      "profile",
    ]);
  });
});

describe("diagnostics follow effective merge semantics", () => {
  it("does not report a fully masked key as shadowed", () => {
    const state = createState();
    state.entries.user = { FOO: entry("FOO", "weak") };
    ensureScope(state, "project:p");
    state.entries["project:p"] = { FOO: entry("FOO", "", "mask") };
    const codes = diagnoseScope(state, "project:p", {}, true).map((item) => item.code);
    expect(codes).not.toContain("C_shadow");
  });

  it("ignores duplicate segments discarded by a higher replace layer", () => {
    const state = createState();
    state.entries.user = { PATH: entry("PATH", "/a;/a;/b", "replace", "path") };
    ensureScope(state, "project:p");
    state.entries["project:p"] = { PATH: entry("PATH", "/c", "replace", "path") };
    expect(diagnoseScope(state, "project:p", {}, true).map((item) => item.code)).not.toContain(
      "C_dup",
    );
  });

  it("still reports duplicates inside the contributing PATH layers", () => {
    const state = createState();
    state.entries.user = { PATH: entry("PATH", "/a", "replace", "path") };
    ensureScope(state, "project:p");
    state.entries["project:p"] = { PATH: entry("PATH", "/a;/b;/a", "replace", "path") };
    const duplicate = diagnoseScope(state, "project:p", {}, true).find(
      (item) => item.code === "C_dup",
    );
    expect(duplicate?.message).toContain("/a");
  });

  it("treats composed PATH layers as composition, not shadowing", () => {
    const state = createState();
    state.entries.user = { PATH: entry("PATH", "/a", "replace", "path") };
    ensureScope(state, "project:p");
    state.entries["project:p"] = { PATH: entry("PATH", "/b", "prepend", "path") };
    const codes = diagnoseScope(state, "project:p", {}, true).map((item) => item.code);
    expect(codes).not.toContain("C_shadow");
    expect(codes).not.toContain("C_dup");
  });

  it("reports a case collision only as C_amb", () => {
    const state = createState();
    state.entries.user = { Path: entry("Path", "/a", "replace", "path") };
    state.entries.user.PATH = entry("PATH", "/b", "replace", "path");
    const codes = diagnoseScope(state, "user", {}, true).map((item) => item.code);
    expect(codes).toContain("C_amb");
    expect(codes).not.toContain("C_shadow");
  });
});

describe("plan expiry uses the injected clock", () => {
  it("anchors createdAt/expiresAt at the service clock", async () => {
    let now = new Date("2026-01-02T03:04:05.000Z");
    const core = new EnvService(
      new Context(),
      { ...config, planTtlMs: 1_000 },
      { store: new MemoryStateStore(), now: () => now },
    );
    const plan = await core.planSet("user", "CLOCK_KEY", "1");
    expect(plan.createdAt).toBe(now.toISOString());
    expect(plan.expiresAt).toBe(new Date(now.getTime() + 1_000).toISOString());
    now = new Date(now.getTime() + 1_001);
    await expect(core.apply(plan.id)).rejects.toMatchObject({ code: "E_PLAN_EXPIRED" });
  });
});

describe("project removal lifecycle", () => {
  it("requires force when the project owns entries and removes state with them", async () => {
    const store = new MemoryStateStore();
    const core = new EnvService(new Context(), config, { store });
    const plan = await core.planSet("project:demo", "FOO", "1");
    await core.apply(plan.id, "test");
    expect(Object.keys((await store.load()).snapshots).length).toBeGreaterThan(0);

    await expect(core.removeProject("demo")).rejects.toMatchObject({
      code: "E_STATE_INCONSISTENT",
    });
    const result = await core.removeProject("demo", { force: true });
    expect(result).toMatchObject({ removed: true, scope: "project:demo", entries: 1 });
    expect(await core.projects()).toEqual([]);
    const state = await store.load();
    expect(state.scopes["project:demo"]).toBeUndefined();
    expect(state.entries["project:demo"]).toBeUndefined();
    expect(state.revisions["project:demo"]).toBeUndefined();
    expect(state.ledgers["project:demo"]).toBeUndefined();
    expect(Object.keys(state.snapshots)).toEqual([]);
    // Audit history survives the scope so the journal still explains the past.
    expect(state.journal.some((record) => record.scope === "project:demo")).toBe(true);
  });

  it("refuses to remove the active project", async () => {
    const state = createState();
    ensureScope(state, "project:demo").origin = "D:\\work\\demo";
    state.activeProject = {
      scope: "project:demo",
      file: "D:\\work\\demo\\.dshenv.toml",
      cwd: "D:\\work\\demo",
      activatedAt: "2026-01-01T00:00:00.000Z",
    };
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore(state) });
    await expect(core.removeProject("demo", { force: true })).rejects.toMatchObject({
      code: "E_STATE_INCONSISTENT",
    });
  });

  it("rejects an unknown project name", async () => {
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore() });
    await expect(core.removeProject("missing")).rejects.toMatchObject({
      code: "E_SCOPE_NOT_FOUND",
    });
  });

  it("restores the project when removal cannot be persisted", async () => {
    const inner = new MemoryStateStore();
    let fail = false;
    const store = {
      load: () => inner.load(),
      save: async (state: ReturnType<typeof createState>) => {
        if (fail) throw new Error("disk full");
        await inner.save(state);
      },
      blobs: inner.blobs,
    };
    const core = new EnvService(new Context(), config, { store });
    await core.apply((await core.planSet("project:demo", "FOO", "1")).id);
    fail = true;
    await expect(core.removeProject("demo", { force: true })).rejects.toMatchObject({
      code: "E_STATE_INCONSISTENT",
    });
    expect((await core.get("FOO", "project:demo")).value).toBe("1");
    const saved = await store.load();
    expect(saved.scopes["project:demo"]).toBeDefined();
    expect(saved.entries["project:demo"]?.FOO?.value).toBe("1");
    fail = false;
    await expect(core.removeProject("demo", { force: true })).resolves.toMatchObject({
      removed: true,
      entries: 1,
    });
  });
});

describe("project globs and whole-state diagnostics", () => {
  it("matches nested globstars, single-character wildcards, and absolute patterns", () => {
    const state = createState();
    const node = ensureScope(state, "project:demo");
    node.origin = "D:\\work\\demo";
    node.globs = ["**/packages/?/src", "D:/shared/*"];
    expect(projectMatches(node, "D:\\work\\demo\\a\\packages\\x\\src")).toBe(true);
    expect(projectMatches(node, "D:\\work\\demo\\a\\packages\\xy\\src")).toBe(false);
    expect(projectMatches(node, "D:\\shared\\lib")).toBe(true);
    expect(matchProjectScope(state, "D:\\work\\demo\\a\\packages\\x\\src")?.id).toBe(
      "project:demo",
    );
    expect(projectMatches({ ...node, kind: "user" }, "D:\\work\\demo")).toBe(false);
  });

  it("falls back to the directory prefix when no globs are declared", () => {
    const state = createState();
    const node = ensureScope(state, "project:plain");
    node.origin = "D:\\work\\plain\\";
    expect(projectMatches(node, "D:\\work\\plain\\nested")).toBe(true);
    expect(projectMatches(node, "D:\\work\\plainish")).toBe(false);
  });

  it("terminates a corrupted scope chain instead of looping forever", () => {
    const state = createState();
    ensureScope(state, "profile:a");
    ensureScope(state, "profile:b");
    state.scopes["profile:a"]!.parent = "profile:b";
    state.scopes["profile:b"]!.parent = "profile:a";
    expect(scopeChain(state, "profile:a").map((entry) => entry.id)).toEqual([
      "profile:b",
      "profile:a",
    ]);
  });

  it("deduplicates diagnostics across the whole state", () => {
    const state = createState();
    state.entries.user = { Path: entry("Path", "/a", "replace", "path") };
    state.entries.user.PATH = entry("PATH", "/b", "replace", "path");
    const all = diagnoseAll(state, {}, true);
    expect(all.filter((item) => item.code === "C_amb")).toHaveLength(1);
  });
});
