// R43: runtime document config projection, conflict details and three-way merge.
import type { RuntimeDoc } from "./types.js";
import type { RuntimeJobView } from "./jobs.js";
import { canonicalJson } from "./config.js";

/** Configuration half of the runtime document; job history has its own merge. */
export type RuntimeConfig = Omit<RuntimeDoc, "jobs">;

/** One overlapping field that needs a human decision after a concurrent save. */
export interface ConfigConflictField {
  /** Dot/bracket path, e.g. `sources.node[mirror].url`. */
  path: string;
  /** JSON preview of the loaded baseline, the in-memory value and disk value. */
  base: string;
  mine: string;
  disk: string;
}

/** Error details returned with `E_STATE_INCONSISTENT` for a config conflict. */
export interface ConfigConflictDetails {
  conflicts: ConfigConflictField[];
}

/** Per-field resolution supplied by the panel. */
export type ConfigConflictChoices = Record<string, "mine" | "disk">;

function conflictPreview(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value) ?? "null";
  } catch {
    text = String(value);
  }
  return text.length > 2_000 ? `${text.slice(0, 1_997)}...` : text;
}

function configConflictField(
  path: string,
  base: unknown,
  mine: unknown,
  disk: unknown,
): ConfigConflictField {
  return {
    path: path || "<root>",
    base: conflictPreview(base),
    mine: conflictPreview(mine),
    disk: conflictPreview(disk),
  };
}

interface ResolvedConflict {
  resolved: boolean;
  value: unknown;
}

/** Apply a panel choice or record the field for a later decision. */
function resolveConflict(
  path: string,
  base: unknown,
  mine: unknown,
  disk: unknown,
  conflicts: ConfigConflictField[],
  choices?: ConfigConflictChoices,
): ResolvedConflict {
  const key = path || "<root>";
  if (choices?.[key] === "disk") return { resolved: true, value: disk };
  if (choices?.[key] === "mine") return { resolved: true, value: mine };
  conflicts.push(configConflictField(key, base, mine, disk));
  return { resolved: false, value: mine };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Deep, JSON-safe copy of the configuration half of a runtime document. */
export function configOf(doc: RuntimeDoc): RuntimeConfig {
  const copy: Record<string, unknown> = { ...doc };
  delete copy.jobs;
  return JSON.parse(JSON.stringify(copy)) as RuntimeConfig;
}

/** Fingerprint everything except the mergeable job history. */
export function configFingerprint(doc: RuntimeDoc): string {
  return canonicalJson(configOf(doc));
}

/**
 * Merge arrays of records that carry a unique string `id` (source lists). The
 * id is the identity, so two windows adding different sources do not conflict.
 * Arrays without ids, or with duplicate ids, stay conservative and conflict.
 */
function mergeConfigArray(
  base: unknown[],
  memory: unknown[],
  disk: unknown[],
  path: string,
  conflicts: ConfigConflictField[],
  choices?: ConfigConflictChoices,
): unknown[] {
  const keyed = (value: unknown): value is Record<string, unknown> & { id: string } =>
    isRecord(value) && typeof value.id === "string";
  if (![...base, ...memory, ...disk].every(keyed)) {
    return resolveConflict(path, base, memory, disk, conflicts, choices).value as unknown[];
  }
  const index = (items: unknown[]): Map<string, unknown> => {
    const map = new Map<string, unknown>();
    for (const item of items) {
      if (!keyed(item) || map.has(item.id)) return new Map();
      map.set(item.id, item);
    }
    return map;
  };
  const baseItems = index(base);
  const memoryItems = index(memory);
  const diskItems = index(disk);
  if (
    baseItems.size !== base.length ||
    memoryItems.size !== memory.length ||
    diskItems.size !== disk.length
  ) {
    return resolveConflict(path, base, memory, disk, conflicts, choices).value as unknown[];
  }
  const ids = new Set([...baseItems.keys(), ...memoryItems.keys(), ...diskItems.keys()]);
  const merged: unknown[] = [];
  for (const id of ids) {
    const value = mergeConfigValue(
      baseItems.get(id),
      memoryItems.get(id),
      diskItems.get(id),
      `${path}[${id}]`,
      conflicts,
      choices,
    );
    if (value !== undefined) merged.push(value);
  }
  return merged;
}

/**
 * Three-way merge one configuration value. If only one side moved from the
 * baseline, that side wins. If both moved identically, the value is stable.
 * Plain records merge recursively and id-keyed arrays merge by id, so two
 * windows editing different runtimes, fields or sources do not discard each
 * other; arrays and scalars that both moved differently are genuine conflicts.
 */
function mergeConfigValue(
  base: unknown,
  memory: unknown,
  disk: unknown,
  path: string,
  conflicts: ConfigConflictField[],
  choices?: ConfigConflictChoices,
): unknown {
  const memoryJson = canonicalJson(memory);
  const diskJson = canonicalJson(disk);
  const baseJson = canonicalJson(base);
  if (memoryJson === diskJson) return memory;
  if (memoryJson === baseJson) return disk;
  if (diskJson === baseJson) return memory;
  if (Array.isArray(memory) && Array.isArray(disk) && (base === undefined || Array.isArray(base))) {
    return mergeConfigArray(
      Array.isArray(base) ? base : [],
      memory,
      disk,
      path,
      conflicts,
      choices,
    );
  }
  if (isRecord(memory) && isRecord(disk) && (base === undefined || isRecord(base))) {
    const baseRecord = isRecord(base) ? base : {};
    const merged: Record<string, unknown> = {};
    const keys = new Set([
      ...Object.keys(baseRecord),
      ...Object.keys(memory),
      ...Object.keys(disk),
    ]);
    for (const key of keys) {
      const value = mergeConfigValue(
        baseRecord[key],
        memory[key],
        disk[key],
        path ? `${path}.${key}` : key,
        conflicts,
        choices,
      );
      if (value !== undefined) merged[key] = value;
    }
    return merged;
  }
  return resolveConflict(path, base, memory, disk, conflicts, choices).value;
}

/** Merge the configuration halves; conflicts list overlapping field paths. */
export function mergeConfig(
  base: RuntimeConfig,
  memory: RuntimeConfig,
  disk: RuntimeConfig,
  choices?: ConfigConflictChoices,
): { value: RuntimeConfig; conflicts: ConfigConflictField[] } {
  const conflicts: ConfigConflictField[] = [];
  const value = mergeConfigValue(base, memory, disk, "", conflicts, choices) as RuntimeConfig;
  return { value, conflicts };
}

/** Pick the more advanced record when merging job history from two processes. */
export function preferredJob(left: RuntimeJobView, right: RuntimeJobView): RuntimeJobView {
  const leftRunning = left.status === "running";
  const rightRunning = right.status === "running";
  if (leftRunning !== rightRunning) return leftRunning ? right : left;
  return (right.finishedAt ?? 0) > (left.finishedAt ?? 0) ? right : left;
}
