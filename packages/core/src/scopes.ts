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
    seq: 0,
    mirrors: {},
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

/** Ordered ancestry from the weakest existing root to the scope itself. */
export function scopeChain(state: EnvState, id: string): ScopeNode[] {
  const target = ensureScope(state, id);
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
  return chain.reverse();
}
