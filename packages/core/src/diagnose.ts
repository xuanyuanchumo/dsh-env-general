import { existsSync } from "node:fs";
import { keyId, normalizeSegment, splitPath } from "./path.js";
import { scopeChain, type ActiveScopes } from "./scopes.js";
import type { Diagnostic, EnvState, ScopeId, Strategy } from "./types.js";

interface SeenEntry {
  key: string;
  scope: ScopeId;
  value: string;
  strategy: Strategy;
}

/** Inspect one scope for the four supported conflict classes. */
export function diagnoseScope(
  state: EnvState,
  scope: ScopeId,
  active: ActiveScopes = {},
  windows = process.platform === "win32",
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const chain = scopeChain(state, scope, active);
  const seen = new Map<string, SeenEntry[]>();

  for (const node of chain) {
    const entries = state.entries[node.id] ?? {};
    const local = new Map<string, string>();
    for (const entry of Object.values(entries)) {
      const id = keyId(entry.key, windows);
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
      list.push({
        key: entry.key,
        scope: node.id,
        value: entry.value,
        strategy: entry.strategy,
      });
      seen.set(id, list);
    }
  }

  const pathKey = keyId("PATH", windows);
  for (const [id, list] of seen) {
    // PATH is compositional: layers intentionally contribute segments and a
    // replace resets the lower half. Reporting it as scalar shadowing would
    // flag every ordinary runtime activation.
    if (id === pathKey) continue;
    let lastMask = -1;
    for (const [index, item] of list.entries()) {
      if (item.strategy === "mask") lastMask = index;
    }
    const contributing = list.slice(lastMask + 1).filter((item) => item.strategy !== "mask");
    const scopes = new Set(contributing.map((item) => item.scope));
    // A single scope with two case spellings is C_amb, not cross-layer
    // shadowing, and a fully masked key has no winner to report.
    if (scopes.size < 2) continue;
    const distinct = new Set(contributing.map((item) => item.value));
    if (distinct.size <= 1) continue;
    const last = contributing[contributing.length - 1]!;
    diagnostics.push({
      code: "C_shadow",
      severity: "info",
      scope,
      key: last.key,
      message: `${last.key} is defined in ${scopes.size} scopes; ${last.scope} wins`,
      fix: "remove the weaker definition when it is no longer needed",
    });
  }

  const pathList = seen.get(pathKey) ?? [];
  if (pathList.length > 0) {
    // Only layers that still contribute to the effective PATH participate in
    // duplicate detection. A higher replace discards every lower segment, so
    // inherited duplicates must not be attributed to this view.
    const contributing: SeenEntry[] = [];
    for (const item of pathList) {
      if (item.strategy === "mask") contributing.length = 0;
      else {
        if (item.strategy === "replace") contributing.length = 0;
        contributing.push(item);
      }
    }
    const counts = new Map<string, number>();
    for (const item of contributing) {
      for (const segment of splitPath(item.value, windows)) {
        const key = normalizeSegment(segment, windows);
        if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
      }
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
export function diagnoseAll(
  state: EnvState,
  active: ActiveScopes = {},
  windows = process.platform === "win32",
): Diagnostic[] {
  const out: Diagnostic[] = [];
  const seen = new Set<string>();
  for (const scope of Object.keys(state.scopes)) {
    for (const diagnostic of diagnoseScope(state, scope, active, windows)) {
      const id = `${diagnostic.code}|${diagnostic.scope}|${diagnostic.key ?? ""}|${diagnostic.message}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(diagnostic);
    }
  }
  return out;
}
