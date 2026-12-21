import { isPathKey, joinPath, normalizeSegment, splitPath } from "dsh-env-core";

/** OS scope whose PATH was synchronized into the host process. */
export type LivePathScope = "user" | "sys";

/** Values-free report of one host-process PATH synchronization. */
export interface LivePathSyncReport {
  updated: boolean;
  added: number;
  removed: number;
  reason?: "path-removal-not-supported" | "empty-target" | "already-current" | "apply-failed";
  warnings?: string[];
}

/** Input for the pure host-process PATH reconciler. */
export interface HostPathPlanInput {
  platform: NodeJS.Platform;
  scope: LivePathScope;
  /** Target scope values before the OS write. */
  before: Readonly<Record<string, string>>;
  /** Successful OS changes (PATH already merged by syncSystemScope). */
  set: Readonly<Record<string, string>>;
  unset: readonly string[];
  /** The running host process environment (or a hermetic test double). */
  hostEnv: NodeJS.ProcessEnv;
  /**
   * Opposite OS scope values when available. Used only to resolve `%VAR%`
   * references and to avoid stripping a segment still supplied by the other
   * scope (Windows user vs. system PATH).
   */
  otherScope?: Readonly<Record<string, string>>;
}

/** Detailed result of planning a host-process PATH update. */
export interface HostPathPlan {
  updated: boolean;
  /** Host environment key to write, preserving its existing case on Windows. */
  pathKey?: string;
  nextPath?: string;
  addedSegments: string[];
  removedSegments: string[];
  reason?: NonNullable<LivePathSyncReport["reason"]>;
  warnings: string[];
}

const MAX_EXPANSION_PASSES = 8;
const MAX_EXPANSION_CHARS = 65_536;
const POSIX_CRITICAL_SEGMENTS = ["/bin", "/usr/bin", "/sbin", "/usr/sbin", "/usr/local/bin"];

function findPathEntry(
  values: Readonly<Record<string, string | undefined>>,
  windows: boolean,
): [string, string] | undefined {
  for (const key of Object.keys(values)) {
    if (!isPathKey(key, windows)) continue;
    const value = values[key];
    if (typeof value === "string") return [key, value];
  }
  return undefined;
}

function lookupKey(key: string, windows: boolean): string {
  return windows ? key.toLowerCase() : key;
}

function addExpansionValues(
  map: Map<string, string>,
  values: Readonly<Record<string, string | undefined>>,
  windows: boolean,
): void {
  for (const [key, value] of Object.entries(values)) {
    if (typeof value !== "string" || isPathKey(key, windows)) continue;
    map.set(lookupKey(key, windows), value);
  }
}

function expansionMap(
  hostEnv: NodeJS.ProcessEnv,
  otherScope: Readonly<Record<string, string>> | undefined,
  target: Readonly<Record<string, string>>,
  unset: readonly string[],
  windows: boolean,
): Map<string, string> {
  const map = new Map<string, string>();
  addExpansionValues(map, hostEnv, windows);
  for (const key of unset) {
    if (!isPathKey(key, windows)) map.delete(lookupKey(key, windows));
  }
  if (otherScope) addExpansionValues(map, otherScope, windows);
  addExpansionValues(map, target, windows);
  return map;
}

function afterScopeValues(
  before: Readonly<Record<string, string>>,
  set: Readonly<Record<string, string>>,
  unset: readonly string[],
  windows: boolean,
): Record<string, string> {
  const unsetKeys = new Set(unset.map((key) => lookupKey(key, windows)));
  const after: Record<string, string> = {};
  for (const [key, value] of Object.entries(before)) {
    if (!unsetKeys.has(lookupKey(key, windows))) after[key] = value;
  }
  for (const [key, value] of Object.entries(set)) after[key] = value;
  return after;
}

function expandWindows(value: string, map: Map<string, string>): string {
  let current = value;
  for (let pass = 0; pass < MAX_EXPANSION_PASSES; pass += 1) {
    let changed = false;
    const next = current.replace(/%([^%]+)%/g, (token, rawName: string) => {
      const replacement = map.get(rawName.trim().toLowerCase());
      if (replacement === undefined) return token;
      changed = true;
      return replacement;
    });
    if (!changed || next === current) return current;
    current = next;
    if (current.length > MAX_EXPANSION_CHARS) return current;
  }
  return current;
}

