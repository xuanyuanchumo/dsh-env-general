import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  EnvError,
  EnvService,
  MemoryStateStore,
  createState,
  createEntry,
  ensureScope,
  joinPath,
  keyId,
  normalizeSegment,
  parseEnvFile,
  previewPath,
  reconcilePath,
  resolveLayers,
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
