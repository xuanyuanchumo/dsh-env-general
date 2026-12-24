// R43: EnvService change planning, staging, import and repair.
import { existsSync } from "node:fs";
import { EnvError, ErrorCode } from "./errors.js";
import { parseEnvFile } from "./envfile.js";
import { applyOps, createEntry, createPlan, validateKey } from "./plan.js";
import { isWindowsPlatform, joinPath, keyId, normalizeSegment, splitPath } from "./path.js";
import { ensureScope } from "./scopes.js";
import type { ChangePlan, DiffItem, EnvOp, PathLedger, SetOptions } from "./types.js";
import type { CoreServiceHost } from "./core-service-host.js";

/** Drop a staged plan without touching entries; returns whether it existed. */
export async function discardPlan(host: CoreServiceHost, planId: string): Promise<boolean> {
  await host.ready();
  if (!(planId in host.state.plans)) return false;
  delete host.state.plans[planId];
  await host.persist();
  return true;
}

/** Stage one entry write; returns a plan that must be applied. */
export async function planSet(
  host: CoreServiceHost,
  scope: string,
  key: string,
  value: string,
  options: SetOptions = {},
): Promise<ChangePlan> {
  await host.ready();
  const id = host.scopeId(scope);
  const node = ensureScope(host.state, id);
  if (node.readOnly) {
    throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
  }
  const entry = createEntry(key, value, options);
  const nextEntries = applyOps(host.state.entries[id] ?? {}, [{ op: "set", entry }]);
  const diff = host.diffFor(id, nextEntries);
  const plan = createPlan(
    host.state,
    id,
    [{ op: "set", entry }],
    diff,
    options.actor ?? "tool:env_set",
    host.config.planTtlMs,
    undefined,
    host.now(),
  );
  host.savePlan(plan);
  await host.persist();
  return plan;
}

/** Stage one or more removals. */
export async function planUnset(
  host: CoreServiceHost,
  scope: string,
  keys: readonly string[],
  actor = "tool:env_unset",
): Promise<ChangePlan> {
  await host.ready();
  const id = host.scopeId(scope);
  const node = ensureScope(host.state, id);
  if (node.readOnly) {
    throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
  }
  const ops: EnvOp[] = keys.map((key) => ({ op: "unset" as const, key: validateKey(key) }));
  const nextEntries = applyOps(host.state.entries[id] ?? {}, ops);
  const diff = host.diffFor(id, nextEntries);
  const plan = createPlan(
    host.state,
    id,
    ops,
    diff,
    actor,
    host.config.planTtlMs,
    undefined,
    host.now(),
  );
  host.savePlan(plan);
  await host.persist();
  return plan;
}

/** Compute the diff a patch would produce without storing a plan. */
export async function preview(
  host: CoreServiceHost,
  scope: string,
  patch: Record<string, string | null>,
  options: SetOptions = {},
): Promise<DiffItem[]> {
  await host.ready();
  const id = host.scopeId(scope);
  ensureScope(host.state, id);
  const ops: EnvOp[] = Object.entries(patch).map(([key, value]) =>
    value === null
      ? { op: "unset" as const, key: validateKey(key) }
      : { op: "set" as const, entry: createEntry(key, value, options) },
  );
  return host.diffFor(id, applyOps(host.state.entries[id] ?? {}, ops));
}

/** Stage several entry writes in one revision-safe plan. */
export async function planBatch(
  host: CoreServiceHost,
  scope: string,
  values: Record<string, string>,
  options: SetOptions & { managed?: Record<string, string>; order?: readonly string[] } = {},
): Promise<ChangePlan> {
  await host.ready();
  const id = host.scopeId(scope);
  const node = ensureScope(host.state, id);
  if (node.readOnly) {
    throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
  }
  const ops: EnvOp[] = Object.entries(values).map(([key, value]) => ({
    op: "set" as const,
    entry: createEntry(key, value, {
      ...options,
      kind: keyId(key) === "PATH" ? "path" : (options.kind ?? "string"),
      strategy: keyId(key) === "PATH" ? "replace" : options.strategy,
    }),
  }));
  let ledger: PathLedger | undefined;
  if (options.managed) {
    const previous = host.state.ledgers[id] ?? { managed: {}, order: [] };
    ledger = {
      managed: { ...previous.managed, ...options.managed },
      order: [...new Set([...previous.order, ...(options.order ?? Object.keys(options.managed))])],
    };
  }
  const nextEntries = applyOps(host.state.entries[id] ?? {}, ops);
  const diff = host.diffFor(id, nextEntries);
  const plan = createPlan(
    host.state,
    id,
    ops,
    diff,
    options.actor ?? "tool:env_set",
    host.config.planTtlMs,
    ledger,
    host.now(),
  );
  host.savePlan(plan);
  await host.persist();
  return plan;
}

/** Stage an arbitrary set of validated operations in one revision-safe plan. */
export async function planOps(
  host: CoreServiceHost,
  scope: string,
  ops: EnvOp[],
  actor = "tool:env_fix",
  ledger?: PathLedger,
): Promise<ChangePlan> {
  await host.ready();
  const id = host.scopeId(scope);
  const node = ensureScope(host.state, id);
  if (node.readOnly) {
    throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
  }
  const nextEntries = applyOps(host.state.entries[id] ?? {}, ops);
  const diff = host.diffFor(id, nextEntries);
  const plan = createPlan(
    host.state,
    id,
    ops,
    diff,
    actor,
    host.config.planTtlMs,
    ledger,
    host.now(),
  );
  host.savePlan(plan);
  await host.persist();
  return plan;
}

