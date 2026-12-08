import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { Service, type Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { EnvError, ErrorCode } from "./errors.js";
import { diagnoseAll, diagnoseScope } from "./diagnose.js";
import { parseEnvFile } from "./envfile.js";
import { resolveLayers } from "./merge.js";
import { applyOps, createEntry, createPlan, diffValues, validateKey } from "./plan.js";
import { isWindowsPlatform, joinPath, keyId, normalizeSegment, splitPath } from "./path.js";
import { matchProjectScope } from "./project.js";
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
  JournalRecord,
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
  /** Allow plans in the machine-wide `sys` scope (still needs an elevated provider). */
  allowSystemWrite?: boolean;
}

/** Schemastery schema of {@link Config}. */
export const Config: Schema<Config> = Schema.object({
  dataDir: Schema.string(),
  storageBackend: Schema.string().default("json"),
  defaultProjectFile: Schema.string().default(".dshenv.toml"),
  planTtlMs: Schema.natural().default(600_000),
  maxSnapshots: Schema.natural().default(5),
  journalLimit: Schema.natural().default(1000),
  allowSystemWrite: Schema.boolean().default(false),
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
    const sys = ensureScope(this.state, "sys");
    sys.readOnly = this.config.allowSystemWrite !== true;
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

  /**
   * Register or update a project scope with a directory root and optional
   * relative globs. The deepest matching root wins during resolution.
   */
  async bindProject(
    name: string,
    origin: string,
    globs: readonly string[] = [],
  ): Promise<ScopeNode> {
    await this.ready();
    const id = normalizeScopeId(`project:${name}`);
    const node = ensureScope(this.state, id);
    node.origin = origin;
    node.globs = globs.map((glob) => glob.trim()).filter((glob) => glob.length > 0);
    node.label = name;
    this.state.revisions[id] = (this.state.revisions[id] ?? 0) + 1;
    await this.store.save(this.state);
    return structuredClone(node);
  }

  /** Project scopes with a registered directory root. */
  async projects(): Promise<ScopeNode[]> {
    await this.ready();
    return Object.values(this.state.scopes)
      .filter((node) => node.kind === "project" && node.origin)
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((node) => structuredClone(node));
  }

  /** Deepest project scope matching one working directory. */
  async projectFor(cwd: string): Promise<ScopeNode | undefined> {
    await this.ready();
    const match = matchProjectScope(this.state, cwd);
    return match ? structuredClone(match) : undefined;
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

  /** Stage an arbitrary set of validated operations in one revision-safe plan. */
  async planOps(scope: string, ops: EnvOp[], actor = "tool:env_fix"): Promise<ChangePlan> {
    await this.ready();
    const id = normalizeScopeId(scope);
    const node = ensureScope(this.state, id);
    if (node.readOnly) {
      throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
    }
    const nextEntries = applyOps(this.state.entries[id] ?? {}, ops);
    const diff = this.diffFor(id, nextEntries);
    const plan = createPlan(this.state, id, ops, diff, actor, this.config.planTtlMs);
    this.savePlan(plan);
    await this.store.save(this.state);
    return plan;
  }

  /** Parse a `.env` document and stage every record as one plan. */
  async importEnv(
    scope: string,
    content: string,
    options: SetOptions & { actor?: string } = {},
  ): Promise<{ plan: ChangePlan; count: number; keys: string[] }> {
    const records = parseEnvFile(content);
    if (records.length === 0) {
      throw new EnvError(ErrorCode.valueInvalid, "no KEY=VALUE records found in the document");
    }
    const values = Object.fromEntries(records.map((row) => [row.key, row.value]));
    const plan = await this.planBatch(scope, values, {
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
  async fixIssues(scope: string): Promise<{ plan?: ChangePlan; actions: string[] }> {
    await this.ready();
    const id = normalizeScopeId(scope);
    const node = ensureScope(this.state, id);
    if (node.readOnly) {
      throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
    }
    const actions: string[] = [];
    const ops: EnvOp[] = [];
    const entries = this.state.entries[id] ?? {};

    const seen = new Map<string, string>();
    for (const entry of Object.values(entries).sort((a, b) => a.key.localeCompare(b.key))) {
      const normalized = keyId(entry.key);
      const first = seen.get(normalized);
      if (first !== undefined && first !== entry.key) {
        ops.push({ op: "unset", key: entry.key });
        actions.push(`remove case-duplicate key ${entry.key} (keeping ${first})`);
      } else {
        seen.set(normalized, entry.key);
      }
    }

    const pathEntry = Object.values(entries).find((entry) => keyId(entry.key) === "PATH");
    if (pathEntry) {
      const ledger = this.state.ledgers[id] ?? { managed: {}, order: [] };
      const missing: string[] = [];
      for (const [runtimeId, segment] of Object.entries(ledger.managed)) {
        if (!existsSync(segment)) {
          missing.push(segment);
          delete ledger.managed[runtimeId];
          ledger.order = ledger.order.filter((item) => item !== runtimeId);
          actions.push(`drop dangling PATH ledger entry for ${runtimeId}: ${segment}`);
        }
      }
      this.state.ledgers[id] = ledger;
      const windows = isWindowsPlatform();
      const seenSegments = new Set<string>();
      const kept = splitPath(pathEntry.value).filter((segment) => {
        const normalized = normalizeSegment(segment, windows);
        if (!normalized || seenSegments.has(normalized)) {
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
          entry: createEntry("PATH", next, {
            kind: "path",
            strategy: "replace",
            actor: "tool:env_fix",
          }),
        });
      }
    }

    if (ops.length === 0) return { actions };
    const plan = await this.planOps(id, ops, "tool:env_fix");
    return { plan, actions };
  }

  /** Recent audit records, newest first. */
  async journal(options: { scope?: string; op?: string; limit?: number } = {}): Promise<{
    records: JournalRecord[];
    total: number;
    summary: { byOp: Record<string, number>; byScope: Record<string, number>; lastAt?: string };
  }> {
    await this.ready();
    const scope = options.scope ? normalizeScopeId(options.scope) : undefined;
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
    const all = this.state.journal.filter(
      (record) =>
        (scope ? record.scope === scope || record.scope.startsWith(`${scope}:`) : true) &&
        (options.op ? record.op === options.op : true),
    );
    const byOp: Record<string, number> = {};
    const byScope: Record<string, number> = {};
    for (const record of this.state.journal) {
      byOp[record.op] = (byOp[record.op] ?? 0) + 1;
      byScope[record.scope] = (byScope[record.scope] ?? 0) + 1;
    }
    return {
      records: all.slice(-limit).reverse(),
      total: all.length,
      summary: { byOp, byScope, lastAt: this.state.journal.at(-1)?.ts },
    };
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
    const keys = plan.ops.map((op) => (op.op === "set" ? op.entry.key : op.key));

    this.state.seq += 1;
    this.state.journal.push({
      seq: this.state.seq,
      ts: this.stamp(),
      op: "apply",
      scope: plan.scope,
      before: snapshot,
      after: keys.join(","),
      actor,
      result: "ok",
      warnings: [],
      keys,
      diff: plan.diff,
    });
    if (this.state.journal.length > this.config.journalLimit) {
      this.state.journal = this.state.journal.slice(-this.config.journalLimit);
    }
    await this.store.save(this.state);
    this.emit("env/changed", {
      scope: plan.scope,
      keys,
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
      keys: diff.filter((row) => row.action !== "unchanged").map((row) => row.key),
      diff,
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
    refs: Record<string, string>;
    redacted: boolean;
  }> {
    await this.ready();
    const id = normalizeScopeId(scope);
    const resolved = await this.resolve(id);
    const values: Record<string, string> = {};
    const refs: Record<string, string> = {};
    let redacted = false;
    for (const [key, value] of Object.entries(resolved.values)) {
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
      scopes: scopeChain(this.state, id).map((node) => node.id),
      values,
      refs,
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
