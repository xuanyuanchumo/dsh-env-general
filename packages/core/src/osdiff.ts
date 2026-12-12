/**
 * Compare one plugin scope with an operating-system environment snapshot.
 * @module dsh-env-core/osdiff
 */

import { isPathKey, keyId, normalizeSegment, splitPath } from "./path.js";
import type { EnvEntry, EnvKind } from "./types.js";

/** How one key relates the plugin state to the OS environment. */
export type OsDiffStatus = "same" | "differs" | "plugin-only" | "os-only";

/** One row of the plugin-versus-OS comparison. */
export interface OsDiffRow {
  key: string;
  status: OsDiffStatus;
  /** Value stored in the plugin scope, when the key is present there. */
  pluginValue?: string;
  /** Value the OS reports, when at least one domain carries the key. */
  osValue?: string;
  pluginKind?: EnvKind;
  /** Strategy of the plugin entry; `mask` entries never claim a value. */
  pluginStrategy?: EnvEntry["strategy"];
}

/** Outcome of {@link diffScopeWithOs}. */
export interface OsDiffResult {
  rows: OsDiffRow[];
  summary: Record<OsDiffStatus, number>;
  /** Key names that the OS lists twice with different spellings (Windows). */
  osDuplicates: string[];
}

const WINDOWS_VAR = /%([^%]+)%/gu;

/**
 * Expand `%NAME%` references inside a Windows value. Names are matched
 * case-insensitively, matching how Windows resolves environment variables. A
 * reference the lookup does not know is left verbatim, so an unknown variable
 * never turns into an empty string.
 */
export function expandWindowsVars(
  value: string,
  lookup: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return value.replace(WINDOWS_VAR, (whole, name: string) => {
    if (Object.hasOwn(lookup, name)) return lookup[name] ?? whole;
    const lower = name.toLowerCase();
    const found = Object.keys(lookup).find((key) => key.toLowerCase() === lower);
    return found === undefined ? whole : (lookup[found] ?? whole);
  });
}

/**
 * Reduce a value to the form used by drift comparison. PATH is compared as an
 * ordered list of normalized segments so `C:\a\;C:\b` and `C:\a;C:\b` agree,
 * while every other key compares its text verbatim (values are case-sensitive
 * even on Windows). On Windows `%NAME%` references are expanded first, because
 * the registry and the plugin commonly store the same directory in those two
 * forms.
 */
export function comparableValue(
  key: string,
  value: string,
  windows: boolean,
  lookup: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const text = windows ? expandWindowsVars(value, lookup) : value;
  if (!isPathKey(key, windows)) return text;
  return splitPath(text, windows)
    .map((segment) => normalizeSegment(segment, windows))
    .join(windows ? ";" : ":");
}

/**
 * Compare the entries of one scope with a merged OS environment map.
 *
 * `os` is expected to be the merged view of the domains the caller selected
 * (for example machine, user and session). Mask entries are skipped: a
 * tombstone hides lower plugin layers and does not claim an OS value.
 */
export function diffScopeWithOs(
  entries: Readonly<Record<string, EnvEntry>>,
  os: Readonly<Record<string, string>>,
  options: { windows?: boolean; lookup?: Readonly<Record<string, string | undefined>> } = {},
): OsDiffResult {
  const windows = options.windows ?? process.platform === "win32";
  const lookup = options.lookup ?? process.env;
  const osByKey = new Map<string, { key: string; value: string }>();
  const osDuplicates: string[] = [];
  for (const [name, value] of Object.entries(os)) {
    const id = keyId(name, windows);
    const existing = osByKey.get(id);
    if (existing) {
      // Two registry values that differ only by case resolve to one name; the
      // first spelling wins and the collision is reported instead of hidden.
      if (existing.key !== name) osDuplicates.push(name);
      continue;
    }
    osByKey.set(id, { key: name, value });
  }

  const pluginByKey = new Map<string, EnvEntry>();
  for (const entry of Object.values(entries)) {
    if (entry.strategy === "mask") continue;
    const id = keyId(entry.key, windows);
    const existing = pluginByKey.get(id);
    if (!existing || entry.priority > existing.priority) pluginByKey.set(id, entry);
  }

  const rows: OsDiffRow[] = [];
  const summary: Record<OsDiffStatus, number> = {
    same: 0,
    differs: 0,
    "plugin-only": 0,
    "os-only": 0,
  };

  for (const [id, entry] of pluginByKey) {
    const osRow = osByKey.get(id);
    const row: OsDiffRow = {
      key: entry.key,
      status: "plugin-only",
      pluginValue: entry.value,
      pluginKind: entry.kind,
      pluginStrategy: entry.strategy,
    };
    if (osRow) {
      const equal =
        comparableValue(entry.key, entry.value, windows, lookup) ===
        comparableValue(osRow.key, osRow.value, windows, lookup);
      row.status = equal ? "same" : "differs";
      row.osValue = osRow.value;
    }
    summary[row.status] += 1;
    rows.push(row);
  }

  for (const [id, osRow] of osByKey) {
    if (pluginByKey.has(id)) continue;
    summary["os-only"] += 1;
    rows.push({ key: osRow.key, status: "os-only", osValue: osRow.value });
  }

  const order: Record<OsDiffStatus, number> = {
    differs: 0,
    "os-only": 1,
    "plugin-only": 2,
    same: 3,
  };
  rows.sort((left, right) => {
    const byStatus = order[left.status] - order[right.status];
    return byStatus !== 0 ? byStatus : left.key.localeCompare(right.key, "en");
  });

  return { rows, summary, osDuplicates };
}