/** Parse a `.env` document and stage every record as one plan. */
export async function importEnv(
  host: CoreServiceHost,
  scope: string,
  content: string,
  options: SetOptions & { actor?: string } = {},
): Promise<{ plan: ChangePlan; count: number; keys: string[] }> {
  const records = parseEnvFile(content);
  if (records.length === 0) {
    throw new EnvError(ErrorCode.valueInvalid, "no KEY=VALUE records found in the document");
  }
  const values = Object.fromEntries(records.map((row) => [row.key, row.value]));
  const plan = await host.planBatch(scope, values, {
    ...options,
    actor: options.actor ?? "tool:env_import",
  });
  return { plan, count: records.length, keys: records.map((row) => row.key) };
}

/**
 * Stage the safe, reversible part of a repair: case duplicates in one scope,
 * duplicate PATH segments and ledger entries whose directory disappeared.
 * Ambiguous precedence (C_shadow / C_amb) is reported, not rewritten.
 */
export async function fixIssues(
  host: CoreServiceHost,
  scope: string,
): Promise<{ plan?: ChangePlan; actions: string[] }> {
  await host.ready();
  const id = host.scopeId(scope);
  const node = ensureScope(host.state, id);
  if (node.readOnly) {
    throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
  }
  const actions: string[] = [];
  const ops: EnvOp[] = [];
  const entries = host.state.entries[id] ?? {};

  const seen = new Map<string, string>();
  for (const entry of Object.values(entries).sort((a, b) => a.key.localeCompare(b.key))) {
    const normalized = keyId(entry.key);
    const first = seen.get(normalized);
    if (first !== undefined && first !== entry.key) {
      ops.push({ op: "unset", key: entry.key, exact: true });
      actions.push(`remove case-duplicate key ${entry.key} (keeping ${first})`);
    } else {
      seen.set(normalized, entry.key);
    }
  }

  const pathKey = seen.get("PATH");
  const pathEntry = pathKey === undefined ? undefined : entries[pathKey];
  const ledger = structuredClone(host.state.ledgers[id] ?? { managed: {}, order: [] });
  let ledgerChanged = false;
  const missing: string[] = [];
  for (const [runtimeId, segment] of Object.entries(ledger.managed)) {
    if (!existsSync(segment)) {
      missing.push(segment);
      delete ledger.managed[runtimeId];
      ledger.order = ledger.order.filter((item) => item !== runtimeId);
      ledgerChanged = true;
      actions.push(`drop dangling PATH ledger entry for ${runtimeId}: ${segment}`);
    }
  }
  const nextLedger = ledgerChanged ? ledger : undefined;
  if (pathEntry) {
    const windows = isWindowsPlatform();
    const seenSegments = new Set<string>();
    const kept = splitPath(pathEntry.value).filter((segment) => {
      const normalized = normalizeSegment(segment, windows);
      if (!normalized) {
        actions.push(`remove empty PATH segment`);
        return false;
      }
      if (seenSegments.has(normalized)) {
        actions.push(`remove duplicate PATH segment ${segment}`);
        return false;
      }
      if (
        missing.some((prefix) => {
          const prefixKey = normalizeSegment(prefix, windows);
          return (
            normalized === prefixKey ||
            normalized.startsWith(`${prefixKey}${windows ? "\\" : "/"}`) ||
            (windows && normalized.startsWith(`${prefixKey}/`))
          );
        })
      ) {
        actions.push(`remove dangling PATH segment ${segment}`);
        return false;
      }
      seenSegments.add(normalized);
      return true;
    });
    const next = joinPath(kept);
    if (next !== pathEntry.value) {
      ops.push({
        op: "set",
        entry: createEntry(pathEntry.key, next, {
          kind: "path",
          strategy: "replace",
          actor: "tool:env_fix",
        }),
      });
    }
  }

  if (ops.length === 0 && !nextLedger) return { actions };
  const plan = await host.planOps(id, ops, "tool:env_fix", nextLedger);
  return { plan, actions };
}

/** Stage a PATH rewrite that replaces managed segments. */
export async function planPath(
  host: CoreServiceHost,
  scope: string,
  value: string,
  managed: Record<string, string>,
  order: readonly string[],
  actor = "tool:runtime_use",
): Promise<ChangePlan> {
  await host.ready();
  const id = host.scopeId(scope);
  const node = ensureScope(host.state, id);
  if (node.readOnly) {
    throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
  }
  const entry = createEntry("PATH", value, { kind: "path", strategy: "replace", actor });
  const previous = host.state.ledgers[id] ?? { managed: {}, order: [] };
  const ledger: PathLedger = {
    managed: { ...previous.managed, ...managed },
    order: [...new Set([...previous.order, ...order])],
  };
  const nextEntries = applyOps(host.state.entries[id] ?? {}, [{ op: "set", entry }]);
  const diff = host.diffFor(id, nextEntries);
  const plan = createPlan(
    host.state,
    id,
    [{ op: "set", entry }],
    diff,
    actor,
    host.config.planTtlMs,
    ledger,
    host.now(),
  );
  host.savePlan(plan);
  await host.persist();
  return plan;
}

/** Read a staged plan. */
export async function getPlan(host: CoreServiceHost, planId: string): Promise<ChangePlan> {
  await host.ready();
  const plan = host.state.plans[planId];
  if (!plan) throw new EnvError(ErrorCode.planExpired, `plan not found: ${planId}`);
  return plan;
}
