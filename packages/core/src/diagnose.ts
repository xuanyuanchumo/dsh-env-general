import { existsSync } from "node:fs";
import { keyId, normalizeSegment, splitPath } from "./path.js";
import { scopeChain, type ActiveScopes } from "./scopes.js";
import type { Diagnostic, EnvState, ScopeId } from "./types.js";

/** Inspect one scope for the four supported conflict classes. */
export function diagnoseScope(
  state: EnvState,
  scope: ScopeId,
  active: ActiveScopes = {},
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const chain = scopeChain(state, scope, active);
  const seen = new Map<string, { key: string; scope: ScopeId; value: string }[]>();

  for (const node of chain) {
    const entries = state.entries[node.id] ?? {};
    const local = new Map<string, string>();
    for (const entry of Object.values(entries)) {
      const id = keyId(entry.key);
      if (local.has(id)) {
        diagnostics.push({
          code: "C_amb",
          legacyCode: "C_case",
          severity: "error",
          scope: node.id,
          key: entry.key,
          message: `duplicate key differing only by case in ${node.id}: ${local.get(id)} / ${entry.key}`,
          fix: "keep one spelling and remove the other",
        });
      }
      local.set(id, entry.key);
      const list = seen.get(id) ?? [];
      list.push({ key: entry.key, scope: node.id, value: entry.value });
      seen.set(id, list);
    }
  }

  for (const list of seen.values()) {
    if (list.length < 2) continue;
    const distinct = new Set(list.map((item) => item.value));
    if (distinct.size > 1) {
      const last = list[list.length - 1];
      diagnostics.push({
        code: "C_shadow",
        severity: "info",
        scope,
        key: last?.key,
        message: `${last?.key} is defined in ${list.length} scopes; ${last?.scope} wins`,
        fix: "remove the weaker definition when it is no longer needed",
      });
    }
  }

  const pathList = seen.get("PATH") ?? [];
  if (pathList.length > 0) {
    const segments = pathList.flatMap((item) => splitPath(item.value));
    const counts = new Map<string, number>();
    for (const segment of segments) {
      const key = normalizeSegment(segment);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const [segment, count] of counts) {
      if (count > 1) {
        diagnostics.push({
          code: "C_dup",
          legacyCode: "C_path",
          severity: "warning",
          scope,
          key: "PATH",
          message: `PATH segment appears ${count} times: ${segment}`,
          fix: "run env_diagnose --fix or rewrite the layer that duplicates it",
        });
      }
    }
  }

  for (const node of chain) {
    const ledger = state.ledgers[node.id];
    if (!ledger) continue;
    for (const [runtimeId, segment] of Object.entries(ledger.managed)) {
      if (!existsSync(segment)) {
        diagnostics.push({
          code: "C_miss",
          legacyCode: "C_missing",
          severity: "warning",
          scope: node.id,
          key: "PATH",
          message: `managed PATH segment for ${runtimeId} no longer exists: ${segment}`,
          fix: "reinstall or re-activate that runtime",
        });
      }
    }
  }

  return diagnostics;
}

/** Inspect every known scope. */
export function diagnoseAll(state: EnvState, active: ActiveScopes = {}): Diagnostic[] {
  const out: Diagnostic[] = [];
  const seen = new Set<string>();
  for (const scope of Object.keys(state.scopes)) {
    for (const diagnostic of diagnoseScope(state, scope, active)) {
      const id = `${diagnostic.code}|${diagnostic.scope}|${diagnostic.key ?? ""}|${diagnostic.message}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(diagnostic);
    }
  }
  return out;
}
