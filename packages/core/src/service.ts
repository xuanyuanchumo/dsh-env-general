import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Service, type Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { EnvError, ErrorCode } from "./errors.js";
import { diagnoseAll, diagnoseScope } from "./diagnose.js";
import { parseEnvFile } from "./envfile.js";
import { resolveLayers } from "./merge.js";
import { applyOps, createEntry, createPlan, diffValues, validateKey } from "./plan.js";
import { isWindowsPlatform, joinPath, keyId, normalizeSegment, splitPath } from "./path.js";
import { matchProjectScope } from "./project.js";
import { discoverProjectFile, type ProjectFileInfo } from "./project-file.js";
import { watchProjectDirs, type ProjectWatchHandle } from "./project-watch.js";
import { ensureScope, normalizeScopeId, resolveScopeId, scopeChain } from "./scopes.js";
import {
  FileStateStore,
  defaultDataDir,
  openKvStore,
  type BlobStore,
  type StateStore,
} from "./store.js";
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
  ProjectActivation,
  ProjectActivationPreview,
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
  /** Snapshot files kept per scope. */
  maxSnapshots: number;
  /** Journal records kept in memory. */
  journalLimit: number;
  /** Archived journal segments kept on disk (oldest are pruned first). */
  journalMaxSegments: number;
  /** Drop archived journal segments older than this many days; 0 disables the age check. */
  journalRetentionDays: number;
  /**
   * Deprecated compatibility key. Machine writes are now enabled only from
   * the panel for the current session; this value is accepted but ignored.
   */
  allowSystemWrite?: boolean;
  /** Named profile (for example `desktop`) inserted into session/project chains. */
  activeProfile?: string;
  /** Named session inserted into project chains. */
  activeSession?: string;
  /** Follow the host session working directory and bind/clear the active project automatically. */
  autoProjectActivation?: boolean;
}

