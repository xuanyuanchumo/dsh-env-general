import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  EnvError,
  ErrorCode,
  EnvService,
  MemoryStateStore,
  createState,
  createEntry,
  ensureScope,
  formatEnvExport,
  isEnvError,
  joinPath,
  keyId,
  mergeLayers,
  normalizeSegment,
  normalizeState,
  parseEnvFile,
  parseScopeId,
  previewPath,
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

describe("diagnostics", () => {
  it("reports case collisions left by older versions", async () => {
    if (process.platform !== "win32") return;
    const state = createState();
    state.entries.user = { Path: entry("Path", "/a"), PATH: entry("PATH", "/b") };
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore(state) });
    const diagnostics = await core.diagnose("user");
    const ambiguity = diagnostics.find((item) => item.code === "C_amb");
    expect(ambiguity?.legacyCode).toBe("C_case");
    expect(ambiguity?.message).toContain("Path");
    expect(diagnostics.some((item) => item.code === "C_case")).toBe(false);
  });

  it("keeps the surviving spelling when repairing a case collision", async () => {
    if (process.platform !== "win32") return;
    const state = createState();
    // The removed duplicate is the first object entry. Repair must still read the
    // surviving entry, otherwise it cleans the wrong PATH value or skips duplicates.
    state.entries.user = { PATH: entry("PATH", "/b"), path: entry("path", "/a;/a") };
    const core = new EnvService(new Context(), config, { store: new MemoryStateStore(state) });
    const repair = await core.fixIssues("user");
    expect(repair.plan).toBeDefined();
    expect(repair.actions).toContainEqual(expect.stringContaining("case-duplicate"));
    await core.apply(repair.plan!.id, "test");
    const rows = await core.list("user");
    expect(rows.entries).toHaveLength(1);
    expect(rows.entries[0]?.key).toBe("path");
    expect(rows.entries[0]?.value).toBe("/a");
  });

  it("reports duplicate PATH segments", async () => {
    const core = service();
    const plan = await core.planSet("user", "PATH", joinPath(["/a", "/a", "/b"]), { kind: "path" });
    await core.apply(plan.id);
    const diagnostics = await core.diagnose("user");
    expect(diagnostics.some((item) => item.code === "C_dup")).toBe(true);
    expect(diagnostics.find((item) => item.code === "C_dup")?.legacyCode).toBe("C_path");
    const fix = await core.fixPath("user");
    expect(fix).toBeDefined();
  });

  it("reports cross-scope shadowing and missing managed segments with canonical codes", async () => {
    const core = service();
    const low = await core.planSet("dshGlobal", "SHARED", "one");
    await core.apply(low.id);
    const high = await core.planSet("project", "SHARED", "two");
    await core.apply(high.id);
    const shadow = (await core.diagnose("project")).find((item) => item.code === "C_shadow");
    expect(shadow?.key).toBe("SHARED");

    const path = await core.planBatch(
      "user",
      { PATH: "C:\\missing-dsh\\bin" },
      {
        kind: "path",
        strategy: "replace",
        managed: { node: "C:\\missing-dsh\\bin" },
        order: ["node"],
      },
    );
    await core.apply(path.id);
    const missing = (await core.diagnose("user")).find((item) => item.code === "C_miss");
    expect(missing?.legacyCode).toBe("C_missing");
    expect(missing?.key).toBe("PATH");
  });

  it("stages a combined repair for duplicate PATH segments", async () => {
    const core = service();
    const plan = await core.planSet("user", "PATH", joinPath(["/a", "/a", "/b"]), { kind: "path" });
    await core.apply(plan.id);
    const repair = await core.fixIssues("user");
    expect(repair.plan).toBeDefined();
    expect(repair.actions.length).toBeGreaterThan(0);
    await core.apply(repair.plan!.id, "test");
    const value = (await core.get("PATH", "user")).value ?? "";
    expect(splitPath(value).filter((segment) => segment === "/a")).toHaveLength(1);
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

  it("reports reference ids without leaking values", async () => {
    const core = service();
    const plan = await core.planSet("project", "TOKEN", "DSH_ENV_PROJECT_TOKEN", { kind: "ref" });
    await core.apply(plan.id, "test");
    const data = await core.export("project");
    expect(data.refs.TOKEN).toBe("DSH_ENV_PROJECT_TOKEN");
    expect(data.values.TOKEN).toBe("DSH_ENV_PROJECT_TOKEN");
  });
});

