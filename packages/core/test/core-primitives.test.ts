import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  EnvError,
  ErrorCode,
  EnvService,
  MemoryStateStore,
  createState,
  ensureScope,
  formatEnvExport,
  isEnvError,
  joinPath,
  keyId,
  mergeLayers,
  normalizeState,
  parseEnvFile,
  parseScopeId,
  reconcilePath,
  resolveLayers,
  scopeChain,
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

describe("error contract", () => {
  it("carries optional details and exposes a stable type guard", () => {
    const details = { conflicts: [{ path: "sources.node[mirror].url" }] };
    const error = new EnvError(ErrorCode.stateInconsistent, "conflict", { details });
    expect(error.details).toBe(details);
    expect(error.code).toBe(ErrorCode.stateInconsistent);
    expect(isEnvError(error)).toBe(true);
    expect(isEnvError(new Error("plain"))).toBe(false);
    expect(new EnvError(ErrorCode.valueInvalid, "no details").details).toBeUndefined();
  });
});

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

  it("rejects unknown or empty scope ids", () => {
    expect(() => parseScopeId("bogus")).toThrow(
      expect.objectContaining({ code: "E_SCOPE_NOT_FOUND" }),
    );
    expect(() => parseScopeId("project:")).toThrow(
      expect.objectContaining({ code: "E_SCOPE_NOT_FOUND" }),
    );
  });

  it("chains project above dshGlobal, user and sys", () => {
    const state = createState();
    const chain = scopeChain(state, "project").map((node) => node.id);
    expect(chain).toEqual(["sys", "user", "dshGlobal", "project"]);
  });

  it("injects the configured profile and session into the project chain", async () => {
    const ctx = new Context();
    const core = new EnvService(
      ctx,
      { ...config, activeProfile: "desktop", activeSession: "s1" },
      { store: new MemoryStateStore() },
    );
    const plan = await core.planSet("profile:desktop", "FOO", "1");
    await core.apply(plan.id);
    const resolved = await core.resolve("project:demo");
    expect(resolved.values.FOO?.value).toBe("1");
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

  it("appends managed segments after the kept ones", () => {
    const result = reconcilePath("/keep:/old", ["/new"], ["/old"], "append", false);
    expect(result.segments).toEqual(["/keep", "/new"]);
    expect(result.removed).toEqual(["/old"]);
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

  it("deduplicates composed PATH segments in first-seen order", () => {
    const result = resolveLayers(
      [
        { scope: "user", entries: { PATH: entry("PATH", "/usr/bin:/opt/a", "append") } },
        { scope: "project", entries: { PATH: entry("PATH", "/opt/a:/proj/bin", "prepend") } },
      ],
      false,
    );
    expect(result.values.get("PATH")?.value).toBe("/opt/a:/proj/bin:/usr/bin");
  });

  it("keeps PATH secret once a composed layer contributed a secret", () => {
    const secret = { ...entry("PATH", "/secret/bin", "append"), kind: "secret" as const };
    const result = resolveLayers(
      [
        { scope: "user", entries: { PATH: secret } },
        { scope: "project", entries: { PATH: entry("PATH", "/proj/bin", "prepend") } },
      ],
      false,
    );
    expect(result.values.get("PATH")?.value).toBe("/proj/bin:/secret/bin");
    expect(result.values.get("PATH")?.secret).toBe(true);
  });

  it("clears PATH secret when a replace drops every lower segment", () => {
    const secret = { ...entry("PATH", "/secret/bin", "append"), kind: "secret" as const };
    const result = resolveLayers(
      [
        { scope: "user", entries: { PATH: secret } },
        { scope: "project", entries: { PATH: entry("PATH", "/proj/bin") } },
      ],
      false,
    );
    expect(result.values.get("PATH")?.value).toBe("/proj/bin");
    expect(result.values.get("PATH")?.secret).toBe(false);
  });

  it("keeps PATH secret when a later secret layer appends", () => {
    const secret = { ...entry("PATH", "/secret/bin", "append"), kind: "secret" as const };
    const result = resolveLayers(
      [
        { scope: "user", entries: { PATH: entry("PATH", "/usr/bin", "append") } },
        { scope: "project", entries: { PATH: secret } },
      ],
      false,
    );
    expect(result.values.get("PATH")?.value).toBe("/usr/bin:/secret/bin");
    expect(result.values.get("PATH")?.secret).toBe(true);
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

  it("removes a scalar masked by a stronger layer", () => {
    const result = resolveLayers(
      [
        { scope: "user", entries: { TOKEN: entry("TOKEN", "plain") } },
        { scope: "profile", entries: { TOKEN: { ...entry("TOKEN", ""), strategy: "mask" } } },
      ],
      false,
    );
    expect(result.values.has("TOKEN")).toBe(false);
  });

  it("rejects a PATH-only strategy on a scalar key", () => {
    expect(() =>
      resolveLayers([{ scope: "user", entries: { FOO: entry("FOO", "one", "prepend") } }], false),
    ).toThrow(expect.objectContaining({ code: "E_STRATEGY_INVALID" }));
  });

  it("keeps the mergeLayers alias in sync", () => {
    const result = mergeLayers([{ scope: "user", entries: { FOO: entry("FOO", "one") } }], false);
    expect(result.values.get("FOO")?.value).toBe("one");
  });

  it("lets a layer above the mask define the key again", () => {
    const result = resolveLayers(
      [
        { scope: "user", entries: { TOKEN: entry("TOKEN", "plain") } },
        { scope: "profile", entries: { TOKEN: { ...entry("TOKEN", ""), strategy: "mask" } } },
        { scope: "project", entries: { TOKEN: entry("TOKEN", "project") } },
      ],
      false,
    );
    expect(result.values.get("TOKEN")?.value).toBe("project");
    expect(result.values.get("TOKEN")?.sources).toEqual(["project"]);
  });

  it("drops lower PATH segments when a layer masks PATH", () => {
    const result = resolveLayers(
      [
        { scope: "user", entries: { PATH: entry("PATH", "/usr/bin", "replace") } },
        { scope: "project", entries: { PATH: { ...entry("PATH", ""), strategy: "mask" } } },
      ],
      false,
    );
    expect(result.values.has("PATH")).toBe(false);
  });
});

describe(".env files", () => {
  it("parses comments, export prefixes and quoted values", () => {
    const rows = parseEnvFile(
      [
        "# comment",
        "export FOO=bar",
        "QUOTED='a b # not a comment'",
        'DOUBLE="line1\\nline2"',
        "TRAILING='value' # comment",
        "INLINE=value # trailing comment",
        "EMPTY=",
      ].join("\n"),
    );
    expect(rows).toEqual([
      { key: "FOO", value: "bar" },
      { key: "QUOTED", value: "a b # not a comment" },
      { key: "DOUBLE", value: "line1\nline2" },
      { key: "TRAILING", value: "value" },
      { key: "INLINE", value: "value" },
      { key: "EMPTY", value: "" },
    ]);
  });

  it("rejects malformed lines and invalid names", () => {
    expect(() => parseEnvFile("not an assignment")).toThrow(EnvError);
    expect(() => parseEnvFile("1BAD=x")).toThrow(EnvError);
  });

  it("round-trips through dotenv and yaml", () => {
    const values = { FOO: "bar", SPACED: "a b", NEWLINE: "a\nb" };
    const dotenv = formatEnvExport(values, "dotenv");
    expect(parseEnvFile(dotenv)).toEqual([
      { key: "FOO", value: "bar" },
      { key: "NEWLINE", value: "a\nb" },
      { key: "SPACED", value: "a b" },
    ]);
    expect(formatEnvExport(values, "yaml")).toBe('FOO: "bar"\nNEWLINE: "a\\nb"\nSPACED: "a b"\n');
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

  it("does not write the PATH ledger until the plan is applied", async () => {
    const core = service();
    const plan = await core.planBatch(
      "project",
      { PATH: "/usr/local/bin" },
      {
        managed: { node: "/opt/node" },
        order: ["node"],
      },
    );
    expect((await core.ledger("project")).managed).toEqual({});
    const result = await core.apply(plan.id);
    expect(result.revision).toBe(1);
    expect((await core.ledger("project")).managed).toEqual({ node: "/opt/node" });
  });

  it("keeps a fix ledger local until its plan is applied", async () => {
    const core = service();
    const seed = await core.planBatch(
      "project",
      { PATH: "/usr/local/bin" },
      {
        managed: { ghost: "/definitely/missing/dshenv" },
        order: ["ghost"],
      },
    );
    await core.apply(seed.id);
    const fixed = await core.fixIssues("project");
    expect(fixed.plan).toBeDefined();
    expect((await core.ledger("project")).managed.ghost).toBe("/definitely/missing/dshenv");
    await core.apply(fixed.plan!.id);
    expect((await core.ledger("project")).managed.ghost).toBeUndefined();
  });

  it("drops session scopes when a new process loads the state", async () => {
    const store = new MemoryStateStore();
    const first = new EnvService(new Context(), config, { store });
    await first.ready();
    const plan = await first.planSet("session:s1", "TEMP_FLAG", "1");
    await first.apply(plan.id);
    expect((await first.list("session:s1")).entries).toHaveLength(1);

    const second = new EnvService(new Context(), config, { store });
    await second.ready();
    expect((await second.listScopes()).some((scope) => scope.id === "session:s1")).toBe(false);
    expect((await second.list("session:s1")).entries).toHaveLength(0);
  });

  it("rolls back to a snapshot", async () => {
    const core = service();
    const plan = await core.planSet("project", "FOO", "one");
    await core.apply(plan.id);
    const next = await core.planSet("project", "FOO", "two");
    await core.apply(next.id);
    const one = (await core.snapshots("project")).find(
      (item) => item.entries?.FOO?.value === "one",
    );
    expect(one).toBeDefined();
    expect(one!.ref).toMatch(/^snap-[0-9a-f]{16}$/u);
    expect(one!.digest).toMatch(/^[0-9a-f]{64}$/u);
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

  it("imports a .env document as one plan and records it in the journal", async () => {
    const core = service();
    const imported = await core.importEnv("project", "FOO=bar\nTOKEN='secret value'\n");
    expect(imported.count).toBe(2);
    await core.apply(imported.plan.id, "test");
    expect((await core.get("FOO", "project")).value).toBe("bar");
    expect((await core.get("TOKEN", "project")).value).toBe("secret value");
    const journal = await core.journal({ scope: "project" });
    expect(journal.records[0]?.keys).toEqual(["FOO", "TOKEN"]);
    expect(journal.summary.byOp.apply).toBe(1);
  });

  it("masks an inherited key through a staged plan", async () => {
    const core = service();
    const lower = await core.planSet("dshGlobal", "SHARED", "lower");
    await core.apply(lower.id);
    const mask = await core.planSet("project", "SHARED", "", { strategy: "mask" });
    expect(mask.diff.find((row) => row.key === "SHARED")?.action).toBe("remove");
    await core.apply(mask.id);
    expect((await core.resolve("project")).values.SHARED).toBeUndefined();
  });
});