/** Schemastery schema of {@link Config}. */
export const Config: Schema<Config> = Schema.object({
  dataDir: Schema.string(),
  storageBackend: Schema.string().default("json"),
  defaultProjectFile: Schema.string().default(".dshenv.toml"),
  planTtlMs: Schema.natural().default(600_000),
  maxSnapshots: Schema.natural().default(5),
  journalLimit: Schema.natural().default(1000),
  journalMaxSegments: Schema.natural().default(50),
  journalRetentionDays: Schema.natural().default(30),
  allowSystemWrite: Schema.boolean().default(false),
  activeProfile: Schema.string(),
  activeSession: Schema.string(),
  autoProjectActivation: Schema.boolean().default(true),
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

/** Result of registering a project marker watcher. */
export interface ProjectWatchView {
  cwd: string;
  file?: ProjectFileInfo;
  root?: string;
  watching: true;
  directories: string[];
  reused: boolean;
}

/** Engine API exposed as `ctx.envCore`. */
export class EnvService extends Service {
  readonly config: Config;
  private store: StateStore;
  private blobs: BlobStore | undefined;
  private readonly dataDir: string;
  private state!: EnvState;
  private readonly now: () => Date;
  private initialized = false;
  private readonly initPromise: Promise<void>;
  private readonly projectWatches = new Map<string, ProjectWatchHandle>();
  private journalChecked = false;
  private readonly journalDeletes: string[] = [];
  /** Session-only human opt-in for machine-wide writes; never persisted. */
  private machineWrite = false;

  constructor(ctx: Context, config: Config, deps: EnvServiceDeps = {}) {
    super(ctx, "envCore");
    this.config = config;
    this.now = deps.now ?? (() => new Date());
    const dataDir = config.dataDir ?? defaultDataDir();
    this.dataDir = dataDir;
    this.store = deps.store ?? new FileStateStore(dataDir);
    this.blobs = this.store.blobs;
    this.initPromise = this.init(deps.store !== undefined, config.storageBackend);
  }

  private async init(hasExplicitStore: boolean, backendName: string): Promise<void> {
    if (!hasExplicitStore) {
      const ctx = this.ctx as unknown as {
        get?: (name: string) => Parameters<typeof openKvStore>[0] | undefined;
      };
      const storage = ctx.get?.("storage");
      if (storage) {
        const kv = await openKvStore(storage, backendName, this.dataDir);
        if (kv) {
          this.store = kv;
          this.blobs = kv.blobs;
        }
      }
    }
    this.state = await this.store.load();
    let changed = this.purgeSessions();
    // A plan that was staged but never applied must not accumulate across
    // restarts. Ten-minute TTLs make this a bounded, cheap sweep.
    if (this.prunePlans()) changed = true;
    if (changed) await this.store.save(this.state);
    this.initialized = true;
  }

  /** Drop plans whose TTL elapsed before this process started. */
  private prunePlans(): boolean {
    const now = this.now().getTime();
    let removed = false;
    for (const [planId, plan] of Object.entries(this.state.plans)) {
      const expires = Date.parse(plan.expiresAt);
      if (Number.isFinite(expires) && expires < now) {
        delete this.state.plans[planId];
        removed = true;
      }
    }
    return removed;
  }

  /** Active named scopes configured for this mount. */
  private activeScopes(): { profile?: string; session?: string } {
    return { profile: this.config.activeProfile, session: this.config.activeSession };
  }

  /** Resolve the public `project` alias against the active project marker. */
  private scopeId(scope: string): ScopeId {
    return resolveScopeId(this.state, scope);
  }

  /**
   * Session scopes are process-local by contract. Drop any that survived a
   * previous process before the engine becomes visible.
   */
  private purgeSessions(): boolean {
    let removed = false;
    for (const [id, node] of Object.entries(this.state.scopes)) {
      if (node.kind !== "session") continue;
      delete this.state.scopes[id];
      delete this.state.entries[id];
      delete this.state.revisions[id];
      delete this.state.ledgers[id];
      for (const planId of Object.keys(this.state.plans)) {
        if (this.state.plans[planId]?.scope === id) delete this.state.plans[planId];
      }
      for (const [ref, snapshot] of Object.entries(this.state.snapshots)) {
        if (snapshot.scope === id) delete this.state.snapshots[ref];
      }
      removed = true;
    }
    return removed;
  }

  /** Resolve after the state document is loaded. */
  async ready(): Promise<void> {
    await this.initPromise;
    if (!this.initialized)
      throw new EnvError(ErrorCode.stateInconsistent, "engine failed to initialize");
    const sys = ensureScope(this.state, "sys");
    sys.readOnly = !this.machineWriteAllowed();
    this.validateJournal();
  }

  /** Whether machine-level writes are allowed in this session (panel opt-in only). */
  machineWriteAllowed(): boolean {
    return this.machineWrite === true;
  }

  /** Whether the session-only panel opt-in is active. */
  machineWriteEnabled(): boolean {
    return this.machineWrite === true;
  }

  /**
   * Toggle the session-only machine-write opt-in. The panel calls this only
   * after an explicit human confirmation and elevation check; no tool exposes
   * it, and restarting the process always returns to the default-off state.
   */
  async setMachineWriteEnabled(enabled: boolean): Promise<{ enabled: boolean }> {
    await this.ready();
    const next = enabled === true;
    if (this.machineWrite !== next) {
      this.machineWrite = next;
      // Invalidate scope-derived caches (the overview includes sys readOnly).
      this.state.revisions["sys"] = (this.state.revisions["sys"] ?? 0) + 1;
    }
    const sys = ensureScope(this.state, "sys");
    sys.readOnly = !this.machineWriteAllowed();
    return { enabled: this.machineWrite };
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
    const id = this.scopeId(scope);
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

  /** Read the nearest `.dshenv.toml` without changing state. */
  async discoverProject(
    cwd: string,
    fileName = this.config.defaultProjectFile,
  ): Promise<ProjectFileInfo | undefined> {
    await this.ready();
    return discoverProjectFile(cwd, fileName);
  }

  /**
   * Describe what activating the nearest marker would change, without binding
   * the project, writing entries, starting a watcher or touching
   * `activeProject`. The panel uses this to show a diff before committing.
   */
  async previewProjectActivation(
    cwd: string,
    options: { fileName?: string } = {},
  ): Promise<ProjectActivationPreview> {
    await this.ready();
    const normalized = resolve(cwd);
    const found = await this.discoverProject(normalized, options.fileName);
    if (!found) {
      return {
        cwd: normalized,
        found: false,
        bound: false,
        active: false,
        managed: [],
        set: [],
        unset: [],
        manual: 0,
      };
    }
    const scopeId = normalizeScopeId(`project:${found.name}`);
    const existing = this.state.scopes[scopeId];
    const entries = this.state.entries[scopeId] ?? {};
    const entryIds = new Set(Object.keys(entries).map((key) => keyId(key)));
    const managed = existing?.managed
      ? [...existing.managed]
      : Object.values(entries)
          .filter((entry) => entry.updatedBy === "project-file")
          .map((entry) => entry.key);
    const managedIds = new Set(managed.map((key) => keyId(key)));
    const nextIds = new Set(Object.keys(found.env).map((key) => keyId(key)));
    const unset = managed.filter((key) => !nextIds.has(keyId(key)));
    const set = Object.keys(found.env).map((key) => ({
      key,
      value: found.env[key]!,
      action: (entryIds.has(keyId(key)) ? "update" : "add") as "add" | "update",
    }));
    const manual = Object.values(entries).filter(
      (entry) => !managedIds.has(keyId(entry.key)) && !nextIds.has(keyId(entry.key)),
    ).length;
    let conflict: string | undefined;
    if (existing?.origin && !this.sameProjectRoot(existing.origin, found.root)) {
      conflict = `project:${found.name} is already bound to ${existing.origin}; change [project].name in ${found.file}`;
    }
    return {
      cwd: normalized,
      found: true,
      file: found.file,
      root: found.root,
      name: found.name,
      scope: scopeId,
      globs: found.globs,
      env: { ...found.env },
      bound: Boolean(existing),
      active: this.state.activeProject?.scope === scopeId,
      conflict,
      managed,
      set,
      unset,
      manual,
    };
  }

  /**
   * Bind the scope described by the nearest marker and copy its `[env]` entries
   * into the project scope. Only project configuration is written; the OS is
   * not touched. `apply:false` returns the plan without committing it.
   */
  async activateProject(
    cwd: string,
    options: { fileName?: string; apply?: boolean; watch?: boolean } = {},
  ): Promise<{
    project: ScopeNode;
    file: ProjectFileInfo;
    plan?: ChangePlan;
    applied?: ApplyResult;
    active: ProjectActivation;
  }> {
    await this.ready();
    const found = await this.discoverProject(cwd, options.fileName);
    if (!found) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `no ${options.fileName ?? this.config.defaultProjectFile} found from ${cwd}`,
      );
    }
    const scopeId = normalizeScopeId(`project:${found.name}`);
    const existing = this.state.scopes[scopeId];
    const sameOrigin =
      existing?.origin &&
      (isWindowsPlatform()
        ? resolve(existing.origin).toLowerCase() === found.root.toLowerCase()
        : resolve(existing.origin) === found.root);
    if (existing?.origin && !sameOrigin) {
      throw new EnvError(
        ErrorCode.stateInconsistent,
        `project:${found.name} is already bound to ${existing.origin}; change [project].name in ${found.file}`,
      );
    }
    const node = await this.bindProject(found.name, found.root, found.globs);
    let plan: ChangePlan | undefined;
    let applied: ApplyResult | undefined;
    const enabled = Object.keys(found.env);
    const previousManaged =
      existing?.managed ??
      Object.values(this.state.entries[scopeId] ?? {})
        .filter((entry) => entry.updatedBy === "project-file")
        .map((entry) => entry.key);
    const nextIds = new Set(enabled.map((key) => keyId(key)));
    const stale = previousManaged.filter((key) => !nextIds.has(keyId(key)));
    const ops: EnvOp[] = [
      ...enabled.map((key) => ({
        op: "set" as const,
        entry: createEntry(key, found.env[key]!, {
          actor: "project-file",
          kind: keyId(key) === "PATH" ? "path" : undefined,
          strategy: keyId(key) === "PATH" ? "replace" : undefined,
        }),
      })),
      ...stale.map((key) => ({ op: "unset" as const, key, exact: true })),
    ];
    if (ops.length > 0) {
      plan = await this.planOps(node.id, ops, "project-file");
      if (options.apply !== false) applied = await this.apply(plan.id, "project-file");
    }
    if (options.apply !== false) {
      // Only keys still declared by the marker remain plugin-managed. Manual
      // project entries are preserved because they were never in this list.
      // bindProject returns a clone, so update the node held by state.
      const stored = ensureScope(this.state, node.id);
      stored.managed = enabled;
      await this.store.save(this.state);
    }
    const active: ProjectActivation = {
      scope: node.id,
      file: found.file,
      cwd: resolve(cwd),
      activatedAt: this.now().toISOString(),
    };
    this.state.activeProject = active;
    await this.store.save(this.state);
    if (options.watch !== false) {
      // Activating a project opts into marker watching. The watcher only files
      // events; it never opens a second watcher when `refreshProject` re-enters.
      await this.watchProject(cwd, {
        fileName: options.fileName,
        apply: options.apply !== false,
      });
    }
    return {
      project: structuredClone(node),
      file: found,
      plan,
      applied,
      active,
    };
  }

  /**
   * Watch the activated marker and its ancestors. The callback re-reads the
   * nearest marker, rebinds the project and applies its `[env]` entries. This
   * is the portable substitute for a host cwd event: a marker edit is visible
   * while the panel stays open, and a newly created marker is picked up from
   * any watched parent.
   */
  async watchProject(
    cwd: string,
    options: { fileName?: string; apply?: boolean; debounceMs?: number } = {},
  ): Promise<ProjectWatchView> {
    await this.ready();
    const root = resolve(cwd);
    const fileName = options.fileName ?? this.config.defaultProjectFile;
    const existing = this.projectWatches.get(root);
    if (existing) {
      const found = await this.discoverProject(root, fileName);
      return {
        cwd: root,
        file: found,
        root: found?.root,
        watching: true,
        directories: [...existing.directories],
        reused: true,
      };
    }
    const handle = watchProjectDirs(root, {
      fileName,
      debounceMs: options.debounceMs,
      onChange: (changed) => {
        void this.refreshProject(changed, {
          fileName,
          apply: options.apply !== false,
        });
      },
    });
    this.projectWatches.set(root, handle);
    const found = await this.discoverProject(root, fileName);
    return {
      cwd: root,
      file: found,
      root: found?.root,
      watching: true,
      directories: [...handle.directories],
      reused: false,
    };
  }

  /** Stop watching one directory. Returns false when no watcher was installed. */
  async unwatchProject(cwd: string): Promise<{ cwd: string; watching: false; removed: boolean }> {
    await this.ready();
    const root = resolve(cwd);
    const handle = this.projectWatches.get(root);
    if (!handle) return { cwd: root, watching: false, removed: false };
    handle.close();
    this.projectWatches.delete(root);
    return { cwd: root, watching: false, removed: true };
  }

  /** Clear the active project without deleting its scope or entries. */
  async deactivateProject(): Promise<boolean> {
    await this.ready();
    const active = this.state.activeProject;
    if (!active) return false;
    await this.unwatchProject(active.cwd);
    delete this.state.activeProject;
    await this.store.save(this.state);
    return true;
  }

  /**
   * Align the active project with one host working directory. A marker found
   * from `cwd` activates the project; leaving every marker clears the active
   * project while keeping the project scope for later reuse. This method never
   * throws for a missing marker, so a host pre-step hook can call it directly.
   */
  async syncProjectDirectory(
    cwd: string,
    options: { fileName?: string; apply?: boolean; watch?: boolean } = {},
  ): Promise<{
    action: "activated" | "deactivated" | "unchanged" | "none";
    cwd: string;
    active?: ProjectActivation;
    file?: ProjectFileInfo;
    previous?: ProjectActivation;
  }> {
    await this.ready();
    const normalized = resolve(cwd);
    const found = await this.discoverProject(normalized, options.fileName);
    const active = this.state.activeProject;
    if (!found) {
      if (!active) return { action: "none", cwd: normalized };
      await this.deactivateProject();
      return { action: "deactivated", cwd: normalized, previous: structuredClone(active) };
    }
    if (active && this.sameProjectRoot(dirname(active.file), found.root)) {
      return {
        action: "unchanged",
        cwd: normalized,
        active: structuredClone(active),
        file: found,
      };
    }
    const result = await this.activateProject(normalized, {
      fileName: options.fileName,
      apply: options.apply !== false,
      watch: options.watch !== false,
    });
    return { action: "activated", cwd: normalized, active: result.active, file: result.file };
  }

  private sameProjectRoot(left: string, right: string): boolean {
    return isWindowsPlatform()
      ? resolve(left).toLowerCase() === resolve(right).toLowerCase()
      : resolve(left) === resolve(right);
  }

  private async refreshProject(
    cwd: string,
    options: { fileName?: string; apply?: boolean },
  ): Promise<void> {
    try {
      const found = await this.discoverProject(cwd, options.fileName);
      if (!found) {
        const active = this.state.activeProject;
        if (active && this.sameProjectRoot(active.cwd, resolve(cwd))) {
          // The marker that established the active project disappeared. Close
          // the watcher and clear the binding so the next pre-step cannot keep
          // resolving the project alias against a deleted file.
          await this.deactivateProject();
        }
        this.emit("env/projectMissing", { cwd: resolve(cwd) });
        return;
      }
      const result = await this.activateProject(cwd, {
        fileName: options.fileName,
        apply: options.apply !== false,
        watch: false,
      });
      this.emit("env/projectActivated", result.active);
    } catch (error) {
      this.emit("env/projectError", {
        cwd: resolve(cwd),
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Last project activated from a marker file. */
  async currentProject(): Promise<{
    active?: ProjectActivation;
    project?: ScopeNode;
    file?: ProjectFileInfo;
  }> {
    await this.ready();
    const active = this.state.activeProject ? structuredClone(this.state.activeProject) : undefined;
    if (!active) return {};
    const node = this.state.scopes[active.scope];
    const file = await this.discoverProject(active.cwd);
    return {
      active,
      project: node ? structuredClone(node) : undefined,
      file,
    };
  }

  /** Resolve every visible value of a scope. */
  async resolve(scope: string, windows?: boolean): Promise<ResolveView> {
    await this.ready();
    const id = this.scopeId(scope);
    const chain = scopeChain(this.state, id, this.activeScopes());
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
  ): Promise<{
    scope: ScopeId;
    revision: number;
    entries: EntryView[];
    total: number;
    truncated: boolean;
  }> {
    await this.ready();
    const id = this.scopeId(scope);
    ensureScope(this.state, id);
    const normalizedPrefix = options.prefix ? keyId(options.prefix) : undefined;
    const all = Object.values(this.state.entries[id] ?? {})
      .filter((entry) => (normalizedPrefix ? keyId(entry.key).startsWith(normalizedPrefix) : true))
      .sort((a, b) => a.key.localeCompare(b.key));
    const requested = options.limit ?? 200;
    // A negative or non-finite limit must never turn into `slice(0, -1)`
    // (which silently drops the last row) or an unbounded read.
    const limit = Number.isFinite(requested) ? Math.max(0, Math.trunc(requested)) : 200;
    const sliced = all.slice(0, limit);
    const entries = sliced.map((entry) => this.toView(entry, options.reveal === true));
    return {
      scope: id,
      revision: this.state.revisions[id] ?? 0,
      entries,
      total: all.length,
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
    const id = this.scopeId(scope);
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
    return scopeChain(this.state, id, this.activeScopes()).map((node) => ({
      scope: node.id,
      entries: this.state.entries[node.id] ?? {},
    }));
  }

  private diffFor(scope: ScopeId, nextEntries: Record<string, EnvEntry>): DiffItem[] {
    const chain = scopeChain(this.state, scope, this.activeScopes());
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
    this.prunePlans();
    this.state.plans[plan.id] = plan;
  }

  /** Drop a staged plan without touching entries; returns whether it existed. */
  async discardPlan(planId: string): Promise<boolean> {
    await this.ready();
    if (!(planId in this.state.plans)) return false;
    delete this.state.plans[planId];
    await this.store.save(this.state);
    return true;
  }

  /** Stage one entry write; returns a plan that must be applied. */
  async planSet(
    scope: string,
    key: string,
    value: string,
    options: SetOptions = {},
  ): Promise<ChangePlan> {
    await this.ready();
    const id = this.scopeId(scope);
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
    const id = this.scopeId(scope);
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
    const id = this.scopeId(scope);
    ensureScope(this.state, id);
    const ops: EnvOp[] = Object.entries(patch).map(([key, value]) =>
      value === null
        ? { op: "unset" as const, key: validateKey(key) }
        : { op: "set" as const, entry: createEntry(key, value, options) },
    );
    return this.diffFor(id, applyOps(this.state.entries[id] ?? {}, ops));
  }

  /** Snapshots, newest first. Payloads are hydrated from their blobs. */
  async snapshots(scope?: string): Promise<Snapshot[]> {
    await this.ready();
    const id = scope ? this.scopeId(scope) : undefined;
    const rows = Object.values(this.state.snapshots)
      .filter((snapshot) => (id ? snapshot.scope === id : true))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return Promise.all(
      rows.map(async (snapshot) => {
        const hydrated = await this.readSnapshot(snapshot.ref, false);
        return hydrated ?? { ...snapshot, entries: {} };
      }),
    );
  }

  /** Ledger of PATH segments managed in one scope. */
  async ledger(scope: string): Promise<PathLedger> {
    await this.ready();
    return structuredClone(this.state.ledgers[this.scopeId(scope)] ?? { managed: {}, order: [] });
  }

  /** Stage several entry writes in one revision-safe plan. */
  async planBatch(
    scope: string,
    values: Record<string, string>,
    options: SetOptions & { managed?: Record<string, string>; order?: readonly string[] } = {},
  ): Promise<ChangePlan> {
    await this.ready();
    const id = this.scopeId(scope);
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
    let ledger: PathLedger | undefined;
    if (options.managed) {
      const previous = this.state.ledgers[id] ?? { managed: {}, order: [] };
      ledger = {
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
      ledger,
    );
    this.savePlan(plan);
    await this.store.save(this.state);
    return plan;
  }

  /** Stage an arbitrary set of validated operations in one revision-safe plan. */
  async planOps(
    scope: string,
    ops: EnvOp[],
    actor = "tool:env_fix",
    ledger?: PathLedger,
  ): Promise<ChangePlan> {
    await this.ready();
    const id = this.scopeId(scope);
    const node = ensureScope(this.state, id);
    if (node.readOnly) {
      throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
    }
    const nextEntries = applyOps(this.state.entries[id] ?? {}, ops);
    const diff = this.diffFor(id, nextEntries);
    const plan = createPlan(this.state, id, ops, diff, actor, this.config.planTtlMs, ledger);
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
    const id = this.scopeId(scope);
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
        ops.push({ op: "unset", key: entry.key, exact: true });
        actions.push(`remove case-duplicate key ${entry.key} (keeping ${first})`);
      } else {
        seen.set(normalized, entry.key);
      }
    }

    const pathEntry = Object.values(entries).find((entry) => keyId(entry.key) === "PATH");
    const ledger = structuredClone(this.state.ledgers[id] ?? { managed: {}, order: [] });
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
    const plan = await this.planOps(id, ops, "tool:env_fix", nextLedger);
    return { plan, actions };
  }

  /** Combine archived segments with the live journal window, sorted by seq. */
  private allJournal(): JournalRecord[] {
    const segments = Object.values(this.state.journalSegments ?? {}).flatMap(
      (segment) => segment.records ?? [],
    );
    return [...segments, ...this.state.journal].sort((left, right) => left.seq - right.seq);
  }

  /** Fail fast when persisted records skip a sequence number. */
  private validateJournal(): void {
    if (this.journalChecked) return;
    let previous: number | undefined;
    for (const record of this.allJournal()) {
      if (previous !== undefined && record.seq !== previous + 1) {
        throw new EnvError(
          ErrorCode.journalGap,
          `journal gap: expected seq ${previous + 1}, found ${record.seq}`,
        );
      }
      previous = record.seq;
    }
    this.journalChecked = true;
  }

  /** Append one record and move the oldest window into an immutable segment. */
  private appendJournal(record: JournalRecord): void {
    const last = this.allJournal().at(-1);
    if (last && record.seq !== last.seq + 1) {
      throw new EnvError(
        ErrorCode.journalGap,
        `journal gap: expected seq ${last.seq + 1}, got ${record.seq}`,
      );
    }
    this.state.journal.push(record);
    this.segmentJournal();
  }

  private segmentJournal(): void {
    const limit = Math.max(1, this.config.journalLimit);
    while (this.state.journal.length > limit) {
      const moved = this.state.journal.splice(0, this.state.journal.length - limit);
      const first = moved[0];
      const last = moved.at(-1);
      if (!first || !last) return;
      const segments = (this.state.journalSegments ??= {});
      const id = `${first.seq}-${last.seq}`;
      const existing = segments[id];
      if (existing) {
        existing.records?.push(...moved);
        existing.count = (existing.count ?? 0) + moved.length;
        existing.to = last.seq;
        // The mirror must be rewritten when a segment grows.
        delete existing.file;
      } else {
        segments[id] = {
          id,
          from: first.seq,
          to: last.seq,
          count: moved.length,
          records: moved,
        };
      }
    }
    this.pruneJournalSegments();
  }

  /** Drop archived segments beyond the count/age window; queue their files. */
  private pruneJournalSegments(): void {
    const segments = Object.values(this.state.journalSegments ?? {}).sort(
      (a, b) => a.from - b.from,
    );
    const max = Math.max(1, this.config.journalMaxSegments);
    const cutoff =
      this.config.journalRetentionDays > 0
        ? this.now().getTime() - this.config.journalRetentionDays * 86_400_000
        : undefined;
    const drop = (segment: (typeof segments)[number]): void => {
      if (segment.file) this.journalDeletes.push(segment.file);
      delete this.state.journalSegments?.[segment.id];
    };
    while (segments.length > max) {
      const oldest = segments.shift();
      if (oldest) drop(oldest);
    }
    if (cutoff !== undefined) {
      for (const segment of segments) {
        const stamp = segment.records?.[0]?.ts;
        if (!stamp) continue;
        if (new Date(stamp).getTime() < cutoff) drop(segment);
        else break;
      }
    }
  }

  /** Mirror archived segments to `<data>/journal/<id>.ndjson`; failures only warn. */
  private async flushJournal(): Promise<void> {
    this.pruneJournalSegments();
    if (this.blobs) {
      for (const segment of Object.values(this.state.journalSegments ?? {})) {
        if (segment.file || !segment.records || segment.records.length === 0) continue;
        try {
          const name = `journal/${segment.id}.ndjson`;
          await this.blobs.put(name, segment.records.map((row) => JSON.stringify(row)).join("\n"));
          segment.file = name;
          segment.count = segment.records.length;
        } catch {
          // Audit mirroring is advisory; the state document remains authoritative.
        }
      }
    }
    await this.deleteJournalFiles();
  }

  private async deleteJournalFiles(): Promise<void> {
    if (!this.blobs) {
      this.journalDeletes.length = 0;
      return;
    }
    for (const name of this.journalDeletes.splice(0)) {
      try {
        await this.blobs.delete(name);
      } catch {
        // Best-effort retention.
      }
    }
  }

  /** Recent audit records, newest first. Archived segments remain visible. */
  async journal(options: { scope?: string; op?: string; limit?: number } = {}): Promise<{
    records: JournalRecord[];
    total: number;
    summary: { byOp: Record<string, number>; byScope: Record<string, number>; lastAt?: string };
  }> {
    await this.ready();
    const scope = options.scope ? this.scopeId(options.scope) : undefined;
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
    const all = this.allJournal().filter(
      (record) =>
        (scope ? record.scope === scope || record.scope.startsWith(`${scope}:`) : true) &&
        (options.op ? record.op === options.op : true),
    );
    const byOp: Record<string, number> = {};
    const byScope: Record<string, number> = {};
    for (const record of this.allJournal()) {
      byOp[record.op] = (byOp[record.op] ?? 0) + 1;
      byScope[record.scope] = (byScope[record.scope] ?? 0) + 1;
    }
    return {
      records: all.slice(-limit).reverse(),
      total: all.length,
      summary: { byOp, byScope, lastAt: this.allJournal().at(-1)?.ts },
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
    const id = this.scopeId(scope);
    const node = ensureScope(this.state, id);
    if (node.readOnly) {
      throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
    }
    const entry = createEntry("PATH", value, { kind: "path", strategy: "replace", actor });
    const previous = this.state.ledgers[id] ?? { managed: {}, order: [] };
    const ledger: PathLedger = {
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
      ledger,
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
    const snapshot = await this.prepareSnapshot(plan.scope, before);
    const next = applyOps(before, plan.ops);
    this.state.entries[plan.scope] = next;
    this.state.revisions[plan.scope] = current + 1;
    if (plan.ledger) this.state.ledgers[plan.scope] = plan.ledger;
    delete this.state.plans[planId];
    const keys = plan.ops.map((op) => (op.op === "set" ? op.entry.key : op.key));

    this.state.seq += 1;
    this.appendJournal({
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
    await this.flushJournal();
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
      snapshotRef: snapshot,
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

  private snapshotBlob(snapshot: Snapshot): string {
    return `snapshots/${snapshot.digest ?? snapshot.ref}.json`;
  }

  private async readSnapshot(ref: string, required: false): Promise<Snapshot | undefined>;
  private async readSnapshot(ref: string, required: true): Promise<Snapshot>;
  private async readSnapshot(ref: string, required = true): Promise<Snapshot | undefined> {
    const snapshot = this.state.snapshots[ref];
    if (!snapshot) {
      if (!required) return undefined;
      throw new EnvError(ErrorCode.snapshotMissing, `snapshot not found: ${ref}`);
    }
    if (snapshot.entries) return structuredClone(snapshot);
    if (!this.blobs) {
      if (!required) return undefined;
      throw new EnvError(ErrorCode.snapshotMissing, `snapshot payload is unavailable: ${ref}`);
    }
    const text = await this.blobs.get(this.snapshotBlob(snapshot));
    if (!text) {
      if (!required) return undefined;
      throw new EnvError(ErrorCode.snapshotMissing, `snapshot payload is missing: ${ref}`);
    }
    const payload = JSON.parse(text) as {
      entries?: Record<string, EnvEntry>;
      ledger?: PathLedger;
    };
    return structuredClone({
      ...snapshot,
      entries: payload.entries ?? {},
      ledger: payload.ledger ?? snapshot.ledger,
    });
  }

  /**
   * Persist a content-addressed snapshot. Entries go to a blob when the store
   * provides one, keeping the state document small; otherwise they stay inline.
   */
  private async prepareSnapshot(
    scope: ScopeId,
    entries: Record<string, EnvEntry>,
  ): Promise<string> {
    const ledger = structuredClone(this.state.ledgers[scope] ?? { managed: {}, order: [] });
    const payload = JSON.stringify({
      scope,
      entries: Object.keys(entries)
        .sort()
        .map((key) => {
          const entry = entries[key]!;
          return [
            key,
            {
              value: entry.value,
              kind: entry.kind,
              strategy: entry.strategy,
              priority: entry.priority,
            },
          ];
        }),
      ledger: {
        managed: Object.keys(ledger.managed)
          .sort()
          .map((key) => [key, ledger.managed[key]]),
        order: ledger.order,
      },
    });
    const digest = createHash("sha256").update(payload).digest("hex");
    const ref = `snap-${digest.slice(0, 16)}`;
    const existing = this.state.snapshots[ref];
    if (existing) {
      if (existing.entries) return ref;
      if (this.blobs && (await this.blobs.get(this.snapshotBlob(existing))) !== undefined)
        return ref;
    }
    const createdAt = this.stamp();
    const base: Snapshot = {
      ref,
      digest,
      scope,
      revision: this.state.revisions[scope] ?? 0,
      createdAt,
      keyCount: Object.keys(entries).length,
      ledger,
    };
    if (this.blobs) {
      await this.blobs.put(this.snapshotBlob(base), JSON.stringify({ entries, ledger }));
      this.state.snapshots[ref] = base;
    } else {
      this.state.snapshots[ref] = { ...base, entries: structuredClone(entries) };
    }
    const refs = Object.values(this.state.snapshots)
      .filter((item) => item.scope === scope)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    while (refs.length > this.config.maxSnapshots) {
      const oldest = refs.shift();
      if (oldest) delete this.state.snapshots[oldest.ref];
    }
    await this.collectSnapshotBlobs();
    return ref;
  }

  /** Delete snapshot blobs that no scope metadata references any more. */
  private async collectSnapshotBlobs(): Promise<void> {
    if (!this.blobs) return;
    try {
      const referenced = new Set(
        Object.values(this.state.snapshots).map(
          (snapshot) => `snapshots/${snapshot.digest ?? snapshot.ref}.json`,
        ),
      );
      for (const name of await this.blobs.list("snapshots")) {
        if (!referenced.has(name)) await this.blobs.delete(name);
      }
    } catch {
      // GC is best-effort; a stale blob must not fail a committed write.
    }
  }

  /** Restore one snapshot. */
  async rollback(ref: string, actor = "tool:env_rollback"): Promise<ApplyResult> {
    await this.ready();
    const snapshot = await this.readSnapshot(ref, true);
    const entries = snapshot.entries ?? {};
    const scope = snapshot.scope;
    const current = this.state.entries[scope] ?? {};
    const diff = this.diffFor(scope, entries);
    this.state.entries[scope] = structuredClone(entries);
    if (snapshot.ledger) this.state.ledgers[scope] = structuredClone(snapshot.ledger);
    this.state.revisions[scope] = (this.state.revisions[scope] ?? 0) + 1;
    this.state.seq += 1;
    this.appendJournal({
      seq: this.state.seq,
      ts: this.stamp(),
      op: "rollback",
      scope,
      before: ref,
      after: String(this.state.revisions[scope]),
      actor,
      result: "ok",
      warnings: [],
      keys: diff.filter((row) => row.action !== "unchanged").map((row) => row.key),
      diff,
    });
    await this.flushJournal();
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
      applied: Object.keys(entries).length,
      skipped: 0,
      diff,
    };
  }

  /** Run diagnostics for one scope or every scope. */
  async diagnose(scope?: string): Promise<Diagnostic[]> {
    await this.ready();
    if (scope) return diagnoseScope(this.state, this.scopeId(scope), this.activeScopes());
    return diagnoseAll(this.state, this.activeScopes());
  }

  /** Remove duplicate PATH segments in one scope. */
  async fixPath(scope: string): Promise<ChangePlan | undefined> {
    await this.ready();
    const id = this.scopeId(scope);
    const entries = this.state.entries[id] ?? {};
    const path = Object.values(entries).find((entry) => keyId(entry.key) === "PATH");
    if (!path) return undefined;
    const windows = isWindowsPlatform();
    const seen = new Set<string>();
    const segments = splitPath(path.value).filter((segment) => {
      const key = normalizeSegment(segment, windows);
      if (!key || seen.has(key)) return false;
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
    const id = this.scopeId(scope);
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
      scopes: scopeChain(this.state, id, this.activeScopes()).map((node) => node.id),
      values,
      refs,
      redacted,
    };
  }

  /** Raw entry map of one scope, used by providers before writing. */
  async rawEntries(scope: string): Promise<Record<string, EnvEntry>> {
    await this.ready();
    return structuredClone(this.state.entries[this.scopeId(scope)] ?? {});
  }

  /** Replace one scope's entries after an external provider succeeded. */
  async commitExternal(scope: string, values: Record<string, string>): Promise<number> {
    await this.ready();
    const id = this.scopeId(scope);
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

  /** Release the store and all project watchers; called by the plugin disposer. */
  async dispose(): Promise<void> {
    for (const handle of this.projectWatches.values()) handle.close();
    this.projectWatches.clear();
    await this.store.close?.();
  }
}
