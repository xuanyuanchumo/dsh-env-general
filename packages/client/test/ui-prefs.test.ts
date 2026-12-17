import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_OVERVIEW_PREFS,
  DEFAULT_RUNTIME_PREFS,
  UI_PREFS_KEY,
  loadUiPrefs,
  moveListItem,
  normalizedRuntimeOrder,
  orderRuntimeRows,
  sanitizeOverviewPrefs,
  sanitizeRuntimePrefs,
  sanitizeUiPrefs,
  saveUiPrefs,
  useUiPrefs,
} from "../src/client/ui-prefs.js";
import type { UiPrefs } from "../src/client/ui-prefs.js";

function memoryStorage(options: { throwOnGet?: boolean; throwOnSet?: boolean } = {}) {
  const map = new Map<string, string>();
  return {
    map,
    getItem(key: string) {
      if (options.throwOnGet) throw new Error("denied");
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (options.throwOnSet) throw new Error("quota");
      map.set(key, value);
    },
  };
}

function fakeReact() {
  let state: unknown;
  let setter: ((next: unknown) => void) | undefined;
  const React = {
    useState(initial: unknown) {
      state = typeof initial === "function" ? (initial as () => unknown)() : initial;
      setter = (next: unknown) => {
        state = typeof next === "function" ? (next as (value: unknown) => unknown)(state) : next;
      };
      return [state, setter];
    },
    useCallback(fn: unknown) {
      return fn;
    },
  };
  return {
    React,
    read: () => state as UiPrefs,
    write: (next: unknown) => setter?.(next),
  };
}

afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("ui preferences sanitization and persistence", () => {
  it("falls back to defaults for non-object input", () => {
    expect(sanitizeUiPrefs(null)).toEqual({
      overview: DEFAULT_OVERVIEW_PREFS,
      runtimes: DEFAULT_RUNTIME_PREFS,
    });
    expect(sanitizeUiPrefs([]).overview.metrics).toEqual(DEFAULT_OVERVIEW_PREFS.metrics);
    expect(sanitizeOverviewPrefs("bad")).toEqual(DEFAULT_OVERVIEW_PREFS);
    expect(sanitizeRuntimePrefs(42)).toEqual(DEFAULT_RUNTIME_PREFS);
  });

  it("filters unknown, duplicate, and blank ids while preserving explicit empty lists", () => {
    const overview = sanitizeOverviewPrefs({
      metrics: ["system", "system", "unknown", " ", 3, "runtimes"],
      sections: [],
      collapsed: ["jobs", "nope"],
      compact: true,
    });
    expect(overview).toEqual({
      metrics: ["system", "runtimes"],
      sections: [],
      collapsed: ["jobs"],
      compact: true,
    });
    expect(sanitizeOverviewPrefs({ metrics: "bad", sections: null, compact: "yes" })).toEqual({
      metrics: DEFAULT_OVERVIEW_PREFS.metrics,
      sections: DEFAULT_OVERVIEW_PREFS.sections,
      collapsed: [],
      compact: false,
    });
  });

  it("sanitizes runtime preferences", () => {
    expect(
      sanitizeRuntimePrefs({
        mode: "list",
        compact: true,
        order: ["node", "node", " ", 9, "rust"],
        hidden: ["go", "go"],
      }),
    ).toEqual({
      mode: "list",
      compact: true,
      order: ["node", "rust"],
      hidden: ["go"],
    });
    expect(sanitizeRuntimePrefs({ mode: "tiles", order: "node", hidden: {} })).toEqual({
      mode: "grid",
      compact: false,
      order: [],
      hidden: [],
    });
  });

  it("loads defaults for missing, corrupt, or unreadable storage", () => {
    expect(loadUiPrefs()).toEqual(sanitizeUiPrefs(undefined));
    expect(loadUiPrefs(null)).toEqual(sanitizeUiPrefs(undefined));
    const empty = memoryStorage();
    expect(loadUiPrefs(empty)).toEqual(sanitizeUiPrefs(undefined));
    empty.map.set(UI_PREFS_KEY, "{not json");
    expect(loadUiPrefs(empty)).toEqual(sanitizeUiPrefs(undefined));
    expect(loadUiPrefs(memoryStorage({ throwOnGet: true }))).toEqual(sanitizeUiPrefs(undefined));
  });

  it("round-trips preferences and reports save failures", () => {
    const storage = memoryStorage();
    const prefs: UiPrefs = {
      overview: { ...DEFAULT_OVERVIEW_PREFS, metrics: ["system"], compact: true },
      runtimes: { mode: "list", compact: true, order: ["node"], hidden: ["rust"] },
    };
    expect(saveUiPrefs(prefs, storage)).toBe(true);
    expect(loadUiPrefs(storage)).toEqual(prefs);
    expect(saveUiPrefs(prefs, null)).toBe(false);
    expect(saveUiPrefs(prefs, memoryStorage({ throwOnSet: true }))).toBe(false);
  });
});