describe("variable references", () => {
  it("expands ${VAR} through the resolved map", () => {
    const merged = resolveLayers(
      [
        {
          scope: "project",
          entries: {
            BASE: entry("BASE", "root"),
            BIN: entry("BIN", "${BASE}/bin"),
          },
        },
      ],
      false,
    );
    expect(merged.values.get(keyId("BIN", false))?.value).toBe("root/bin");
  });

  it("rejects a reference cycle", () => {
    expect(() =>
      resolveLayers(
        [
          {
            scope: "project",
            entries: {
              A: entry("A", "${B}"),
              B: entry("B", "${A}"),
            },
          },
        ],
        false,
      ),
    ).toThrowError(EnvError);
  });

  it("keeps unknown references literal and respects the $$ escape", () => {
    const merged = resolveLayers(
      [
        {
          scope: "project",
          entries: {
            KEEP: entry("KEEP", "$${HOME}/x"),
            LITERAL: entry("LITERAL", "${NOT_MINE}/x"),
          },
        },
      ],
      false,
    );
    expect(merged.values.get(keyId("KEEP", false))?.value).toBe("${HOME}/x");
    expect(merged.values.get(keyId("LITERAL", false))?.value).toBe("${NOT_MINE}/x");
  });

  it("keeps an escaped reference literal when another value inlines it", () => {
    // A inlines B; B escapes ${LITERAL}. Expansion must agree with B's own
    // effective value regardless of which entry is processed first.
    for (const order of [
      {
        A: entry("A", "${B}"),
        B: entry("B", "$${LITERAL}"),
        LITERAL: entry("LITERAL", "expanded"),
      },
      {
        B: entry("B", "$${LITERAL}"),
        LITERAL: entry("LITERAL", "expanded"),
        A: entry("A", "${B}"),
      },
      {
        LITERAL: entry("LITERAL", "expanded"),
        A: entry("A", "${B}"),
        B: entry("B", "$${LITERAL}"),
      },
    ]) {
      const merged = resolveLayers([{ scope: "project", entries: order }], false);
      expect(merged.values.get(keyId("B", false))?.value).toBe("${LITERAL}");
      expect(merged.values.get(keyId("A", false))?.value).toBe("${LITERAL}");
    }
  });

  it("expands a transitive chain against the raw layers, not partial results", () => {
    const merged = resolveLayers(
      [
        {
          scope: "project",
          entries: {
            A: entry("A", "${B}/${B}"),
            B: entry("B", "${C}-bin"),
            C: entry("C", "root"),
            D: entry("D", "$${C}:${C}"),
          },
        },
      ],
      false,
    );
    expect(merged.values.get(keyId("A", false))?.value).toBe("root-bin/root-bin");
    expect(merged.values.get(keyId("D", false))?.value).toBe("${C}:root");
  });
});

describe("project scopes", () => {
  it("matches subdirectories and relative globs, deepest first", async () => {
    const core = service();
    await core.bindProject("repo", "D:/work/repo", ["packages/**", "apps/*"]);
    await core.bindProject("pkg", "D:/work/repo/packages/pkg");
    await core.bindProject("plain", "D:/work/plain");
    expect((await core.projectFor("D:/work/repo/packages/pkg/src"))?.id).toBe("project:pkg");
    expect((await core.projectFor("D:/work/repo/packages/other"))?.id).toBe("project:repo");
    expect((await core.projectFor("D:/work/repo/docs"))?.id).toBeUndefined();
    expect((await core.projectFor("D:/work/plain/src"))?.id).toBe("project:plain");
    expect(await core.projectFor("D:/other")).toBeUndefined();
  });
});

