// R43: EnvService scope reads, provenance, diagnostics and export.
import { EnvError, ErrorCode } from "./errors.js";
import { diagnoseAll, diagnoseScope } from "./diagnose.js";
import { resolveLayers } from "./merge.js";
import { diffValues } from "./plan.js";
import { isWindowsPlatform, keyId } from "./path.js";
import { ensureScope, scopeChain } from "./scopes.js";
import { probeHostContract, type HostContractReport } from "./host-contract.js";
import type {
  ChangePlan,
  Diagnostic,
  DiffItem,
  EntryView,
  EntryDetail,
  EnvEntry,
  PathLedger,
  ScopeId,
  ScopeNode,
  Snapshot,
} from "./types.js";
import { buildLayerChain, type ResolveView } from "./service-contract.js";
import type { CoreServiceHost } from "./core-service-host.js";

/** Current revision of one scope. */
export async function revision(host: CoreServiceHost, scope: string): Promise<number> {
  await host.ready();
  const id = host.scopeId(scope);
  ensureScope(host.state, id);
  return host.state.revisions[id] ?? 0;
}

/** Known scopes. */
export async function listScopes(host: CoreServiceHost): Promise<ScopeNode[]> {
  await host.ready();
  return Object.values(host.state.scopes).sort((a, b) => a.id.localeCompare(b.id));
}

/** Resolve every visible value of a scope. */
export async function resolveService(
  host: CoreServiceHost,
  scope: string,
  windows?: boolean,
): Promise<ResolveView> {
  await host.ready();
  const id = host.scopeId(scope);
  const chain = scopeChain(host.state, id, host.activeScopes());
  const layers = chain.map((node) => ({
    scope: node.id,
    entries: host.state.entries[node.id] ?? {},
  }));
  const merged = resolveLayers(layers, windows);
  const values: ResolveView["values"] = {};
  for (const [idKey, value] of merged.values) {
    values[idKey] = {
      value: value.value,
      kind: value.kind,
      secret: value.secret,
      sources: value.sources,
    };
  }
  return { scope: id, revision: host.state.revisions[id] ?? 0, values };
}

/** List entries owned by one scope. */
export async function list(
  host: CoreServiceHost,
  scope: string,
  options: { prefix?: string; limit?: number; reveal?: boolean } = {},
): Promise<{
  scope: ScopeId;
  revision: number;
  entries: EntryView[];
  total: number;
  truncated: boolean;
}> {
  await host.ready();
  const id = host.scopeId(scope);
  ensureScope(host.state, id);
  const normalizedPrefix = options.prefix ? keyId(options.prefix) : undefined;
  const all = Object.values(host.state.entries[id] ?? {})
    .filter((entry) => (normalizedPrefix ? keyId(entry.key).startsWith(normalizedPrefix) : true))
    .sort((a, b) => a.key.localeCompare(b.key));
  const requested = options.limit ?? 200;
  // A negative or non-finite limit must never turn into `slice(0, -1)`
  // (which silently drops the last row) or an unbounded read.
  const limit = Number.isFinite(requested) ? Math.max(0, Math.trunc(requested)) : 200;
  const sliced = all.slice(0, limit);
  const entries = sliced.map((entry) => host.toView(entry, options.reveal === true));
  return {
    scope: id,
    revision: host.state.revisions[id] ?? 0,
    entries,
    total: all.length,
    truncated: all.length > sliced.length,
  };
}

/**
 * Count one scope without materialising or sorting its entries. The panel's
 * first-paint summary only needs revision and total, so this keeps an
 * 8k-entry scope off the allocation-heavy `list()` path.
 */
export async function count(
  host: CoreServiceHost,
  scope: string,
): Promise<{ scope: ScopeId; revision: number; total: number }> {
  await host.ready();
  const id = host.scopeId(scope);
  ensureScope(host.state, id);
  return {
    scope: id,
    revision: host.state.revisions[id]!,
    total: Object.keys(host.state.entries[id]!).length,
  };
}

export function toView(host: CoreServiceHost, entry: EnvEntry, reveal: boolean): EntryView {
  const masked = entry.kind === "secret" && !reveal;
  return {
    key: entry.key,
    kind: entry.kind,
    masked,
    value: masked ? "****" : entry.value,
    strategy: entry.strategy,
    priority: entry.priority,
    updatedAt: entry.updatedAt,
  };
}

/** Read one resolved value with provenance and the per-layer chain. */
export async function get(
  host: CoreServiceHost,
  key: string,
  scope: string,
  options: { reveal?: boolean } = {},
): Promise<EntryDetail> {
  await host.ready();
  const id = host.scopeId(scope);
  const resolved = await host.resolve(id);
  const found = resolved.values[keyId(key)];
  const reveal = options.reveal === true;
  const layers = host.layerChain(id, key, reveal);
  if (!found) {
    const masks = layers.filter((row) => row.state === "masked");
    if (masks.length > 0) {
      const maskedBy = masks.map((row) => row.scope);
      return {
        scope: id,
        key,
        kind: "string",
        masked: true,
        hidden: true,
        maskedBy,
        sources: maskedBy,
        layers,
      };
    }
    throw new EnvError(ErrorCode.valueInvalid, `environment variable not found: ${key}`);
  }
  const masked = found.secret && !reveal;
  return {
    scope: id,
    key,
    kind: found.kind,
    value: masked ? undefined : found.value,
    masked,
    sources: found.sources,
    layers,
  };
}

