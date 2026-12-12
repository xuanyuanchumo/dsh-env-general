import { describe, expect, it } from "vitest";
import { comparableValue, diffScopeWithOs, type EnvEntry } from "../src/index.js";

function entry(
  key: string,
  value: string,
  extra: Partial<Pick<EnvEntry, "kind" | "strategy" | "priority">> = {},
): EnvEntry {
  return {
    key,
    value,
    kind: extra.kind ?? "string",
    strategy: extra.strategy ?? "replace",
    priority: extra.priority ?? 0,
    updatedAt: "2026-12-11T00:00:00.000Z",
  };
}

function keyed(...rows: EnvEntry[]): Record<string, EnvEntry> {
  return Object.fromEntries(rows.map((row) => [row.key, row]));
}

describe("plugin versus OS environment comparison", () => {
  it("classifies same, differing and one-sided keys", () => {
    const result = diffScopeWithOs(
      keyed(entry("SAME", "value"), entry("DIFFERS", "plugin"), entry("PLUGIN_ONLY", "only-here")),
      { SAME: "value", DIFFERS: "os", OS_ONLY: "outside" },
      { windows: true },
    );
    const byKey = new Map(result.rows.map((row) => [row.key, row]));
    expect(byKey.get("SAME")?.status).toBe("same");
    expect(byKey.get("DIFFERS")?.status).toBe("differs");
    expect(byKey.get("DIFFERS")?.osValue).toBe("os");
    expect(byKey.get("PLUGIN_ONLY")?.status).toBe("plugin-only");
    expect(byKey.get("OS_ONLY")?.status).toBe("os-only");
    expect(result.summary).toEqual({ same: 1, differs: 1, "plugin-only": 1, "os-only": 1 });
  });

  it("sorts drift first so the panel shows actionable rows at the top", () => {
    const result = diffScopeWithOs(
      keyed(entry("A_SAME", "1"), entry("B_DIFF", "1"), entry("C_LOCAL", "1")),
      { A_SAME: "1", B_DIFF: "2", D_OUTSIDE: "3" },
      { windows: true },
    );
    expect(result.rows.map((row) => `${row.status}:${row.key}`)).toEqual([
      "differs:B_DIFF",
      "os-only:D_OUTSIDE",
      "plugin-only:C_LOCAL",
      "same:A_SAME",
    ]);
  });

  it("matches Windows keys case-insensitively but keeps values case-sensitive", () => {
    const result = diffScopeWithOs(
      keyed(entry("Path", "C:\\Bin")),
      { PATH: "C:\\bin" },
      {
        windows: true,
      },
    );
    expect(result.rows).toHaveLength(1);
    // The value differs only by case, and Windows PATH segments are matched
    // case-insensitively for comparison purposes.
    expect(result.rows[0]?.status).toBe("same");

    const valueCase = diffScopeWithOs(
      keyed(entry("TOKEN", "Abc")),
      { token: "abc" },
      {
        windows: true,
      },
    );
    expect(valueCase.rows[0]?.status).toBe("differs");
  });

  it("compares PATH as ordered normalized segments", () => {
    const result = diffScopeWithOs(
      keyed(entry("PATH", "C:\\a\\;C:\\b")),
      { Path: '"C:\\a";C:\\b' },
      { windows: true },
    );
    expect(result.rows[0]?.status).toBe("same");

    const reordered = diffScopeWithOs(
      keyed(entry("PATH", "C:\\a;C:\\b")),
      {
        Path: "C:\\b;C:\\a",
      },
      { windows: true },
    );
    expect(reordered.rows[0]?.status).toBe("differs");
  });

  it("skips mask tombstones because they do not claim a value", () => {
    const result = diffScopeWithOs(
      keyed(entry("HIDDEN", "", { strategy: "mask" })),
      { HIDDEN: "os-value" },
      { windows: true },
    );
    expect(result.rows).toEqual([{ key: "HIDDEN", status: "os-only", osValue: "os-value" }]);
  });

  it("keeps the highest-priority duplicate as the plugin side", () => {
    const result = diffScopeWithOs(
      { high: entry("HIGH", "two", { priority: 5 }), low: entry("HIGH", "one", { priority: 1 }) },
      { HIGH: "two" },
      { windows: true },
    );
    expect(result.rows[0]).toMatchObject({ status: "same", pluginValue: "two" });
  });

  it("reports OS key collisions that only differ by case", () => {
    const result = diffScopeWithOs({}, { PATH: "a", Path: "b", path: "c" }, { windows: true });
    expect(result.osDuplicates).toEqual(["Path", "path"]);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ status: "os-only", osValue: "a" });
  });

  it("exposes the comparable form for callers that render drift", () => {
    expect(comparableValue("PATH", "C:\\a\\;", true)).toBe("c:\\a");
    expect(comparableValue("FOO", "  keep  ", true)).toBe("  keep  ");
  });

  it("expands %VARS% before comparing Windows values", () => {
    const lookup = { USERPROFILE: "C:\\Users\\me", SystemRoot: "C:\\Windows" };
    const expanded = diffScopeWithOs(
      keyed(entry("PATH", "C:\\Users\\me\\bin")),
      { Path: "%USERPROFILE%\\bin" },
      { windows: true, lookup },
    );
    expect(expanded.rows[0]?.status).toBe("same");

    const caseInsensitive = diffScopeWithOs(
      keyed(entry("JAVA_HOME", "C:\\Windows")),
      { JAVA_HOME: "%systemroot%" },
      { windows: true, lookup },
    );
    expect(caseInsensitive.rows[0]?.status).toBe("same");

    const unknown = diffScopeWithOs(
      keyed(entry("FOO", "C:\\Users\\me")),
      { FOO: "%NOPE%" },
      { windows: true, lookup },
    );
    expect(unknown.rows[0]?.status).toBe("differs");
    expect(unknown.rows[0]?.osValue).toBe("%NOPE%");
  });

  it("treats POSIX keys as case-sensitive", () => {
    const result = diffScopeWithOs(
      keyed(entry("Path", "/bin")),
      { PATH: "/bin" },
      { windows: false },
    );
    expect(result.summary).toMatchObject({ "plugin-only": 1, "os-only": 1 });
  });

  it("falls back to the running platform when no option is passed", () => {
    const result = diffScopeWithOs(keyed(entry("FOO", "a")), { FOO: "a" });
    expect(result.rows[0]?.status).toBe("same");
  });

  it("keeps a later lower-priority duplicate from replacing the winner", () => {
    const result = diffScopeWithOs(
      { first: entry("DUP", "winner", { priority: 9 }), second: entry("dup", "loser") },
      { DUP: "winner" },
      { windows: true },
    );
    expect(result.rows[0]).toMatchObject({ status: "same", pluginValue: "winner" });
  });

  it("orders rows with equal status by key", () => {
    const result = diffScopeWithOs(
      keyed(entry("B", "1", { kind: "path" }) as EnvEntry, entry("A", "2")),
      {
        B: "x",
        A: "y",
      },
      { windows: true },
    );
    expect(result.rows.map((row) => row.key)).toEqual(["A", "B"]);
  });
});