describe("machine scope", () => {
  it("keeps sys read-only until a session-only human opt-in", async () => {
    const store = new MemoryStateStore();
    const core = new EnvService(new Context(), config, { store });
    expect((await core.listScopes()).find((node) => node.id === "sys")?.readOnly).toBe(true);
    await expect(core.planSet("sys", "FOO", "bar")).rejects.toMatchObject({
      code: "E_SCOPE_NOT_WRITABLE",
    });

    await core.setMachineWriteEnabled(true);
    expect(core.machineWriteEnabled()).toBe(true);
    expect((await core.listScopes()).find((node) => node.id === "sys")?.readOnly).toBe(false);
    await expect(core.planSet("sys", "FOO", "bar")).resolves.toMatchObject({ scope: "sys" });

    await core.setMachineWriteEnabled(false);
    expect(core.machineWriteEnabled()).toBe(false);
    expect((await core.listScopes()).find((node) => node.id === "sys")?.readOnly).toBe(true);
    await expect(core.planSet("sys", "FOO", "bar")).rejects.toMatchObject({
      code: "E_SCOPE_NOT_WRITABLE",
    });

    await core.setMachineWriteEnabled(true);
    const persisted = await store.load();
    ensureScope(persisted, "sys").readOnly = false;
    await store.save(persisted);
    const restarted = new EnvService(new Context(), config, { store });
    await restarted.ready();
    expect(restarted.machineWriteEnabled()).toBe(false);
    expect((await restarted.listScopes()).find((node) => node.id === "sys")?.readOnly).toBe(true);
  });

  it("ignores allowSystemWrite config and requires the panel opt-in", async () => {
    const ctx = new Context();
    const core = new EnvService(
      ctx,
      { ...config, allowSystemWrite: true },
      { store: new MemoryStateStore() },
    );
    await core.ready();
    expect(core.machineWriteEnabled()).toBe(false);
    expect((await core.listScopes()).find((node) => node.id === "sys")?.readOnly).toBe(true);
    await expect(core.planSet("sys", "FOO", "bar")).rejects.toMatchObject({
      code: "E_SCOPE_NOT_WRITABLE",
    });

    await core.setMachineWriteEnabled(true);
    const plan = await core.planSet("sys", "FOO", "bar");
    expect(plan.scope).toBe("sys");
  });
});

describe("path edge cases", () => {
  it("drops empty segments, strips trailing separators and previews long values", () => {
    expect(splitPath(";;a;;b;", true)).toEqual(["a", "b"]);
    expect(joinPath([], true)).toBe("");
    expect(normalizeSegment("C:\\Tools\\", true)).toBe("c:\\tools");
    expect(normalizeSegment('"C:\\Program Files\\Tools"', true)).toBe("c:\\program files\\tools");
    expect(normalizeSegment("/opt/bin/", false)).toBe("/opt/bin");
    expect(previewPath("a;b;c", true)).toBe("a;b;c");
    expect(previewPath("1;2;3;4;5;6;7", true)).toBe("1;2;3;4;5;6;…");
    expect(previewPath("1:2:3:4:5:6:7", false)).toBe("1:2:3:4:5:6:…");
    const quoted = reconcilePath(
      '"C:\\Tools";C:\\Other',
      ["C:\\Tools"],
      ["C:\\Tools"],
      "prepend",
      true,
    );
    expect(quoted.segments).toEqual(["C:\\Tools", "C:\\Other"]);
  });
});

describe("env file quote errors", () => {
  it("rejects unterminated quotes and decodes all escapes", () => {
    expect(() => parseEnvFile("A='open")).toThrow(/unterminated quote/u);
    expect(() => parseEnvFile('B="open')).toThrow(/unterminated quote/u);
    expect(parseEnvFile('C="a\\r\\t\\\\b"')).toEqual([{ key: "C", value: "a\r\t\\b" }]);
  });
});

describe("entry contract", () => {
  it("rejects unknown strategies, kinds and unsafe priorities", () => {
    expect(() => createEntry("FOO", "1", { strategy: "bogus" as never })).toThrow(
      expect.objectContaining({ code: "E_STRATEGY_INVALID" }),
    );
    expect(() => createEntry("FOO", "1", { kind: "bogus" as never })).toThrow(
      expect.objectContaining({ code: "E_VALUE_INVALID" }),
    );
    expect(() => createEntry("FOO", "1", { priority: 1.5 })).toThrow(
      expect.objectContaining({ code: "E_VALUE_INVALID" }),
    );
    expect(() => createEntry("FOO", "1", { priority: Number.NaN })).toThrow(
      expect.objectContaining({ code: "E_VALUE_INVALID" }),
    );
  });

  it("keeps the documented strategies working, including PATH composition", () => {
    expect(createEntry("PATH", "/bin", { strategy: "append" }).strategy).toBe("append");
    expect(createEntry("FOO", "1", { kind: "secret" }).kind).toBe("secret");
    expect(createEntry("BAR", "", { strategy: "mask", kind: "path" })).toMatchObject({
      key: "BAR",
      strategy: "mask",
      kind: "path",
    });
  });
});
