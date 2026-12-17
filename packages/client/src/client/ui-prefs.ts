import type { Ui } from "./types.js";

/** Stable persisted layout preferences for the panel; no backend state. */
export const OVERVIEW_METRIC_IDS = [
  "effective",
  "runtimes",
  "system",
  "diagnostics",
  "snapshots",
] as const;

export type OverviewMetricId = (typeof OVERVIEW_METRIC_IDS)[number];

export const OVERVIEW_SECTION_IDS = [
  "runtimes",
  "projects",
  "jobs",
  "diagnostics",
  "journal",
] as const;

export type OverviewSectionId = (typeof OVERVIEW_SECTION_IDS)[number];

export interface OverviewPrefs {
  /** Visible metric cards in display order; an empty list hides the grid. */
  metrics: OverviewMetricId[];
  /** Visible sections in display order; an empty list hides every section. */
  sections: OverviewSectionId[];
  /** Collapsed section ids; persisted so the layout survives reloads. */
  collapsed: OverviewSectionId[];
  compact: boolean;
}

export type RuntimeLayoutMode = "grid" | "list";

export interface RuntimePrefs {
  mode: RuntimeLayoutMode;
  compact: boolean;
  /** Preferred runtime ids first, in order; unlisted ids keep their natural order. */
  order: string[];
  /** Runtime ids hidden from the runtime page until restored in customization. */
  hidden: string[];
}

export interface UiPrefs {
  overview: OverviewPrefs;
  runtimes: RuntimePrefs;
}

export const UI_PREFS_KEY = "dsh-env.ui-prefs.v1";

export const DEFAULT_OVERVIEW_PREFS: OverviewPrefs = {
  metrics: [...OVERVIEW_METRIC_IDS],
  sections: [...OVERVIEW_SECTION_IDS],
  collapsed: [],
  compact: false,
};

export const DEFAULT_RUNTIME_PREFS: RuntimePrefs = {
  mode: "grid",
  compact: false,
  order: [],
  hidden: [],
};

export const DEFAULT_UI_PREFS: UiPrefs = {
  overview: DEFAULT_OVERVIEW_PREFS,
  runtimes: DEFAULT_RUNTIME_PREFS,
};

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function idList<T extends string>(value: unknown, allowed: readonly T[]): T[] | undefined {
  const list = stringList(value);
  if (!list) return undefined;
  const known = new Set<string>(allowed);
  return list.filter((item): item is T => known.has(item));
}

export function sanitizeOverviewPrefs(input: unknown): OverviewPrefs {
  const raw = isRecord(input) ? input : {};
  return {
    metrics: idList(raw.metrics, OVERVIEW_METRIC_IDS) ?? [...DEFAULT_OVERVIEW_PREFS.metrics],
    sections: idList(raw.sections, OVERVIEW_SECTION_IDS) ?? [...DEFAULT_OVERVIEW_PREFS.sections],
    collapsed: idList(raw.collapsed, OVERVIEW_SECTION_IDS) ?? [],
    compact: raw.compact === true,
  };
}

export function sanitizeRuntimePrefs(input: unknown): RuntimePrefs {
  const raw = isRecord(input) ? input : {};
  return {
    mode: raw.mode === "list" ? "list" : "grid",
    compact: raw.compact === true,
    order: stringList(raw.order) ?? [],
    hidden: stringList(raw.hidden) ?? [],
  };
}

export function sanitizeUiPrefs(input: unknown): UiPrefs {
  const raw = isRecord(input) ? input : {};
  return {
    overview: sanitizeOverviewPrefs(raw.overview),
    runtimes: sanitizeRuntimePrefs(raw.runtimes),
  };
}

export function loadUiPrefs(storage?: StorageLike | null): UiPrefs {
  try {
    const raw = storage?.getItem(UI_PREFS_KEY);
    if (!raw) return sanitizeUiPrefs(undefined);
    return sanitizeUiPrefs(JSON.parse(raw));
  } catch {
    // Private mode or corrupt JSON must never block the panel from mounting.
    return sanitizeUiPrefs(undefined);
  }
}

export function saveUiPrefs(prefs: UiPrefs, storage?: StorageLike | null): boolean {
  try {
    storage?.setItem(UI_PREFS_KEY, JSON.stringify(sanitizeUiPrefs(prefs)));
    return Boolean(storage);
  } catch {
    return false;
  }
}

/** Move one list entry by `delta`, returning a new array when the move is valid. */
export function moveListItem<T>(list: readonly T[], index: number, delta: number): T[] {
  const target = index + delta;
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return [...list];
  const next = [...list];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item as T);
  return next;
}

/** Order runtime rows by saved ids while keeping unlisted rows stable. */
export function orderRuntimeRows<T extends { id: string }>(
  rows: readonly T[],
  order: readonly string[],
): T[] {
  if (order.length === 0) return [...rows];
  const rank = new Map(order.map((id, index) => [id, index] as const));
  return rows
    .map((row, index) => ({ row, index, rank: rank.get(row.id) ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.row);
}

/** Keep ordered ids for existing rows and append unknown rows in natural order. */
export function normalizedRuntimeOrder(
  rows: readonly { id: string }[],
  order: readonly string[],
): string[] {
  const known = new Set(rows.map((row) => row.id));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of order) {
    if (!known.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(row.id);
  }
  return out;
}

export function useUiPrefs(ui: Ui) {
  const { React } = ui;
  const storage: StorageLike | undefined =
    typeof localStorage === "undefined"
      ? undefined
      : {
          getItem: (key: string) => localStorage.getItem(key),
          setItem: (key: string, value: string) => localStorage.setItem(key, value),
        };
  const [prefs, setPrefs] = React.useState<UiPrefs>(() => loadUiPrefs(storage));
  const commit = React.useCallback((next: UiPrefs) => {
    const sanitized = sanitizeUiPrefs(next);
    setPrefs(sanitized);
    saveUiPrefs(sanitized, storage);
  }, []);
  const setOverviewPrefs = React.useCallback((next: OverviewPrefs) => {
    setPrefs((current) => {
      const merged = sanitizeUiPrefs({ ...current, overview: next });
      saveUiPrefs(merged, storage);
      return merged;
    });
  }, []);
  const setRuntimePrefs = React.useCallback((next: RuntimePrefs) => {
    setPrefs((current) => {
      const merged = sanitizeUiPrefs({ ...current, runtimes: next });
      saveUiPrefs(merged, storage);
      return merged;
    });
  }, []);
  const resetOverviewPrefs = React.useCallback(() => {
    setPrefs((current) => {
      const merged = sanitizeUiPrefs({ ...current, overview: DEFAULT_OVERVIEW_PREFS });
      saveUiPrefs(merged, storage);
      return merged;
    });
  }, []);
  const resetRuntimePrefs = React.useCallback(() => {
    setPrefs((current) => {
      const merged = sanitizeUiPrefs({ ...current, runtimes: DEFAULT_RUNTIME_PREFS });
      saveUiPrefs(merged, storage);
      return merged;
    });
  }, []);
  return {
    prefs,
    setPrefs: commit,
    setOverviewPrefs,
    setRuntimePrefs,
    resetOverviewPrefs,
    resetRuntimePrefs,
  };
}
