import { EnvError, ErrorCode } from "./errors.js";
import type { EnvState, ScopeId, ScopeKind, ScopeNode } from "./types.js";

/** Fixed precedence of scope kinds; later layers win. */
export const SCOPE_ORDER: readonly ScopeKind[] = [
  "sys",
  "user",
  "dshGlobal",
  "profile",
  "session",
  "project",
];

/** Root scopes every state starts with; parents form the precedence chain. */
export const ROOT_SCOPES: readonly ScopeNode[] = [
  { id: "sys", kind: "sys", label: "System", readOnly: true },
  { id: "user", kind: "user", label: "User", parent: "sys" },
  { id: "dshGlobal", kind: "dshGlobal", label: "DSH global", parent: "user" },
];

/** Split a scope id into kind and name. */
export function parseScopeId(id: string): { kind: ScopeKind; name?: string } {
  const trimmed = id.trim();
  const idx = trimmed.indexOf(":");
  if (idx === -1) {
    if ((SCOPE_ORDER as readonly string[]).includes(trimmed)) {
      return { kind: trimmed as ScopeKind };
    }
    throw new EnvError(ErrorCode.scopeNotFound, `unknown scope: ${id}`);
  }
  const kind = trimmed.slice(0, idx);
  const name = trimmed.slice(idx + 1);
  if (!(SCOPE_ORDER as readonly string[]).includes(kind) || name.length === 0) {
    throw new EnvError(ErrorCode.scopeNotFound, `unknown scope: ${id}`);
  }
  return { kind: kind as ScopeKind, name };
}

/** Canonical form of a scope id. */
export function normalizeScopeId(id: string): ScopeId {
  const { kind, name } = parseScopeId(id);
  return name === undefined ? kind : `${kind}:${name}`;
}

/** Rank of a scope kind inside the precedence order. */
export function scopeRank(kind: ScopeKind): number {
  const rank = SCOPE_ORDER.indexOf(kind);
  if (rank < 0) throw new EnvError(ErrorCode.scopeNotFound, `unknown scope kind: ${kind}`);
  return rank;
}

/** Build a fresh root state. */
export function createState(): EnvState {
  const scopes: Record<string, ScopeNode> = {};
  const entries: Record<string, Record<string, never>> = {};
  const revisions: Record<string, number> = {};
  const ledgers: Record<string, never> = {};
  for (const node of ROOT_SCOPES) {
    scopes[node.id] = { ...node };
    entries[node.id] = {};
    revisions[node.id] = 0;
    ledgers[node.id] = { managed: {}, order: [] } as never;
  }
  return {
    version: 1,
    scopes,
    entries: entries as EnvState["entries"],
    revisions,
    ledgers: ledgers as EnvState["ledgers"],
    snapshots: {},
    plans: {},
    journal: [],
    journalSegments: {},
    seq: 0,
  };
}

/** Ensure a scope exists, creating it below its kind parent. */
export function ensureScope(state: EnvState, id: string): ScopeNode {
  const scopeId = normalizeScopeId(id);
  const existing = state.scopes[scopeId];
  if (existing) return existing;
  const { kind, name } = parseScopeId(scopeId);
  let parent: string | undefined;
  for (let i = scopeRank(kind) - 1; i >= 0; i -= 1) {
    const candidate = SCOPE_ORDER[i];
    if (candidate === undefined) continue;
    if (state.scopes[candidate]) {
      parent = candidate;
      break;
    }
  }
  const node: ScopeNode = {
    id: scopeId,
    kind,
    label: name ?? kind,
    parent,
    readOnly: kind === "sys",
  };
  state.scopes[scopeId] = node;
  state.entries[scopeId] = {};
  state.revisions[scopeId] = 0;
  state.ledgers[scopeId] = { managed: {}, order: [] };
  return node;
}

/** Active named scopes injected into deeper chains. */
export interface ActiveScopes {
  profile?: string;
  session?: string;
}

/**
 * Resolve the UI-facing `project` alias to the project activated from the
 * nearest `.dshenv.toml`. A named scope stays addressable as `project:<name>`;
 * without an active project the bare scope remains the generic fallback.
 */
export function resolveScopeId(
  state: EnvState,
  id: string,
  activeProject: EnvState["activeProject"] | null = state.activeProject,
): ScopeId {
  const normalized = normalizeScopeId(id);
  if (normalized === "project" && activeProject?.scope) {
    return normalizeScopeId(activeProject.scope);
  }
  return normalized;
}

/** Accept `desktop` or `profile:desktop` for an active scope name. */
function qualify(kind: ScopeKind, value: string): string {
  const trimmed = value.trim();
  return trimmed.includes(":") ? trimmed : `${kind}:${trimmed}`;
}

/** Ordered ancestry from the weakest existing root to the scope itself. */
export function scopeChain(state: EnvState, id: string, active: ActiveScopes = {}): ScopeNode[] {
  // Callers resolve the `project` alias with their session context first. Do
  // not re-resolve it here: the default would read the global last-activation
  // hint and leak another session's project into this chain.
  const target = ensureScope(state, normalizeScopeId(id));
  const chain: ScopeNode[] = [target];
  let cursor = target.parent;
  const seen = new Set<string>([target.id]);
  while (cursor) {
    if (seen.has(cursor)) break;
    seen.add(cursor);
    const node = state.scopes[cursor];
    if (!node) break;
    chain.push(node);
    cursor = node.parent;
  }
  const ordered = chain.reverse();
  const insert = (kind: ScopeKind, value: string | undefined): void => {
    if (!value) return;
    const node = ensureScope(state, qualify(kind, value));
    if (ordered.some((item) => item.id === node.id)) return;
    const rank = scopeRank(kind);
    const index = ordered.findIndex((item) => scopeRank(item.kind) >= rank);
    if (index < 0) ordered.push(node);
    else ordered.splice(index, 0, node);
  };
  const targetRank = scopeRank(target.kind);
  // A bare `profile` / `session` views the current selection on top of the
  // generic layer. An explicitly named `profile:<name>` or `session:<name>`
  // must not stack the currently active peer from the same rank, otherwise a
  // query for another profile would silently inherit desktop/session values.
  if (targetRank > scopeRank("profile") || target.id === "profile") {
    insert("profile", active.profile);
  }
  if (targetRank > scopeRank("session") || target.id === "session") {
    insert("session", active.session);
  }
  return ordered;
}
