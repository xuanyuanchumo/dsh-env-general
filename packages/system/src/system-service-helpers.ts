// R43: pure helpers shared by system service domain modules.
import type { SystemWrite } from "./service-contract.js";

export function normalizeExtraUserDirs(configured: unknown, requested: unknown): string[] {
  const roots: string[] = [];
  for (const source of [configured, requested]) {
    if (!Array.isArray(source)) continue;
    for (const value of source) {
      if (typeof value !== "string") continue;
      const trimmed = value.trim();
      if (!trimmed || trimmed.length > 4_096) continue;
      if (!roots.includes(trimmed)) roots.push(trimmed);
      if (roots.length >= 32) return roots;
    }
  }
  return roots;
}

/**
 * Invert a failed write against the pre-write snapshot. Keys that existed
 * before are restored; keys introduced by the failed write are removed.
 */
export function restoreChanges(
  changes: SystemWrite,
  before: Record<string, string>,
  caseInsensitive = false,
): SystemWrite {
  const set: Record<string, string> = {};
  const unset: string[] = [];
  const find = (key: string): string | undefined => {
    if (key in before) return key;
    if (!caseInsensitive) return undefined;
    return Object.keys(before).find((name) => name.toLowerCase() === key.toLowerCase());
  };
  for (const key of Object.keys(changes.set)) {
    const old = find(key);
    if (old !== undefined) set[old] = before[old]!;
    else unset.push(key);
  }
  for (const key of changes.unset) {
    const old = find(key);
    if (old !== undefined && !(old in set)) set[old] = before[old]!;
  }
  return { set, unset };
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