/** One row per scope in the chain, including the losing layers. */
export function layerChain(
  host: CoreServiceHost,
  id: ScopeId,
  key: string,
  reveal: boolean,
): ReturnType<typeof buildLayerChain> {
  return buildLayerChain(host.layersFor(id), key, reveal);
}

export function layersFor(
  host: CoreServiceHost,
  id: ScopeId,
): { scope: ScopeId; entries: Record<string, EnvEntry> }[] {
  return scopeChain(host.state, id, host.activeScopes()).map((node) => ({
    scope: node.id,
    entries: host.state.entries[node.id] ?? {},
  }));
}

export function diffFor(
  host: CoreServiceHost,
  scope: ScopeId,
  nextEntries: Record<string, EnvEntry>,
): DiffItem[] {
  const chain = scopeChain(host.state, scope, host.activeScopes());
  const beforeLayers = chain.map((node) => ({
    scope: node.id,
    entries: host.state.entries[node.id] ?? {},
  }));
  const afterLayers = chain.map((node) => ({
    scope: node.id,
    entries: node.id === scope ? nextEntries : (host.state.entries[node.id] ?? {}),
  }));
  const before = new Map<string, { key: string; value: string; kind?: string; secret: boolean }>(
    [...resolveLayers(beforeLayers).values].map(([id, value]) => [
      id,
      { key: value.key, value: value.value, kind: value.kind, secret: value.secret },
    ]),
  );
  const after = new Map<string, { key: string; value: string; kind?: string; secret: boolean }>(
    [...resolveLayers(afterLayers).values].map(([id, value]) => [
      id,
      { key: value.key, value: value.value, kind: value.kind, secret: value.secret },
    ]),
  );
  return diffValues(before, after);
}

export function savePlan(host: CoreServiceHost, plan: ChangePlan): void {
  host.prunePlans();
  host.state.plans[plan.id] = plan;
}

/** Snapshots, newest first. Payloads are hydrated from their blobs. */
export async function snapshots(host: CoreServiceHost, scope?: string): Promise<Snapshot[]> {
  await host.ready();
  const id = scope ? host.scopeId(scope) : undefined;
  const rows = Object.values(host.state.snapshots)
    .filter((snapshot) => (id ? snapshot.scope === id : true))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return Promise.all(
    rows.map(async (snapshot) => {
      const hydrated = await host.readSnapshot(snapshot.ref, false);
      return hydrated ?? { ...snapshot, entries: {} };
    }),
  );
}

/** Ledger of PATH segments managed in one scope. */
export async function ledger(host: CoreServiceHost, scope: string): Promise<PathLedger> {
  await host.ready();
  return structuredClone(host.state.ledgers[host.scopeId(scope)] ?? { managed: {}, order: [] });
}

/** Run diagnostics for one scope or every scope. */
export async function diagnose(host: CoreServiceHost, scope?: string): Promise<Diagnostic[]> {
  await host.ready();
  const windows = isWindowsPlatform();
  if (scope) return diagnoseScope(host.state, host.scopeId(scope), host.activeScopes(), windows);
  return diagnoseAll(host.state, host.activeScopes(), windows);
}

/**
 * Describe the host surface this instance is running on.
 *
 * Recomputed per call instead of captured at mount: services composed after
 * core (tools, credentials, settings) only appear once their own mount ran,
 * and a panel that opens later must see the steady state rather than the
 * ordering artefact of the first millisecond.
 */
export function hostContract(host: CoreServiceHost): HostContractReport {
  return probeHostContract(host.ctx);
}

/** Export visible values, redacted by default. */
export async function exportService(
  host: CoreServiceHost,
  scope: string,
  includeSecrets = false,
): Promise<{
  scope: ScopeId;
  scopes: ScopeId[];
  values: Record<string, string>;
  refs: Record<string, string>;
  redacted: boolean;
  /** Keys whose resolved value carries secret material, in any form. */
  secretKeys: string[];
}> {
  await host.ready();
  const id = host.scopeId(scope);
  const resolved = await host.resolve(id);
  const values: Record<string, string> = {};
  const refs: Record<string, string> = {};
  const secretKeys: string[] = [];
  let redacted = false;
  for (const [key, value] of Object.entries(resolved.values)) {
    if (value.secret) secretKeys.push(key);
    if (value.secret && !includeSecrets) {
      values[key] = "****";
      redacted = true;
    } else {
      values[key] = value.value;
    }
    if (value.kind === "ref") refs[key] = value.value;
  }
  return {
    scope: id,
    scopes: scopeChain(host.state, id, host.activeScopes()).map((node) => node.id),
    values,
    refs,
    redacted,
    secretKeys,
  };
}

/** Raw entry map of one scope, used by providers before writing. */
export async function rawEntries(
  host: CoreServiceHost,
  scope: string,
): Promise<Record<string, EnvEntry>> {
  await host.ready();
  return structuredClone(host.state.entries[host.scopeId(scope)] ?? {});
}

/** Resolved values as a plain map, for child-process environments. */
export async function resolvedMap(
  host: CoreServiceHost,
  scope: string,
): Promise<Record<string, string>> {
  const resolved = await host.resolve(scope);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(resolved.values)) out[key] = value.value;
  return out;
}
