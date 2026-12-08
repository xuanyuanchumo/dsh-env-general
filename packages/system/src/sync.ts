import type { SystemWrite } from "./service.js";

/** Structural view of the system provider used by consumers. */
export interface SystemTarget {
  read(scope: "user" | "sys"): Promise<Record<string, string>>;
  write(scope: "user" | "sys", changes: SystemWrite): Promise<void>;
  capabilities?(): { writes: string[] };
}

/** One value that a scope wants the OS to carry. A missing value means remove. */
export interface ScopeChange {
  key: string;
  value?: string;
}

/** Outcome of pushing one scope to the OS. */
export interface ScopeSyncResult {
  scope: "user";
  written: boolean;
  set: string[];
  unset: string[];
  reason?: string;
}

function normalizeKey(key: string): string {
  return process.platform === "win32" ? key.toLowerCase() : key;
}

/**
 * Push changed keys of a user scope into the OS user environment.
 * Project, session and profile scopes stay inside the plugin state.
 */
export async function syncUserScope(
  system: SystemTarget,
  scope: string,
  changes: readonly ScopeChange[],
): Promise<ScopeSyncResult | undefined> {
  if (scope.split(":", 1)[0] !== "user") return undefined;
  if (system.capabilities && !system.capabilities().writes.includes("user")) {
    return { scope: "user", written: false, set: [], unset: [], reason: "user writes disabled" };
  }

  const current = await system.read("user");
  const actual = new Map<string, string>();
  for (const key of Object.keys(current)) actual.set(normalizeKey(key), key);

  const set: Record<string, string> = {};
  const unset = new Set<string>();
  for (const change of changes) {
    const existing = actual.get(normalizeKey(change.key));
    if (change.value === undefined) {
      if (existing) unset.add(existing);
      delete set[existing ?? change.key];
      continue;
    }
    unset.delete(existing ?? change.key);
    const target = existing ?? change.key;
    if (current[target] !== change.value) set[target] = change.value;
  }

  const keys = Object.keys(set);
  if (keys.length === 0 && unset.size === 0) {
    return { scope: "user", written: false, set: [], unset: [] };
  }
  await system.write("user", { set, unset: [...unset] });
  return { scope: "user", written: true, set: keys, unset: [...unset] };
}
