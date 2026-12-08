import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  EnvError,
  ErrorCode,
  EnvService,
  MemoryStateStore,
  createState,
  ensureScope,
  joinPath,
  keyId,
  normalizeState,
  reconcilePath,
  resolveLayers,
  scopeRank,
  splitPath,
  type Config,
} from "../src/index.js";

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

function entry(key: string, value: string, strategy: "replace" | "prepend" | "append" = "replace") {
  return {
    key,
    value,
    kind: "string" as const,
    strategy,
    priority: 0,
    updatedAt: new Date().toISOString(),
  };
}

describe("scope hierarchy", () => {
  it("orders sys below project", () => {
    expect(scopeRank("sys")).toBeLessThan(scopeRank("user"));
    expect(scopeRank("project")).toBeGreaterThan(scopeRank("dshGlobal"));
  });

  it("keeps sys read-only", () => {
    const state = createState();
    const node = ensureScope(state, "sys");
    expect(node.readOnly).toBe(true);
    expect(ensureScope(state, "project").readOnly).toBe(false);
  });

  it("restores the sys guard when loading older state", () => {
    const state = normalizeState({ version: 1, scopes: { sys: { id: "sys", kind: "sys" } } });
    expect(state.scopes.sys?.readOnly).toBe(true);
  });

  it("rejects writes to sys", async () => {
    const core = service();
    await core.ready();
    await expect(core.planSet("sys", "FOO", "bar")).rejects.toMatchObject({
      code: ErrorCode.scopeNotWritable,
    });
  });
});

describe("path helpers", () => {
  it("replaces previously managed segments and keeps the rest", () => {
    const current = joinPath(["C:\\old", "C:\\keep", "C:\\new"], true);
    const result = reconcilePath(current, ["C:\\new"], ["C:\\old"], "prepend", true);
    expect(result.segments).toEqual(["C:\\new", "C:\\keep"]);
    expect(result.removed).toEqual(["C:\\old"]);
  });

  it("drops duplicate managed segments", () => {
    const current = joinPath(["/opt/a", "/opt/a", "/usr/bin"], false);
    const result = reconcilePath(current, ["/opt/a"], [], "prepend", false);
    expect(result.segments).toEqual(["/opt/a", "/usr/bin"]);
  });

  it("normalizes windows case and trailing separators", () => {
    expect(keyId("Path", true)).toBe("PATH");
    expect(splitPath("C:\\A;;C:\\B", true)).toEqual(["C:\\A", "C:\\B"]);
  });
});

describe("merge", () => {
  it("composes PATH across layers", () => {
    const result = resolveLayers(
      [
        { scope: "user", entries: { PATH: entry("PATH", "/usr/bin", "append") } },
        { scope: "project", entries: { PATH: entry("PATH", "/proj/bin", "prepend") } },
      ],
      false,
    );
    expect(result.values.get("PATH")?.value).toBe("/proj/bin:/usr/bin");
    expect(result.values.get("PATH")?.sources).toEqual(["user", "project"]);
  });

  it("lets a later scalar win and records both sources", () => {
    const result = resolveLayers(
      [
        { scope: "user", entries: { FOO: entry("FOO", "one") } },
        { scope: "project", entries: { FOO: entry("FOO", "two") } },
      ],
      false,
    );
    expect(result.values.get("FOO")?.value).toBe("two");
    expect(result.values.get("FOO")?.sources).toEqual(["user", "project"]);
  });
});

describe("plans", () => {
  it("stages, applies and reads back", async () => {
    const core = service();
    const plan = await core.planSet("project", "FOO", "bar", { actor: "test" });
    expect(plan.diff).toHaveLength(1);
    const result = await core.apply(plan.id, "test");
    expect(result.revision).toBe(1);
    const got = await core.get("FOO", "project");
    expect(got.value).toBe("bar");
  });

  it("rejects a plan built on a stale revision", async () => {
    const core = service();
    const first = await core.planSet("user", "A", "1");
    const second = await core.planSet("user", "B", "2");
    await core.apply(first.id);
    await expect(core.apply(second.id)).rejects.toMatchObject({ code: ErrorCode.conflictRevision });
  });

  it("previews without bumping the revision", async () => {
    const core = service();
    const diff = await core.preview("user", { A: "1", B: null });
    expect(diff.map((item) => item.action)).toEqual(["add"]);
    expect(await core.revision("user")).toBe(0);
  });

  it("rolls back to a snapshot", async () => {
    const core = service();
    const plan = await core.planSet("project", "FOO", "one");
    await core.apply(plan.id);
    const next = await core.planSet("project", "FOO", "two");
    await core.apply(next.id);
    const one = (await core.snapshots("project")).find((item) => item.entries.FOO?.value === "one");
    expect(one).toBeDefined();
    const restored = await core.rollback(one!.ref);
    expect(restored.revision).toBe(3);
    expect((await core.get("FOO", "project")).value).toBe("one");
  });

  it("masks secret values unless revealed", async () => {
    const core = service();
    const plan = await core.planSet("user", "TOKEN", "s3cret", { kind: "secret" });
    expect(plan.diff[0]?.after).toBe("****");
    await core.apply(plan.id);
    const masked = await core.get("TOKEN", "user");
    expect(masked.masked).toBe(true);
    expect(masked.value).toBeUndefined();
    const revealed = await core.get("TOKEN", "user", { reveal: true });
    expect(revealed.value).toBe("s3cret");
  });

  it("rejects invalid keys and oversized values", async () => {
    const core = service();
    await expect(core.planSet("user", "1BAD", "x")).rejects.toBeInstanceOf(EnvError);
    await expect(core.planSet("user", "BIG", "x".repeat(40_000))).rejects.toMatchObject({
      code: ErrorCode.valueInvalid,
    });
  });
});

describe("diagnostics", () => {
  it("reports case collisions", async () => {
    const core = service();
    const plan = await core.planSet("user", "Path", "/a", { kind: "path" });
    await core.apply(plan.id);
    const second = await core.planSet("user", "PATH", "/b", { kind: "path" });
    await core.apply(second.id);
    const diagnostics = await core.diagnose("user");
    expect(diagnostics.some((item) => item.code === "C_case")).toBe(true);
  });

  it("reports duplicate PATH segments", async () => {
    const core = service();
    const plan = await core.planSet("user", "PATH", joinPath(["/a", "/a", "/b"]), { kind: "path" });
    await core.apply(plan.id);
    const diagnostics = await core.diagnose("user");
    expect(diagnostics.some((item) => item.code === "C_path")).toBe(true);
    const fix = await core.fixPath("user");
    expect(fix).toBeDefined();
  });
});

describe("export", () => {
  it("redacts secrets by default", async () => {
    const core = service();
    const plan = await core.planSet("project", "TOKEN", "abc", { kind: "secret" });
    await core.apply(plan.id);
    const exported = await core.export("project");
    expect(exported.redacted).toBe(true);
    expect(exported.values.TOKEN).toBe("****");
  });
});
