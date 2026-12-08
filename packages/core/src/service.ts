import { randomUUID } from "node:crypto";
import { Service, type Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { EnvError, ErrorCode } from "./errors.js";
import { diagnoseAll, diagnoseScope } from "./diagnose.js";
import { resolveLayers } from "./merge.js";
import { applyOps, createEntry, createPlan, diffValues, validateKey } from "./plan.js";
import { joinPath, keyId, splitPath } from "./path.js";
import { ensureScope, normalizeScopeId, scopeChain } from "./scopes.js";
import { FileStateStore, defaultDataDir, openKvStore, type StateStore } from "./store.js";
import type {
  ApplyResult,
  ChangePlan,
  Diagnostic,
  DiffItem,
  EntryView,
  EnvEntry,
  EnvOp,
  EnvState,
  PathLedger,
  ScopeId,
  ScopeNode,
  SetOptions,
  Snapshot,
} from "./types.js";

/** Plugin configuration for the engine. */
export interface Config {
  /** Root that keeps `state.json`, snapshots and the journal. */
  dataDir?: string;
  /** Storage backend name resolved through `ctx.storage`. */
  storageBackend: string;
  /** File that marks a project scope. */
  defaultProjectFile: string;
  /** Plans expire after this many milliseconds. */
  planTtlMs: number;
  /** Snapshots kept per scope. */
  maxSnapshots: number;
  /** Journal records kept in memory. */
  journalLimit: number;
}

/** Schemastery schema of {@link Config}. */
export const Config: Schema<Config> = Schema.object({
  dataDir: Schema.string(),
  storageBackend: Schema.string().default("json"),
  defaultProjectFile: Schema.string().default(".dshenv.toml"),
  planTtlMs: Schema.natural().default(600_000),
  maxSnapshots: Schema.natural().default(5),
  journalLimit: Schema.natural().default(1000),
});

/** Where the engine keeps state. */
export interface EnvServiceDeps {
  store?: StateStore;
  now?: () => Date;
}

/** Resolved view of one scope. */
export interface ResolveView {
  scope: ScopeId;
  revision: number;
  values: Record<string, { value: string; kind: string; secret: boolean; sources: ScopeId[] }>;
}

/** Engine API exposed as `ctx.envCore`. */
export class EnvService extends Service {
  readonly config: Config;
  private store: StateStore;
  private state!: EnvState;
  private readonly now: () => Date;
  private initialized = false;
  private readonly initPromise: Promise<void>;

  constructor(ctx: Context, config: Config, deps: EnvServiceDeps = {}) {
    super(ctx, "envCore");
    this.config = config;
    this.now = deps.now ?? (() => new Date());
    const dataDir = config.dataDir ?? defaultDataDir();
    this.store = deps.store ?? new FileStateStore(dataDir);
    this.initPromise = this.init(deps.store !== undefined, config.storageBackend);
  }

  private async init(hasExplicitStore: boolean, backendName: string): Promise<void> {
    if (!hasExplicitStore) {
      const ctx = this.ctx as unknown as {
        get?: (name: string) => Parameters<typeof openKvStore>[0] | undefined;
      };
      const storage = ctx.get?.("storage");
      if (storage) {
        const kv = await openKvStore(storage, backendName);
        if (kv) this.store = kv;
      }
    }
    this.state = await this.store.load();
    this.initialized = true;
  }

  /** Resolve after the state document is loaded. */
  async ready(): Promise<void> {
    await this.initPromise;
    if (!this.initialized)
      throw new EnvError(ErrorCode.stateInconsistent, "engine failed to initialize");
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  private get entries(): EnvState["entries"] {
    return this.state.entries;
  }

  /** Current revision of one scope. */
  async revision(scope: string): Promise<number> {
    await this.ready();
    const id = normalizeScopeId(scope);
    ensureScope(this.state, id);
    return this.state.revisions[id] ?? 0;
  }

  /** Known scopes. */
  async listScopes(): Promise<ScopeNode[]> {
    await this.ready();
    return Object.values(this.state.scopes).sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Resolve every visible value of a scope. */
  async resolve(scope: string, windows?: boolean): Promise<ResolveView> {
    await this.ready();
    const id = normalizeScopeId(scope);
    const chain = scopeChain(this.state, id);
    const layers = chain.map((node) => ({
      scope: node.id,
      entries: this.state.entries[node.id] ?? {},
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
    return { scope: id, revision: this.state.revisions[id] ?? 0, values };
  }

  /** List entries owned by one scope. */
  async list(
    scope: string,
    options: { prefix?: string; limit?: number; reveal?: boolean } = {},
  ): Promise<{ scope: ScopeId; revision: number; entries: EntryView[]; truncated: boolean }> {
    await this.ready();
    const id = normalizeScopeId(scope);
    ensureScope(this.state, id);
    const all = Object.values(this.state.entries[id] ?? {})
      .filter((entry) =>
        options.prefix ? entry.key.toLowerCase().startsWith(options.prefix.toLowerCase()) : true,
      )
      .sort((a, b) => a.key.localeCompare(b.key));
    const limit = options.limit ?? 200;
    const sliced = all.slice(0, limit);
    const entries = sliced.map((entry) => this.toView(entry, options.reveal === true));
    return {
      scope: id,
      revision: this.state.revisions[id] ?? 0,
      entries,
      truncated: all.length > sliced.length,
    };
  }

  private toView(entry: EnvEntry, reveal: boolean): EntryView {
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

  /** Read one resolved value with provenance. */
  async get(
    key: string,
    scope: string,
    options: { reveal?: boolean } = {},
  ): Promise<{ key: string; kind: string; value?: string; masked: boolean; sources: ScopeId[] }> {
    await this.ready();
    const id = normalizeScopeId(scope);
    const resolved = await this.resolve(id);
    const found = resolved.values[keyId(key)];
    if (!found) {
      throw new EnvError(ErrorCode.valueInvalid, `environment variable not found: ${key}`);
    }
    const masked = found.secret && options.reveal !== true;
    return {
      key,
      kind: found.kind,
      value: masked ? undefined : found.value,
      masked,
      sources: found.sources,
    };
  }

  private layersFor(id: ScopeId) {
    return scopeChain(this.state, id).map((node) => ({
      scope: node.id,
      entries: this.state.entries[node.id] ?? {},
    }));
  }

  private diffFor(scope: ScopeId, nextEntries: Record<string, EnvEntry>): DiffItem[] {
    const chain = scopeChain(this.state, scope);
    const beforeLayers = chain.map((node) => ({
      scope: node.id,
      entries: this.state.entries[node.id] ?? {},
    }));
    const afterLayers = chain.map((node) => ({
      scope: node.id,
      entries: node.id === scope ? nextEntries : (this.state.entries[node.id] ?? {}),
    }));
    const before = new Map<string, { key: string; value: string; kind?: string }>(
      [...resolveLayers(beforeLayers).values].map(([id, value]) => [
        id,
        { key: value.key, value: value.value, kind: value.kind },
      ]),
    );
    const after = new Map<string, { key: string; value: string; kind?: string }>(
      [...resolveLayers(afterLayers).values].map(([id, value]) => [
        id,
        { key: value.key, value: value.value, kind: value.kind },
      ]),
    );
    return diffValues(before, after);
  }

  private savePlan(plan: ChangePlan): void {
    this.state.plans[plan.id] = plan;
  }

  /** Stage one entry write; returns a plan that must be applied. */
  async planSet(
    scope: string,
    key: string,
    value: string,
    options: SetOptions = {},
  ): Promise<ChangePlan> {
    await this.ready();
    const id = normalizeScopeId(scope);
    const node = ensureScope(this.state, id);
    if (node.readOnly) {
      throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
    }
    const entry = createEntry(key, value, options);
    const nextEntries = applyOps(this.state.entries[id] ?? {}, [{ op: "set", entry }]);
    const diff = this.diffFor(id, nextEntries);
    const plan = createPlan(
      this.state,
      id,
      [{ op: "set", entry }],
      diff,
      options.actor ?? "tool:env_set",
      this.config.planTtlMs,
    );
    this.savePlan(plan);
    await this.store.save(this.state);
    return plan;
  }

  /** Stage one or more removals. */
  async planUnset(
    scope: string,
    keys: readonly string[],
    actor = "tool:env_unset",
  ): Promise<ChangePlan> {
    await this.ready();
    const id = normalizeScopeId(scope);
    const node = ensureScope(this.state, id);
    if (node.readOnly) {
      throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
    }
    const ops: EnvOp[] = keys.map((key) => ({ op: "unset" as const, key: validateKey(key) }));
    const nextEntries = applyOps(this.state.entries[id] ?? {}, ops);
    const diff = this.diffFor(id, nextEntries);
    const plan = createPlan(this.state, id, ops, diff, actor, this.config.planTtlMs);
    this.savePlan(plan);
    await this.store.save(this.state);
    return plan;
  }

  /** Compute the diff a patch would produce without storing a plan. */
  async preview(
    scope: string,
    patch: Record<string, string | null>,
    options: SetOptions = {},
  ): Promise<DiffItem[]> {
    await this.ready();
    const id = normalizeScopeId(scope);
    ensureScope(this.state, id);
    const ops: EnvOp[] = Object.entries(patch).map(([key, value]) =>
      value === null
        ? { op: "unset" as const, key: validateKey(key) }
        : { op: "set" as const, entry: createEntry(key, value, options) },
    );
    return this.diffFor(id, applyOps(this.state.entries[id] ?? {}, ops));
  }

  /** Snapshots, newest first. */
  async snapshots(scope?: string): Promise<Snapshot[]> {
    await this.ready();
    const id = scope ? normalizeScopeId(scope) : undefined;
    return Object.values(this.state.snapshots)
      .filter((snapshot) => (id ? snapshot.scope === id : true))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Ledger of PATH segments managed in one scope. */
  async ledger(scope: string): Promise<PathLedger> {
    await this.ready();
    return structuredClone(
      this.state.ledgers[normalizeScopeId(scope)] ?? { managed: {}, order: [] },
    );
  }

  /** Stage several entry writes in one revision-safe plan. */
  async planBatch(
    scope: string,
    values: Record<string, string>,
    options: SetOptions & { managed?: Record<string, string>; order?: readonly string[] } = {},
  ): Promise<ChangePlan> {
    await this.ready();
    const id = normalizeScopeId(scope);
    const node = ensureScope(this.state, id);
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
    if (options.managed) {
      const previous = this.state.ledgers[id] ?? { managed: {}, order: [] };
      this.state.ledgers[id] = {
        managed: { ...previous.managed, ...options.managed },
        order: [
          ...new Set([...previous.order, ...(options.order ?? Object.keys(options.managed))]),
        ],
      };
    }
    const nextEntries = applyOps(this.state.entries[id] ?? {}, ops);
    const diff = this.diffFor(id, nextEntries);
    const plan = createPlan(
      this.state,
      id,
      ops,
      diff,
      options.actor ?? "tool:env_set",
      this.config.planTtlMs,
    );
    this.savePlan(plan);
    await this.store.save(this.state);
    return plan;
  }

  /** Stage a PATH rewrite that replaces managed segments. */
  async planPath(
    scope: string,
    value: string,
    managed: Record<string, string>,
    order: readonly string[],
    actor = "tool:runtime_use",
  ): Promise<ChangePlan> {
    await this.ready();
    const id = normalizeScopeId(scope);
    ensureScope(this.state, id);
    const entry = createEntry("PATH", value, { kind: "path", strategy: "replace", actor });
    const previous = this.state.ledgers[id] ?? { managed: {}, order: [] };
    this.state.ledgers[id] = {
      managed: { ...previous.managed, ...managed },
      order: [...new Set([...previous.order, ...order])],
    };
    const nextEntries = applyOps(this.state.entries[id] ?? {}, [{ op: "set", entry }]);
    const diff = this.diffFor(id, nextEntries);
    const plan = createPlan(
      this.state,
      id,
      [{ op: "set", entry }],
      diff,
      actor,
      this.config.planTtlMs,
    );
    this.savePlan(plan);
    await this.store.save(this.state);
    return plan;
  }

  /** Read a staged plan. */
  async getPlan(planId: string): Promise<ChangePlan> {
    await this.ready();
    const plan = this.state.plans[planId];
    if (!plan) throw new EnvError(ErrorCode.planExpired, `plan not found: ${planId}`);
    return plan;
  }

  /** Apply a staged plan. */
  async apply(planId: string, actor = "tool:env_apply"): Promise<ApplyResult> {
    await this.ready();
    const plan = this.state.plans[planId];
    if (!plan) throw new EnvError(ErrorCode.planExpired, `plan not found: ${planId}`);
    if (new Date(plan.expiresAt).getTime() < this.now().getTime()) {
      delete this.state.plans[planId];
      await this.store.save(this.state);
      throw new EnvError(ErrorCode.planExpired, `plan expired: ${planId}`);
    }
    const current = this.state.revisions[plan.scope] ?? 0;
    if (current !== plan.baseRevision) {
      throw new EnvError(
        ErrorCode.conflictRevision,
        `scope changed since the plan was created (expected ${plan.baseRevision}, got ${current})`,
      );
    }

    const before = this.state.entries[plan.scope] ?? {};
    const snapshot = this.takeSnapshot(plan.scope, before);
    const next = applyOps(before, plan.ops);
    this.state.entries[plan.scope] = next;
    this.state.revisions[plan.scope] = current + 1;
    delete this.state.plans[planId];

    this.state.seq += 1;
    this.state.journal.push({
      seq: this.state.seq,
      ts: this.stamp(),
      op: "apply",
      scope: plan.scope,
      before: snapshot,
      after: plan.ops.map((op) => (op.op === "set" ? op.entry.key : op.key)).join(","),
      actor,
      result: "ok",
      warnings: [],
    });
    if (this.state.journal.length > this.config.journalLimit) {
      this.state.journal = this.state.journal.slice(-this.config.journalLimit);
    }
    await this.store.save(this.state);
    this.emit("env/changed", {
      scope: plan.scope,
      keys: plan.ops.map((op) => (op.op === "set" ? op.entry.key : op.key)),
      revision: this.state.revisions[plan.scope],
      op: "apply",
    });
    return {
      scope: plan.scope,
      revision: this.state.revisions[plan.scope] ?? 0,
      applied: plan.ops.filter((op) => op.op === "set").length,
      skipped: 0,
      diff: plan.diff,
    };
  }

  private emit(name: string, payload: unknown): void {
    const ctx = this.ctx as unknown as { emit?: (name: string, payload: unknown) => void };
    try {
      ctx.emit?.(name, payload);
    } catch {
      // Events are advisory; a listener failure must not fail a committed write.
    }
  }

  private takeSnapshot(scope: ScopeId, entries: Record<string, EnvEntry>): string {
    const ref = `${this.stamp().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
    const snapshot: Snapshot = {
      ref,
      scope,
      revision: this.state.revisions[scope] ?? 0,
      createdAt: this.stamp(),
      entries: structuredClone(entries),
      ledger: structuredClone(this.state.ledgers[scope] ?? { managed: {}, order: [] }),
    };
    this.state.snapshots[ref] = snapshot;
    const refs = Object.values(this.state.snapshots)
      .filter((item) => item.scope === scope)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    while (refs.length > this.config.maxSnapshots) {
      const oldest = refs.shift();
      if (oldest) delete this.state.snapshots[oldest.ref];
    }
    return ref;
  }

  /** Restore one snapshot. */
  async rollback(ref: string): Promise<ApplyResult> {
    await this.ready();
    const snapshot = this.state.snapshots[ref];
    if (!snapshot) throw new EnvError(ErrorCode.snapshotMissing, `snapshot not found: ${ref}`);
    const scope = snapshot.scope;
    const current = this.state.entries[scope] ?? {};
    const diff = this.diffFor(scope, snapshot.entries);
    this.state.entries[scope] = structuredClone(snapshot.entries);
    if (snapshot.ledger) this.state.ledgers[scope] = structuredClone(snapshot.ledger);
    this.state.revisions[scope] = (this.state.revisions[scope] ?? 0) + 1;
    this.state.seq += 1;
    this.state.journal.push({
      seq: this.state.seq,
      ts: this.stamp(),
      op: "rollback",
      scope,
      before: ref,
      after: String(this.state.revisions[scope]),
      actor: "tool:env_rollback",
      result: "ok",
      warnings: [],
    });
    await this.store.save(this.state);
    this.emit("env/changed", {
      scope,
      keys: Object.keys(current),
      revision: this.state.revisions[scope],
      op: "rollback",
    });
    return {
      scope,
      revision: this.state.revisions[scope] ?? 0,
      applied: Object.keys(snapshot.entries).length,
      skipped: 0,
      diff,
    };
  }

  /** Run diagnostics for one scope or every scope. */
  async diagnose(scope?: string): Promise<Diagnostic[]> {
    await this.ready();
    if (scope) return diagnoseScope(this.state, normalizeScopeId(scope));
    return diagnoseAll(this.state);
  }

  /** Remove duplicate PATH segments in one scope. */
  async fixPath(scope: string): Promise<ChangePlan | undefined> {
    await this.ready();
    const id = normalizeScopeId(scope);
    const entries = this.state.entries[id] ?? {};
    const path = Object.values(entries).find((entry) => keyId(entry.key) === "PATH");
    if (!path) return undefined;
    const seen = new Set<string>();
    const segments = splitPath(path.value).filter((segment) => {
      const key = segment.trim().toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const next = joinPath(segments);
    if (next === path.value) return undefined;
    return this.planSet(id, "PATH", next, {
      kind: "path",
      strategy: "replace",
      actor: "tool:env_diagnose",
    });
  }

  /** Export visible values, redacted by default. */
  async export(
    scope: string,
    includeSecrets = false,
  ): Promise<{
    scope: ScopeId;
    scopes: ScopeId[];
    values: Record<string, string>;
    redacted: boolean;
  }> {
    await this.ready();
    const id = normalizeScopeId(scope);
    const resolved = await this.resolve(id);
    const values: Record<string, string> = {};
    let redacted = false;
    for (const [key, value] of Object.entries(resolved.values)) {
      if (value.secret && !includeSecrets) {
        values[key] = "****";
        redacted = true;
      } else {
        values[key] = value.value;
      }
    }
    return {
      scope: id,
      scopes: scopeChain(this.state, id).map((node) => node.id),
      values,
      redacted,
    };
  }

  /** Raw entry map of one scope, used by providers before writing. */
  async rawEntries(scope: string): Promise<Record<string, EnvEntry>> {
    await this.ready();
    return structuredClone(this.state.entries[normalizeScopeId(scope)] ?? {});
  }

  /** Replace one scope's entries after an external provider succeeded. */
  async commitExternal(scope: string, values: Record<string, string>): Promise<number> {
    await this.ready();
    const id = normalizeScopeId(scope);
    const entries: Record<string, EnvEntry> = {};
    for (const [key, value] of Object.entries(values)) {
      entries[key] = createEntry(key, value, { actor: "provider" });
    }
    this.state.entries[id] = entries;
    this.state.revisions[id] = (this.state.revisions[id] ?? 0) + 1;
    await this.store.save(this.state);
    return this.state.revisions[id] ?? 0;
  }

  /** Resolved values as a plain map, for child-process environments. */
  async resolvedMap(scope: string): Promise<Record<string, string>> {
    const resolved = await this.resolve(scope);
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(resolved.values)) out[key] = value.value;
    return out;
  }

  /** Release the store; called by the plugin disposer. */
  async dispose(): Promise<void> {
    await this.store.close?.();
  }
}