function expandPosix(value: string, map: Map<string, string>): string {
  let current = value;
  const pattern = /\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g;
  for (let pass = 0; pass < MAX_EXPANSION_PASSES; pass += 1) {
    let changed = false;
    const next = current.replace(pattern, (token, braced?: string, bare?: string) => {
      const name = braced ?? bare;
      if (!name) return token;
      const replacement = map.get(name);
      if (replacement === undefined) return token;
      changed = true;
      return replacement;
    });
    if (!changed || next === current) return current;
    current = next;
    if (current.length > MAX_EXPANSION_CHARS) return current;
  }
  return current;
}

function isPathAnchor(segment: string, windows: boolean): boolean {
  return windows
    ? segment.toLowerCase() === "%path%"
    : segment === "$PATH" || segment === "${PATH}";
}

function hasUnresolvedVariable(segment: string, windows: boolean): boolean {
  return windows
    ? /%[A-Za-z_][A-Za-z0-9_]*%/.test(segment)
    : /\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)/.test(segment);
}

function countIds(segments: readonly string[], windows: boolean): Map<string, number> {
  const counts = new Map<string, number>();
  for (const segment of segments) {
    const id = normalizeSegment(segment, windows);
    if (!id) continue;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

function criticalPathIds(windows: boolean, map: Map<string, string>): Set<string> {
  const ids = new Set<string>();
  if (windows) {
    const templates = [
      "%SystemRoot%\\system32",
      "%SystemRoot%",
      "%SystemRoot%\\System32\\Wbem",
      "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0",
      "C:\\Windows\\System32",
      "C:\\Windows",
    ];
    for (const template of templates) {
      ids.add(normalizeSegment(expandWindows(template, map), true));
    }
  } else {
    for (const segment of POSIX_CRITICAL_SEGMENTS) {
      ids.add(normalizeSegment(segment, false));
    }
  }
  return ids;
}

/**
 * Plan an incremental update of the running host process PATH after a
 * successful OS PATH write. Never rebuilds the whole host PATH: launcher
 * injected entries, the opposite scope and unknown segments are preserved.
 */
export function planHostPathSync(input: HostPathPlanInput): HostPathPlan | undefined {
  const windows = input.platform === "win32";
  const setEntry = findPathEntry(input.set, windows);
  const unsetPath = input.unset.some((key) => isPathKey(key, windows));
  if (!setEntry) {
    if (!unsetPath) return undefined;
    return {
      updated: false,
      addedSegments: [],
      removedSegments: [],
      reason: "path-removal-not-supported",
      warnings: [],
    };
  }
  const nextRaw = setEntry[1];
  if (nextRaw.trim().length === 0) {
    return {
      updated: false,
      addedSegments: [],
      removedSegments: [],
      reason: "empty-target",
      warnings: [],
    };
  }

  const beforeEntry = findPathEntry(input.before, windows);
  const afterScope = afterScopeValues(input.before, input.set, input.unset, windows);
  const priorMap = expansionMap(input.hostEnv, input.otherScope, input.before, [], windows);
  const nextMap = expansionMap(input.hostEnv, input.otherScope, afterScope, input.unset, windows);
  const hostEntry = findPathEntry(input.hostEnv, windows);
  const hostSegments = splitPath(hostEntry?.[1] ?? "", windows);
  const warnings: string[] = [];

  const expand = (segment: string, map: Map<string, string>): string =>
    windows ? expandWindows(segment, map) : expandPosix(segment, map);

  const priorList = splitPath(beforeEntry?.[1] ?? "", windows)
    .filter((segment) => !isPathAnchor(segment, windows))
    .map((segment) => expand(segment, priorMap));
  const nextRawSegments = splitPath(nextRaw, windows);
  const anchorIndex = nextRawSegments.findIndex((segment) => isPathAnchor(segment, windows));
  const defaultPosition = windows && input.scope === "sys" ? "before" : "after";
  let unresolvedCount = 0;
  const nextItems: Array<{ value: string; position: "before" | "after"; unresolved: boolean }> = [];
  for (const [index, segment] of nextRawSegments.entries()) {
    if (isPathAnchor(segment, windows)) continue;
    const value = expand(segment, nextMap);
    const unresolved = hasUnresolvedVariable(value, windows);
    if (unresolved) unresolvedCount += 1;
    const position =
      anchorIndex === -1 ? defaultPosition : index < anchorIndex ? "before" : "after";
    nextItems.push({ value, position, unresolved });
  }
  if (unresolvedCount > 0) {
    warnings.push("PATH 段含未解析变量，已跳过这些段的当前进程同步");
  }

  const priorCounts = countIds(priorList, windows);
  const nextCounts = countIds(
    nextItems.map((item) => item.value),
    windows,
  );
  const removeNeed = new Map<string, number>();
  for (const [id, count] of priorCounts) {
    const diff = count - (nextCounts.get(id) ?? 0);
    if (diff > 0) removeNeed.set(id, diff);
  }

  let otherIds = new Set<string>();
  if (input.otherScope) {
    const otherEntry = findPathEntry(input.otherScope, windows);
    if (otherEntry) {
      const otherMap = expansionMap(input.hostEnv, input.otherScope, input.otherScope, [], windows);
      const otherSegments = splitPath(otherEntry[1], windows)
        .filter((segment) => !isPathAnchor(segment, windows))
        .map((segment) => expand(segment, otherMap));
      otherIds = new Set(
        otherSegments.map((segment) => normalizeSegment(segment, windows)).filter(Boolean),
      );
    }
  }
  const criticalIds = criticalPathIds(windows, nextMap);

  const removed = new Set<number>();
  const removedSegments: string[] = [];
  const scanOrder = Array.from({ length: hostSegments.length }, (_, index) => index);
  if (!(windows && input.scope === "sys")) scanOrder.reverse();
  for (const index of scanOrder) {
    const id = normalizeSegment(hostSegments[index]!, windows);
    const need = removeNeed.get(id) ?? 0;
    if (need <= 0) continue;
    if (otherIds.has(id) || criticalIds.has(id)) continue;
    removed.add(index);
    removedSegments.push(hostSegments[index]!);
    removeNeed.set(id, need - 1);
  }
  const kept = hostSegments.filter((_, index) => !removed.has(index));
  const presentIds = new Set(
    kept.map((segment) => normalizeSegment(segment, windows)).filter(Boolean),
  );

  const prepend: string[] = [];
  const append: string[] = [];
  const seenNext = new Set<string>();
  for (const item of nextItems) {
    const id = normalizeSegment(item.value, windows);
    if (!id || seenNext.has(id)) continue;
    seenNext.add(id);
    if (presentIds.has(id)) continue;
    if (item.unresolved) continue;
    presentIds.add(id);
    if (item.position === "before") prepend.push(item.value);
    else append.push(item.value);
  }
  const finalSegments = [...prepend, ...kept, ...append];
  const nextPath = joinPath(finalSegments, windows);
  const hostPathKey = hostEntry?.[0] ?? (windows ? "Path" : "PATH");
  const oldPathValue = hostEntry?.[1];
  if (oldPathValue === nextPath) {
    return {
      updated: false,
      addedSegments: [],
      removedSegments: [],
      reason: "already-current",
      warnings,
    };
  }
  if (finalSegments.length === 0) {
    return {
      updated: false,
      addedSegments: [],
      removedSegments,
      reason: "empty-target",
      warnings,
    };
  }
  const addedSegments = [...prepend, ...append];
  return {
    updated: true,
    pathKey: hostPathKey,
    nextPath,
    addedSegments,
    removedSegments,
    warnings,
  };
}

/** Apply a planned PATH update to a host process environment object. */
export function applyHostPathPlan(
  plan: HostPathPlan | undefined,
  env: NodeJS.ProcessEnv,
): LivePathSyncReport | undefined {
  if (!plan) return undefined;
  if (plan.updated && plan.pathKey !== undefined && plan.nextPath !== undefined) {
    env[plan.pathKey] = plan.nextPath;
  }
  const planWarnings = plan.warnings ?? [];
  return {
    updated: plan.updated,
    added: plan.addedSegments.length,
    removed: plan.removedSegments.length,
    ...(plan.reason !== undefined ? { reason: plan.reason } : {}),
    ...(planWarnings.length > 0 ? { warnings: planWarnings } : {}),
  };
}

/** Plan and apply one host-process PATH sync. */
export function syncHostPath(input: HostPathPlanInput): LivePathSyncReport | undefined {
  return applyHostPathPlan(planHostPathSync(input), input.hostEnv);
}