describe("ui preference ordering helpers", () => {
  it("moves list entries only for valid moves", () => {
    const list = ["a", "b", "c"];
    expect(moveListItem(list, 0, 1)).toEqual(["b", "a", "c"]);
    expect(moveListItem(list, 2, -1)).toEqual(["a", "c", "b"]);
    expect(moveListItem(list, -1, 1)).toEqual(list);
    expect(moveListItem(list, 3, -1)).toEqual(list);
    expect(moveListItem(list, 0, -1)).toEqual(list);
    expect(moveListItem(list, 2, 1)).toEqual(list);
  });

  it("orders rows by saved ids with stable fallback", () => {
    const rows = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
    expect(orderRuntimeRows(rows, [])).toEqual(rows);
    expect(orderRuntimeRows(rows, ["c", "missing", "a"]).map((row) => row.id)).toEqual([
      "c",
      "a",
      "b",
      "d",
    ]);
    expect(orderRuntimeRows(rows, ["c"]).map((row) => row.id)).toEqual(["c", "a", "b", "d"]);
  });

  it("normalizes runtime order against current rows", () => {
    const rows = [{ id: "node" }, { id: "java" }, { id: "rust" }];
    expect(normalizedRuntimeOrder(rows, ["rust", "ghost", "rust", "node"])).toEqual([
      "rust",
      "node",
      "java",
    ]);
    expect(normalizedRuntimeOrder(rows, [])).toEqual(["node", "java", "rust"]);
  });
});

describe("useUiPrefs hook bindings", () => {
  it("persists overview and runtime updates and resets", () => {
    const storage = memoryStorage();
    (globalThis as { localStorage?: unknown }).localStorage = storage;
    const fake = fakeReact();
    const api = useUiPrefs({ React: fake.React } as never);
    expect(api.prefs).toEqual(sanitizeUiPrefs(undefined));
    api.setOverviewPrefs({ ...DEFAULT_OVERVIEW_PREFS, metrics: ["runtimes"], collapsed: ["jobs"] });
    expect(JSON.parse(storage.map.get(UI_PREFS_KEY) || "{}").overview.metrics).toEqual([
      "runtimes",
    ]);
    api.setRuntimePrefs({ ...DEFAULT_RUNTIME_PREFS, mode: "list", hidden: ["go"] });
    expect(JSON.parse(storage.map.get(UI_PREFS_KEY) || "{}").runtimes).toEqual({
      mode: "list",
      compact: false,
      order: [],
      hidden: ["go"],
    });
    api.resetOverviewPrefs();
    expect(JSON.parse(storage.map.get(UI_PREFS_KEY) || "{}").overview).toEqual(
      DEFAULT_OVERVIEW_PREFS,
    );
    api.resetRuntimePrefs();
    expect(JSON.parse(storage.map.get(UI_PREFS_KEY) || "{}").runtimes).toEqual(
      DEFAULT_RUNTIME_PREFS,
    );
    api.setPrefs({
      overview: { ...DEFAULT_OVERVIEW_PREFS, sections: [] },
      runtimes: DEFAULT_RUNTIME_PREFS,
    });
    expect(fake.read().overview.sections).toEqual([]);
  });

  it("works without browser storage", () => {
    const fake = fakeReact();
    const api = useUiPrefs({ React: fake.React } as never);
    api.setRuntimePrefs({ ...DEFAULT_RUNTIME_PREFS, compact: true, order: ["node"] });
    expect(fake.read().runtimes.order).toEqual(["node"]);
    expect(fake.read().runtimes.compact).toBe(true);
  });
});
