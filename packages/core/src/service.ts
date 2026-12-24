import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Service, type Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { EnvError, ErrorCode, isEnvError } from "./errors.js";
import {
  CoreDiagnostics,
  FileDiagnosticSink,
  sanitizeDiagnosticText,
  type DiagnosticEntry,
  type DiagnosticInput,
  type DiagnosticsFileSink,
  type DiagnosticsSummary,
  type FailureAuditInput,
  type FailureAuditRecord,
} from "./diagnostics.js";
import { diagnoseAll, diagnoseScope } from "./diagnose.js";
import { parseEnvFile } from "./envfile.js";
import { resolveLayers } from "./merge.js";
import { applyOps, createEntry, createPlan, diffValues, validateKey } from "./plan.js";
import { isWindowsPlatform, joinPath, keyId, normalizeSegment, splitPath } from "./path.js";
import { matchProjectScope } from "./project.js";
import { discoverProjectFile, type ProjectFileInfo } from "./project-file.js";
import { watchProjectDirs, type ProjectWatchHandle } from "./project-watch.js";
import { ensureScope, normalizeScopeId, resolveScopeId, scopeChain } from "./scopes.js";
import { SerialQueue } from "./serial.js";
import { acquireDataDirOwner, type OwnerLease } from "./owner.js";
import { currentSession, runWithSession } from "./session.js";
import { liveConfig } from "./live-config.js";
import { probeHostContract, type HostContractReport } from "./host-contract.js";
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
  EntryDetail,
  EnvEntry,
  EnvKind,
  EnvOp,
  EnvState,
  JournalRecord,
  LayerValue,
  PathLedger,
  ProjectActivation,
  ProjectActivationPreview,
  ScopeId,
  ScopeNode,
  SetOptions,
  Snapshot,
} from "./types.js";

/** True for the session layer and every `session:<name>` node. */
function isSessionScope(id: string): boolean {
  return id === "session" || id.startsWith("session:");
}

/** Build the per-layer view used by the provenance panel. */
function buildLayerChain(
  layers: { scope: ScopeId; entries: Record<string, EnvEntry> }[],
  key: string,
  reveal: boolean,
): LayerValue[] {
  const wanted = keyId(key);
  const rows = layers.map(({ scope, entries }) => {
    let best: EnvEntry | undefined;
    for (const entry of Object.values(entries)) {
      if (keyId(entry.key) !== wanted) continue;
      if (
        !best ||
        entry.priority > best.priority ||
        (entry.priority === best.priority && entry.updatedAt > best.updatedAt)
      ) {
        best = entry;
      }
    }
    return { scope, entry: best };
  });
  let lastMask = -1;
  let lastPathReplace = -1;
  for (let index = 0; index < rows.length; index += 1) {
    const entry = rows[index]?.entry;
    if (entry?.strategy === "mask") lastMask = index;
    if (wanted === "PATH" && entry?.strategy === "replace") lastPathReplace = index;
  }
  const isPath = wanted === "PATH";
  const lastReset = Math.max(lastMask, lastPathReplace);
  let winner = -1;
  if (!isPath) {
    for (let index = lastMask + 1; index < rows.length; index += 1) {
      const entry = rows[index]?.entry;
      if (entry && entry.strategy !== "mask") winner = index;
    }
  }
  return rows.map(({ scope, entry }, index) => {
    if (!entry) {
      return { scope, present: false, masked: false, state: "absent" };
    }
    const masked = entry.kind === "secret" && !reveal;
    const state: LayerValue["state"] =
      entry.strategy === "mask"
        ? "masked"
        : index < lastReset
          ? "shadowed"
          : isPath
            ? entry.strategy === "replace"
              ? "winner"
              : "composed"
            : index === winner
              ? "winner"
              : "shadowed";
    return {
      scope,
      present: true,
      kind: entry.kind,
      masked,
      value: masked ? "****" : entry.value,
      strategy: entry.strategy,
      priority: entry.priority,
      updatedAt: entry.updatedAt,
      updatedBy: entry.updatedBy,
      state,
    };
  });
}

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
  /** Flush journal files and the state pointer to disk before resolving. */
  journalFsync?: boolean;
  /**
   * Mirror every journal record into a month-partitioned, append-only
   * `audit/YYYY-MM.ndjson` file. The archive is independent of
   * `journalLimit`/`journalRetentionDays`, so compliance evidence survives
   * live-window pruning. Defaults to on; failures are advisory and never block
   * the state commit.
   */
  auditArchive?: boolean;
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
  /**
   * Refuse operations when another process owns the same data directory. The
   * host stays alive, while core tools/panel fail closed with `E_STATE_LOCKED`.
   */
  singleWriter?: boolean;
}

/**
 * Shared change marker written after every durable commit. Hosts that keep the
 * state in a KV unit leave no `state.json` on disk; the panel still needs one
 * backend-agnostic file whose metadata says "re-read your models".
 */
export const CHANGE_MARKER = ".dsh-env-change.json";

/** Public health status for the panel health endpoint and diagnostics tools. */
export type CoreHealthStatus = "ok" | "degraded" | "locked";

/** Public, values-free health snapshot of the engine. */
export interface CoreHealthView {
  status: CoreHealthStatus;
  state: "starting" | "ready" | "locked" | "failed";
  ready: boolean;
  warnings: string[];
  error?: { code: string; message: string };
  auditArchive: {
    enabled: boolean;
    restored: boolean;
    pending: number;
    errors: string[];
  };
  diagnostics: DiagnosticsSummary;
}

/** Schemastery schema of {@link Config}. */
export const Config: Schema<Config> = Schema.object({
  dataDir: Schema.string(),
  storageBackend: Schema.string().default("json"),
  defaultProjectFile: Schema.string().default(".dshenv.toml"),
  planTtlMs: Schema.natural()
    .default(600_000)
    .volatile()
    .description("Plan lifetime in milliseconds"),
  maxSnapshots: Schema.natural().default(5).volatile().description("Snapshot files kept per scope"),
  journalLimit: Schema.natural()
    .default(1000)
    .volatile()
    .description("Journal records kept in memory"),
  journalMaxSegments: Schema.natural()
    .default(50)
    .volatile()
    .description("Archived journal segments kept on disk"),
  journalRetentionDays: Schema.natural()
    .default(30)
    .volatile()
    .description("Journal archive retention in days (0 disables the age check)"),
  journalFsync: Schema.boolean().default(false),
  auditArchive: Schema.boolean()
    .default(true)
    .volatile()
    .description("Append journal records to an independent monthly audit archive"),
  allowSystemWrite: Schema.boolean().default(false),
  activeProfile: Schema.string().volatile().description("Named profile inserted into scope chains"),
  activeSession: Schema.string()
    .volatile()
    .description("Named session inserted into project chains"),
  autoProjectActivation: Schema.boolean().default(true),
  singleWriter: Schema.boolean().default(true),
}) as unknown as Schema<Config>;

/** Where the engine keeps state. */
export interface EnvServiceDeps {
  store?: StateStore;
  now?: () => Date;
  /** Base delay before retrying a failed audit archive append (default 5000 ms). */
  auditRetryMs?: number;
  /**
   * Persist diagnostics/failure audit files in `dataDir`. Defaults to true
   * for the normal file-backed service and false for injected stores so unit
   * tests and custom backends never get unexpected filesystem side effects.
   */
  persistDiagnostics?: boolean;
}

/** Resolved view of one scope. */
export interface ResolveView {
  scope: ScopeId;
  revision: number;
  values: Record<string, { value: string; kind: EnvKind; secret: boolean; sources: ScopeId[] }>;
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

/** One filesystem watcher plus the sessions that opted into it. */
interface ProjectWatch {
  readonly handle: ProjectWatchHandle;
  /**
   * Host sessions that opted into this root. Weak references keep a session
   * object collectable after the host closes it; dead entries are pruned on
   * every owner lookup.
   */
  readonly owners: WeakRef<object>[];
  /** One panel/no-session interest, shared by every stateless request. */
  panel: boolean;
}

/** Engine API exposed as `ctx.envCore`. */
export class EnvService extends Service {
  readonly config: Config;
  private store: StateStore;
  private blobs: BlobStore | undefined;
  /** Effective data directory. Public so the panel can watch the same files. */
  readonly dataDir: string;
  private state!: EnvState;
  private readonly now: () => Date;
  private initialized = false;
  private readonly initPromise: Promise<void>;
  private readonly projectWatches = new Map<string, ProjectWatch>();
  /**
   * Session-local project pointers. `state.activeProject` remains the last
   * activation for the panel and for callers without a session, but a tool
   * call must never resolve `project` through another session's pointer.
   */
  private readonly sessionProjects = new WeakMap<object, ProjectActivation>();
  /**
   * Live sessions by durable id, used by stateless panel HTTP requests. A
   * `WeakRef` keeps a closed session collectable while its activation still
   * owns a shared watcher or the panel hint.
   */
  private readonly sessionRefs = new Map<string, WeakRef<object>>();
  /**
   * Panel-only sessions that have no host object yet (or anymore). The stub
   * is kept stable so two panel requests for the same session share one
   * project pointer. The cap bounds memory from arbitrary header values.
   */
  private readonly sessionStubs = new Map<string, object>();
  /** Session that wrote the current global panel hint; not persisted. */
  private activeProjectOwner: WeakRef<object> | undefined;
  private journalChecked = false;
  private readonly journalDeletes: string[] = [];
  /** Serialized append-only audit writes; serialization prevents interleaving. */
  private auditWrites: Promise<void> = Promise.resolve();
  /** Highest journal sequence confirmed present in the audit archive. */
  private auditArchivedSeq = 0;
  /** Records not yet confirmed archived; kept in seq order for prefix retries. */
  private auditPending: JournalRecord[] = [];
  /** True once the startup watermark scan completed (or append is unavailable). */
  private auditRestored = false;
  private auditRetryTimer: ReturnType<typeof setTimeout> | undefined;
  private auditRetryAttempt = 0;
  private auditDisposed = false;
  private readonly auditRetryMs: number;
  /** Recent archive failures; advisory and bounded to avoid unbounded memory. */
  private readonly auditErrors: string[] = [];
  /** Session-only human opt-in for machine-wide writes; never persisted. */
  private machineWrite = false;
  /** Commits that mutate the state document run one at a time. */
  private readonly commits = new SerialQueue();
  /** Cross-process single-writer lease; absent for injected stores and opt-out. */
  private ownerLease: OwnerLease | undefined;
  /** True when the service owns the medium and may emit the change marker. */
  private readonly ownsStore: boolean;
  /** Bounded operational diagnostics and append-only failure audit. */
  private readonly diagnostics: CoreDiagnostics;
  private readonly diagnosticSink?: DiagnosticsFileSink;
  private initState: "starting" | "ready" | "locked" | "failed" = "starting";
  private initError?: { code: string; message: string };
  private markerWarned = false;

  constructor(ctx: Context, config: Config, deps: EnvServiceDeps = {}) {
    super(ctx, "envCore");
    this.config = liveConfig(config);
    this.now = deps.now ?? (() => new Date());
    this.auditRetryMs =
      typeof deps.auditRetryMs === "number" && Number.isFinite(deps.auditRetryMs)
        ? Math.max(1, Math.min(60_000, Math.trunc(deps.auditRetryMs)))
        : 5_000;
    this.ownsStore = deps.store === undefined;
    const dataDir = config.dataDir ?? defaultDataDir();
    this.dataDir = dataDir;
    this.store = deps.store ?? new FileStateStore(dataDir, { fsync: config.journalFsync });
    this.blobs = this.store.blobs;
    this.diagnosticSink =
      deps.store !== undefined && deps.persistDiagnostics !== true
        ? undefined
        : new FileDiagnosticSink(this.dataDir);
    this.diagnostics = new CoreDiagnostics({
      now: this.now,
      getSink: () => this.diagnosticSink,
      durable: config.journalFsync === true,
      onEntry: (entry) => this.forwardDiagnostic(entry),
    });
    this.initPromise = this.init(deps.store !== undefined, config.storageBackend);
  }

  /** Mirror normalized diagnostic events to the optional host logger. */
  private forwardDiagnostic(entry: DiagnosticEntry): void {
    const logger = (
      this.ctx as unknown as {
        logger?: {
          info?: (message: string) => void;
          warn?: (message: string) => void;
          error?: (message: string) => void;
        };
      }
    ).logger;
    const write =
      entry.level === "error"
        ? logger?.error
        : entry.level === "warn"
          ? logger?.warn
          : logger?.info;
    if (typeof write !== "function") return;
    const parts = [`dsh-env: ${entry.event}`];
    if (entry.code) parts.push(`[${entry.code}]`);
    if (entry.traceId) parts.push(`trace=${entry.traceId}`);
    const head = parts.join(" ");
    write.call(logger, entry.message ? `${head}: ${entry.message}` : head);
  }

  private async init(hasExplicitStore: boolean, backendName: string): Promise<void> {
    try {
      if (!hasExplicitStore && this.config.singleWriter !== false) {
        this.ownerLease = await acquireDataDirOwner(this.dataDir);
      }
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
      // Reconcile the append-only archive before serving writes: the newest
      // archived sequence may lag the state document after a crash between
      // `store.save` and the archive append. Backfill only the missing tail;
      // an empty archive intentionally captures the existing live window once.
      await this.restoreAuditArchive();
      let changed = this.purgeSessions();
      // A plan that was staged but never applied must not accumulate across
      // restarts. Ten-minute TTLs make this a bounded, cheap sweep.
      if (this.prunePlans()) changed = true;
      if (changed) {
        await this.flushJournal();
        await this.persist();
      }
      this.initialized = true;
      this.initState = "ready";
      this.diagnostics.record({ level: "info", event: "core.ready", source: "core" });
      void this.diagnostics.pruneLogs();
      void this.diagnostics.pruneFailures();
    } catch (error) {
      const locked = isEnvError(error) && error.code === ErrorCode.stateLocked;
      this.initState = locked ? "locked" : "failed";
      const code = isEnvError(error)
        ? error.code
        : ((error as { code?: unknown } | undefined)?.code ?? "E_PROVIDER_FAILED");
      this.initError = {
        code: typeof code === "string" ? code : "E_PROVIDER_FAILED",
        message: sanitizeDiagnosticText(
          error instanceof Error ? error.message : String(error),
          240,
        ),
      };
      this.diagnostics.record({
        level: locked ? "warn" : "error",
        event: locked ? "core.locked" : "core.init_failed",
        source: "core",
        code: this.initError.code,
        message: this.initError.message,
      });
      const lease = this.ownerLease;
      this.ownerLease = undefined;
      await lease?.release();
      throw error;
    }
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

  /**
   * Remember a DSH session object by its durable id. A resumed session can
   * replace an older object with the same id; move the project pointer when
   * the replacement has none, so the panel and the host keep one answer.
   */
  private rememberSession(session: object): void {
    const id = (session as { id?: unknown }).id;
    if (typeof id !== "string" || id.length === 0) return;
    const previous = this.sessionRefs.get(id)?.deref();
    if (previous === session) return;
    const stub = this.sessionStubs.get(id);
    // A panel stub is already stable in its own map; promoting it to the
    // weak live-session map would let it be collected between two requests.
    if (stub === session) return;
    const source = previous ?? stub;
    const pointer = source ? this.sessionProjects.get(source) : undefined;
    this.sessionRefs.set(id, new WeakRef(session));
    if (source && source !== session) {
      if (pointer && !this.sessionProjects.has(session)) {
        this.sessionProjects.set(session, pointer);
      }
      this.sessionProjects.delete(source);
    }
    this.sessionStubs.delete(id);
  }

  private sessionFor(id: string): object {
    const ref = this.sessionRefs.get(id);
    const live = ref?.deref();
    if (live) return live;
    if (ref) this.sessionRefs.delete(id);
    const existing = this.sessionStubs.get(id);
    if (existing) return existing;
    const stub = Object.create(null) as object;
    Object.defineProperty(stub, "id", { value: id, enumerable: true });
    if (this.sessionStubs.size >= 128) {
      // The cap check guarantees a first key and a live stub.
      const oldest = this.sessionStubs.keys().next().value!;
      const stale = this.sessionStubs.get(oldest)!;
      this.sessionProjects.delete(stale);
      this.sessionStubs.delete(oldest);
    }
    this.sessionStubs.set(id, stub);
    return stub;
  }

  /**
   * Run a stateless panel request under the session named by its URL. The
   * id is only a lookup key: an unknown or stale id gets an empty session,
   * never the global last activation.
   */
  async runInSession<T>(id: string | undefined, run: () => T | Promise<T>): Promise<T> {
    if (!id) return run();
    return runWithSession(this.sessionFor(id), run);
  }

  /** Live owners of one watcher, pruning collected and duplicate references. */
  private liveWatchOwners(watch: ProjectWatch): object[] {
    const live: object[] = [];
    let write = 0;
    for (const ref of watch.owners) {
      const owner = ref.deref();
      if (!owner) continue;
      live.push(owner);
      watch.owners[write] = ref;
      write += 1;
    }
    watch.owners.length = write;
    return live;
  }

  private addWatchOwner(watch: ProjectWatch, session: object | null): void {
    if (!session) {
      watch.panel = true;
      return;
    }
    if (!this.liveWatchOwners(watch).includes(session)) {
      watch.owners.push(new WeakRef(session));
    }
  }

  /**
   * Release one session's (or the panel's) interest in a root. The watcher
   * closes only when no session and no panel interest remain, so a panel
   * deactivation can never stop a watcher another session still uses.
   */
  private releaseWatchOwner(root: string, session: object | null): boolean {
    const watch = this.projectWatches.get(root);
    if (!watch) return false;
    if (session === null) {
      if (!watch.panel) {
        this.closeWatchIfUnowned(root, watch);
        return false;
      }
      watch.panel = false;
    } else {
      const owners = this.liveWatchOwners(watch);
      const index = owners.indexOf(session);
      if (index < 0) {
        this.closeWatchIfUnowned(root, watch);
        return false;
      }
      owners.splice(index, 1);
      watch.owners.splice(0, watch.owners.length, ...owners.map((owner) => new WeakRef(owner)));
    }
    this.closeWatchIfUnowned(root, watch);
    return true;
  }

  /** Close a watcher whose last session/panel owner is gone. */
  private closeWatchIfUnowned(root: string, watch: ProjectWatch): boolean {
    if (watch.panel || this.liveWatchOwners(watch).length > 0) return false;
    watch.handle.close();
    this.projectWatches.delete(root);
    return true;
  }

  /** Active project for the current session, or the panel-wide last activation. */
  private activeProject(): ProjectActivation | undefined {
    const session = currentSession();
    if (session) {
      // Registering here covers a host session that only reads state before
      // its first activation, so a later panel request can find it by id.
      this.rememberSession(session);
      return this.sessionProjects.get(session);
    }
    return this.state.activeProject;
  }

  /** True when a live session or the panel hint still points at one scope. */
  private scopeInUse(scope: ScopeId): boolean {
    if (this.state.activeProject?.scope === scope) return true;
    const check = (session: object | undefined): boolean =>
      session !== undefined && this.sessionProjects.get(session)?.scope === scope;
    for (const ref of this.sessionRefs.values()) {
      if (check(ref.deref())) return true;
    }
    for (const stub of this.sessionStubs.values()) {
      if (check(stub)) return true;
    }
    return false;
  }

  /** Resolve the public `project` alias against the active project marker. */
  private scopeId(scope: string): ScopeId {
    const session = currentSession();
    if (session) {
      this.rememberSession(session);
      // An explicit null tells `resolveScopeId` there is no project for this
      // session. Passing undefined would trigger its default and leak the
      // panel-wide last activation into an unactivated session.
      return resolveScopeId(this.state, scope, this.sessionProjects.get(session) ?? null);
    }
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
    // Older releases could journal a session write before the scope was
    // purged. Keep the invariant for documents written by those versions too.
    const journal = this.state.journal.filter((record) => !isSessionScope(record.scope));
    if (journal.length !== this.state.journal.length) {
      this.state.journal = journal;
      removed = true;
    }
    for (const [id, segment] of Object.entries(this.state.journalSegments ?? {})) {
      if (!segment.records) continue;
      const kept = segment.records.filter((record) => !isSessionScope(record.scope));
      if (kept.length === segment.records.length) continue;
      removed = true;
      if (kept.length === 0) {
        if (segment.file) this.journalDeletes.push(segment.file);
        delete this.state.journalSegments?.[id];
        continue;
      }
      segment.records = kept;
      segment.from = kept[0]!.seq;
      segment.to = kept.at(-1)!.seq;
      segment.count = kept.length;
      if (segment.file) {
        this.journalDeletes.push(segment.file);
        delete segment.file;
      }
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

  /**
   * Values-free health snapshot that also works while initialization failed
   * or the data directory is locked by another live host. Never awaits ready
   * and never throws, so `/health` and diagnostics can report the failure mode.
   */
  healthSnapshot(): CoreHealthView {
    const summary = this.diagnostics.summary();
    const auditErrors = this.auditErrors.map((message) => sanitizeDiagnosticText(message, 180));
    const warnings: string[] = [];
    if (this.initError) warnings.push(this.initError.message);
    else if (this.initState === "starting") warnings.push("core initializing");
    for (const message of auditErrors.slice(-3)) warnings.push(`audit archive: ${message}`);
    for (const message of summary.logPersistence.recentErrors.slice(-2)) {
      warnings.push(`diagnostic log: ${message}`);
    }
    for (const message of summary.failureAudit.recentErrors.slice(-2)) {
      warnings.push(`failure audit: ${message}`);
    }
    let status: CoreHealthStatus =
      this.initState === "locked" ? "locked" : this.initState === "ready" ? "ok" : "degraded";
    if (
      this.initState === "ready" &&
      this.config.auditArchive !== false &&
      (!this.auditRestored || this.auditPending.length > 0)
    ) {
      status = "degraded";
    }
    if (status === "ok" && this.auditErrors.length > 0) status = "degraded";
    if (status === "ok" && (summary.logPersistence.errors > 0 || summary.failureAudit.errors > 0)) {
      status = "degraded";
    }
    return {
      status,
      state: this.initState,
      ready: this.initialized,
      warnings,
      ...(this.initError ? { error: { ...this.initError } } : {}),
      auditArchive: {
        enabled: this.config.auditArchive !== false,
        restored: this.auditRestored,
        pending: this.auditPending.length,
        errors: auditErrors.slice(-5),
      },
      diagnostics: summary,
    };
  }

  /** Record one operational diagnostic event without awaiting state readiness. */
  recordDiagnostic(input: DiagnosticInput): DiagnosticEntry {
    return this.diagnostics.record(input);
  }

  /**
   * Record one rejected/failed operation in the bounded in-memory ring and
   * append-only failure audit. Never requires `ready()` and never throws.
   */
  recordFailure(input: FailureAuditInput): FailureAuditRecord {
    return this.diagnostics.recordFailure(input);
  }

  /** Recent in-memory diagnostic entries (oldest first). */
  recentDiagnostics(limit = 20): DiagnosticEntry[] {
    return this.diagnostics.recentLogs(limit);
  }

  /** Recent in-memory failure audit records (oldest first). */
  recentFailures(limit = 20): FailureAuditRecord[] {
    return this.diagnostics.recentFailures(limit);
  }

  /** Wait for queued diagnostic/failure audit appends (tests and diagnostics). */
  async flushDiagnostics(): Promise<void> {
    await this.diagnostics.flush();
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

  /** Session scopes are process-local: they never enter the persisted document. */
  private persistableState(): EnvState {
    const persistent = (id: string): boolean => !isSessionScope(id);
    const scopes: EnvState["scopes"] = {};
    for (const [id, node] of Object.entries(this.state.scopes)) {
      if (persistent(id) && node.kind !== "session") scopes[id] = node;
    }
    const entries: EnvState["entries"] = {};
    for (const [id, rows] of Object.entries(this.state.entries)) {
      if (scopes[id]) entries[id] = rows;
    }
    const revisions: EnvState["revisions"] = {};
    for (const [id, revision] of Object.entries(this.state.revisions)) {
      if (scopes[id]) revisions[id] = revision;
    }
    const ledgers: EnvState["ledgers"] = {};
    for (const [id, ledger] of Object.entries(this.state.ledgers)) {
      if (scopes[id]) ledgers[id] = ledger;
    }
    const plans: EnvState["plans"] = {};
    for (const [id, plan] of Object.entries(this.state.plans)) {
      if (persistent(plan.scope)) plans[id] = plan;
    }
    const snapshots: EnvState["snapshots"] = {};
    for (const [ref, snapshot] of Object.entries(this.state.snapshots)) {
      if (persistent(snapshot.scope)) snapshots[ref] = snapshot;
    }
    return {
      ...this.state,
      scopes,
      entries,
      revisions,
      ledgers,
      plans,
      snapshots,
      journal: this.state.journal.filter((record) => persistent(record.scope)),
    };
  }

  /** Persist everything except session-local scopes. */
  private persist(): Promise<void> {
    return this.store.save(this.persistableState()).then(async () => {
      // Only committed records enter the append-only archive; if save above
      // throws, the chain is untouched and a retry can archive exactly once.
      this.queueAuditArchive();
      await this.auditWrites;
      if (!this.ownsStore) return;
      // Backends differ: a host KV unit leaves no `state.json` to watch, so
      // write a tiny shared marker after every durable commit. The panel only
      // needs its mtime/size; the body is for human diagnostics.
      try {
        await writeFile(
          join(this.dataDir, CHANGE_MARKER),
          `${JSON.stringify({ seq: this.state.seq, at: this.now().toISOString() })}\n`,
        );
      } catch (error) {
        // Advisory only; a read-only data directory must not fail the write.
        // Record the first failure once so repeated commits do not spam logs.
        if (!this.markerWarned) {
          this.markerWarned = true;
          this.recordDiagnostic({
            level: "warn",
            event: "change_marker.write_failed",
            source: "core",
            message: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error)),
          });
        }
      }
    });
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
    await this.persist();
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

  /**
   * Delete one project scope and its owned data. The active project and every
   * live session pointer must be released first; otherwise a later marker
   * event could resurrect a half-deleted scope. Existing entries require
   * `force` so an accidental click cannot erase a project's variables.
   */
  async removeProject(
    name: string,
    options: { force?: boolean } = {},
  ): Promise<{
    removed: true;
    scope: ScopeId;
    entries: number;
    snapshots: number;
    warnings?: string[];
  }> {
    await this.ready();
    // Removing a scope races every other state mutation; keep it in the same
    // commit queue as apply/rollback/external so a concurrent plan cannot
    // resurrect entries that this call just removed.
    return this.commits.run(() => this.removeProjectEntries(name, options));
  }

  private async removeProjectEntries(
    name: string,
    options: { force?: boolean },
  ): Promise<{
    removed: true;
    scope: ScopeId;
    entries: number;
    snapshots: number;
    warnings?: string[];
  }> {
    const id = normalizeScopeId(name.includes(":") ? name : `project:${name}`);
    const node = this.state.scopes[id];
    if (!node || node.kind !== "project") {
      throw new EnvError(ErrorCode.scopeNotFound, `unknown project scope: ${id}`);
    }
    if (this.scopeInUse(id)) {
      throw new EnvError(
        ErrorCode.stateInconsistent,
        `project ${id} is still active; run env_project deactivate first`,
      );
    }
    const entries = Object.keys(this.state.entries[id] ?? {}).length;
    if (entries > 0 && options.force !== true) {
      throw new EnvError(
        ErrorCode.stateInconsistent,
        `project ${id} owns ${entries} entries; pass force to delete them`,
      );
    }
    const origin = node.origin ? resolve(node.origin) : undefined;
    const watch = origin ? this.projectWatches.get(origin) : undefined;
    if (watch) {
      const owners = this.liveWatchOwners(watch);
      if (watch.panel || owners.length > 0) {
        throw new EnvError(
          ErrorCode.stateInconsistent,
          `project ${id} still has an active watcher; run env_project deactivate first`,
        );
      }
    }

    const removedPlans = Object.entries(this.state.plans).filter(([, plan]) => plan.scope === id);
    const removedSnapshots = Object.entries(this.state.snapshots).filter(
      ([, snapshot]) => snapshot.scope === id,
    );
    const restore = {
      node,
      entries: this.state.entries[id],
      revision: this.state.revisions[id],
      ledger: this.state.ledgers[id],
    };
    for (const [planId] of removedPlans) delete this.state.plans[planId];
    for (const [ref] of removedSnapshots) delete this.state.snapshots[ref];
    delete this.state.scopes[id];
    delete this.state.entries[id];
    delete this.state.revisions[id];
    delete this.state.ledgers[id];
    try {
      await this.persist();
    } catch (error) {
      // The document did not reach disk. Restore every map so memory still
      // describes the last saved revision; the caller may retry the removal.
      this.state.scopes[id] = restore.node;
      if (restore.entries) this.state.entries[id] = restore.entries;
      if (restore.revision !== undefined) this.state.revisions[id] = restore.revision;
      if (restore.ledger) this.state.ledgers[id] = restore.ledger;
      for (const [planId, plan] of removedPlans) this.state.plans[planId] = plan;
      for (const [ref, snapshot] of removedSnapshots) this.state.snapshots[ref] = snapshot;
      try {
        await this.persist();
      } catch {
        // Keep the original failure; memory is back to the pre-removal shape
        // and the next save will retry from a consistent document.
      }
      throw new EnvError(
        ErrorCode.stateInconsistent,
        `project ${id} removal could not be saved: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }

    // Close an unowned watcher only after the removal reached disk. A failed
    // save leaves the watcher untouched, so a retry starts from the same state.
    if (watch && origin) {
      watch.handle.close();
      this.projectWatches.delete(origin);
    }

    const warnings: string[] = [];
    for (const [, snapshot] of removedSnapshots) {
      // Snapshot blobs are content-addressed (`snapshots/<digest>.json`), not
      // named after the short `snap-…` reference; delete the same path that
      // `snapshotBlob()` writes and `collectSnapshotBlobs()` tracks.
      try {
        await this.blobs?.delete(this.snapshotBlob(snapshot));
      } catch (error) {
        warnings.push(`snapshot ${snapshot.ref} cleanup failed: ${(error as Error).message}`);
      }
    }
    this.emit("env/projectRemoved", { scope: id, origin, entries });
    return {
      removed: true,
      scope: id,
      entries,
      snapshots: removedSnapshots.length,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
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
      active: this.activeProject()?.scope === scopeId,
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
      await this.persist();
    }
    const active: ProjectActivation = {
      scope: node.id,
      file: found.file,
      cwd: resolve(cwd),
      activatedAt: this.now().toISOString(),
    };
    const session = currentSession();
    if (session) this.rememberSession(session);
    const previous = session ? this.sessionProjects.get(session) : this.state.activeProject;
    if (previous && !this.sameProjectRoot(dirname(previous.file), found.root)) {
      // Switching roots must release the old interest before the new pointer
      // is written. Otherwise the old watcher stays alive and a later marker
      // edit there can reactivate the project this session just left.
      const previousRoot = dirname(previous.file);
      this.releaseWatchOwner(
        this.projectWatches.has(previousRoot) ? previousRoot : previous.cwd,
        session ?? null,
      );
    }
    if (session) this.sessionProjects.set(session, structuredClone(active));
    this.state.activeProject = active;
    this.activeProjectOwner = session ? new WeakRef(session) : undefined;
    await this.persist();
    if (options.watch !== false) {
      // Watch the project root, not the caller's subdirectory. Activating the
      // same project from two subdirectories must reuse one watcher.
      await this.watchProject(found.root, {
        fileName: options.fileName,
        apply: options.apply !== false,
      });
      // A markerless subdirectory watcher installed before this marker existed
      // observes the same ancestors as the new root watcher. Release this
      // session's stale descendant interest so a later marker edit cannot
      // reactivate the parent after this session moved elsewhere.
      await this.releaseSubsumedWatches(found.root, session, options.fileName);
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
    const requested = resolve(cwd);
    const fileName = options.fileName ?? this.config.defaultProjectFile;
    const found = await this.discoverProject(requested, fileName);
    // Canonicalize to the nearest marker. A project may be entered from any
    // subdirectory; keying by the requested cwd would create one watcher per
    // subdirectory even though all of them observe the same marker.
    const root = found?.root ?? requested;
    const session = currentSession();
    if (session) this.rememberSession(session);
    const existing = this.projectWatches.get(root);
    if (existing) {
      // A second session may share the same project root. Keep the watcher
      // alive until every session (and the panel, if any) releases it.
      this.addWatchOwner(existing, session ?? null);
      return {
        cwd: root,
        file: found,
        root: found?.root,
        watching: true,
        directories: [...existing.handle.directories],
        reused: true,
      };
    }
    let watch!: ProjectWatch;
    const handle = watchProjectDirs(root, {
      fileName,
      debounceMs: options.debounceMs,
      onChange: (changed) => {
        // The watcher callback runs outside the host's pre-step, so restore an
        // activating session before rebinding. Pick a live owner rather than
        // the first creator: the creator may have deactivated while another
        // session still shares this root.
        const owners = this.liveWatchOwners(watch);
        if (!watch.panel && owners.length === 0) {
          // Every session that opted in was collected; the pending event must
          // not keep an ownerless watcher alive.
          watch.handle.close();
          this.projectWatches.delete(root);
          return;
        }
        const primary = owners[0];
        const refresh = async () => {
          const active = await this.refreshProject(changed, {
            fileName,
            apply: options.apply !== false,
          });
          if (active === null) {
            // The marker disappeared. Every session sharing this root must
            // drop its pointer, not only the session that ran the refresh.
            for (const owner of owners) {
              await runWithSession(owner, () => this.deactivateProject());
            }
          } else if (active) {
            // The shared project scope is common; propagate the refreshed
            // activation to the other sessions without applying it again.
            for (const owner of owners) {
              // A session may have deactivated while the marker refresh was
              // in flight; never resurrect a pointer it already dropped.
              if (this.sessionProjects.has(owner)) {
                this.sessionProjects.set(owner, structuredClone(active));
              }
            }
          }
        };
        void (primary ? runWithSession(primary, refresh) : refresh());
      },
    });
    watch = { handle, owners: [], panel: false };
    this.addWatchOwner(watch, session ?? null);
    this.projectWatches.set(root, watch);
    return {
      cwd: root,
      file: found,
      root: found?.root,
      watching: true,
      directories: [...handle.directories],
      reused: false,
    };
  }

  /**
   * Release the activating session's (or panel's) watchers that sit under a
   * newly activated root and no longer have a marker of their own. They were
   * installed before the root marker existed and observe the same ancestors, so
   * keeping them would let a later marker edit reactivate the parent after the
   * session moved elsewhere. A nested directory with its own marker is a
   * separate project and is kept.
   */
  private async releaseSubsumedWatches(
    root: string,
    session: object | null | undefined,
    fileName?: string,
  ): Promise<void> {
    const marker = fileName ?? this.config.defaultProjectFile;
    for (const key of Array.from(this.projectWatches.keys())) {
      if (this.sameProjectRoot(key, root) || !this.isDescendantPath(root, key)) continue;
      const found = await this.discoverProject(key, marker);
      if (found && this.sameProjectRoot(found.root, key)) continue;
      this.releaseWatchOwner(key, session ?? null);
    }
  }

  /** True when `candidate` is strictly below `root`. */
  private isDescendantPath(root: string, candidate: string): boolean {
    // `path.relative` is case-insensitive on Windows, so normalizing case by
    // hand would be wrong on POSIX and unnecessary here.
    const rel = relative(resolve(root), resolve(candidate));
    return rel.length > 0 && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  }

  /**
   * Map a caller directory to the watcher key. Watchers are keyed by the
   * canonical project root, while callers may still hold the subdirectory they
   * activated from.
   */
  private async watchRootForRelease(cwd: string, fileName: string): Promise<string> {
    const requested = resolve(cwd);
    if (this.projectWatches.has(requested)) return requested;
    const found = await this.discoverProject(requested, fileName);
    if (found && this.projectWatches.has(found.root)) return found.root;
    const active = this.activeProject();
    if (active && this.sameProjectRoot(active.cwd, requested)) {
      const activeRoot = dirname(active.file);
      if (this.projectWatches.has(activeRoot)) return activeRoot;
    }
    return requested;
  }

  /**
   * Release this session's watch interest. A no-session call releases only
   * the panel slot, so it cannot stop a watcher a host session still uses.
   */
  async unwatchProject(cwd: string): Promise<{ cwd: string; watching: boolean; removed: boolean }> {
    await this.ready();
    const root = await this.watchRootForRelease(cwd, this.config.defaultProjectFile);
    const session = currentSession();
    const removed = this.releaseWatchOwner(root, session ?? null);
    return { cwd: root, watching: this.projectWatches.has(root), removed };
  }

  /** Clear the active project without deleting its scope or entries. */
  async deactivateProject(): Promise<boolean> {
    await this.ready();
    const session = currentSession();
    if (session) {
      this.rememberSession(session);
      const own = this.sessionProjects.get(session);
      if (!own) return false;
      // Release the watcher interest before dropping the pointer: a marker
      // event racing with deactivation must not resolve this half-closed
      // session and reactivate the project.
      await this.unwatchProject(own.cwd);
      this.sessionProjects.delete(session);
      // The last activation is only a panel hint. Clear it only when this
      // session wrote it; another session may have activated the same project
      // afterwards, and its hint must survive this deactivation.
      if (this.activeProjectOwner?.deref() === session) {
        delete this.state.activeProject;
        this.activeProjectOwner = undefined;
        await this.persist();
      }
      return true;
    }
    const active = this.state.activeProject;
    if (!active) return false;
    await this.unwatchProject(active.cwd);
    delete this.state.activeProject;
    this.activeProjectOwner = undefined;
    await this.persist();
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
    const active = this.activeProject();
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

  /** Rebind a marker change; `null` means the marker disappeared. */
  private async refreshProject(
    cwd: string,
    options: { fileName?: string; apply?: boolean },
  ): Promise<ProjectActivation | null | undefined> {
    try {
      const found = await this.discoverProject(cwd, options.fileName);
      if (!found) {
        const active = this.activeProject();
        if (active && this.sameProjectRoot(active.cwd, resolve(cwd))) {
          // The marker that established the active project disappeared. Close
          // the watcher and clear the binding so the next pre-step cannot keep
          // resolving the project alias against a deleted file.
          await this.deactivateProject();
        }
        this.emit("env/projectMissing", { cwd: resolve(cwd) });
        return null;
      }
      const result = await this.activateProject(cwd, {
        fileName: options.fileName,
        apply: options.apply !== false,
        watch: false,
      });
      this.emit("env/projectActivated", result.active);
      return result.active;
    } catch (error) {
      this.emit("env/projectError", {
        cwd: resolve(cwd),
        message: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  /** Last project activated from a marker file. */
  async currentProject(): Promise<{
    active?: ProjectActivation;
    project?: ScopeNode;
    file?: ProjectFileInfo;
  }> {
    await this.ready();
    const active = this.activeProject();
    if (!active) return {};
    const node = this.state.scopes[active.scope];
    const file = await this.discoverProject(active.cwd);
    return {
      active: structuredClone(active),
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

  /**
   * Count one scope without materialising or sorting its entries. The panel's
   * first-paint summary only needs revision and total, so this keeps an
   * 8k-entry scope off the allocation-heavy `list()` path.
   */
  async count(scope: string): Promise<{ scope: ScopeId; revision: number; total: number }> {
    await this.ready();
    const id = this.scopeId(scope);
    ensureScope(this.state, id);
    return {
      scope: id,
      revision: this.state.revisions[id]!,
      total: Object.keys(this.state.entries[id]!).length,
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

  /** Read one resolved value with provenance and the per-layer chain. */
  async get(key: string, scope: string, options: { reveal?: boolean } = {}): Promise<EntryDetail> {
    await this.ready();
    const id = this.scopeId(scope);
    const resolved = await this.resolve(id);
    const found = resolved.values[keyId(key)];
    const reveal = options.reveal === true;
    const layers = this.layerChain(id, key, reveal);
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
  private layerChain(
    id: ScopeId,
    key: string,
    reveal: boolean,
  ): ReturnType<typeof buildLayerChain> {
    return buildLayerChain(this.layersFor(id), key, reveal);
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

  private savePlan(plan: ChangePlan): void {
    this.prunePlans();
    this.state.plans[plan.id] = plan;
  }

  /** Drop a staged plan without touching entries; returns whether it existed. */
  async discardPlan(planId: string): Promise<boolean> {
    await this.ready();
    if (!(planId in this.state.plans)) return false;
    delete this.state.plans[planId];
    await this.persist();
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
      undefined,
      this.now(),
    );
    this.savePlan(plan);
    await this.persist();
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
    const plan = createPlan(
      this.state,
      id,
      ops,
      diff,
      actor,
      this.config.planTtlMs,
      undefined,
      this.now(),
    );
    this.savePlan(plan);
    await this.persist();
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
      this.now(),
    );
    this.savePlan(plan);
    await this.persist();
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
    const plan = createPlan(
      this.state,
      id,
      ops,
      diff,
      actor,
      this.config.planTtlMs,
      ledger,
      this.now(),
    );
    this.savePlan(plan);
    await this.persist();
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

    const pathKey = seen.get("PATH");
    const pathEntry = pathKey === undefined ? undefined : entries[pathKey];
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

  /**
   * Append newly committed records to the independent monthly audit archive.
   *
   * Called only after `store.save` resolves, so a failed or rolled-back commit
   * never leaves a false "ok" line in the compliance archive. `auditArchivedSeq`
   * advances only for records handed to the append chain; `restoreAuditArchive`
   * seeds the watermark from the archive and backfills only the missing tail.
   */
  private queueAuditArchive(): void {
    if (this.config.auditArchive === false || this.auditDisposed) return;
    if (!this.auditRestored) {
      // Never archive against an unverified watermark: a failed startup scan
      // left the cursor at 0 and appending now would duplicate the archive.
      this.scheduleAuditRetry();
      return;
    }
    // Fast path for the many persists that do not add a journal record.
    if ((this.state.journal.at(-1)?.seq ?? 0) <= this.auditArchivedSeq) return;
    this.collectAuditPending();
    if (this.auditPending.length === 0) return;
    const blobs = this.blobs;
    if (!blobs?.append) {
      this.acknowledgeAuditPending();
      return;
    }
    this.auditWrites = this.auditWrites.then(() => this.flushAuditArchive());
  }

  /** Add every unarchived state record to the pending queue (idempotent). */
  private collectAuditPending(): void {
    const queued = new Set(this.auditPending.map((record) => record.seq));
    for (const record of this.allJournal()) {
      if (record.seq <= this.auditArchivedSeq || queued.has(record.seq)) continue;
      this.auditPending.push(record);
      queued.add(record.seq);
    }
    this.auditPending.sort((left, right) => left.seq - right.seq);
  }

  /** Drop pending records without writing (backend has no append capability). */
  private acknowledgeAuditPending(): void {
    const last = this.auditPending.at(-1)?.seq;
    if (last !== undefined) this.auditArchivedSeq = Math.max(this.auditArchivedSeq, last);
    this.auditPending = [];
  }

  /**
   * Append pending records month by month.
   *
   * Sequence order is preserved and the loop stops at the first failed month:
   * a later record must never overtake an earlier unarchived one, otherwise a
   * restart reading only the newest file would treat the gap as archived. On
   * failure the unarchived tail stays queued and a bounded backoff retry runs;
   * an append that already reached the file before failing can therefore be
   * retried (at-least-once), which is safer than silently dropping records.
   */
  private async flushAuditArchive(): Promise<void> {
    if (this.config.auditArchive === false || this.auditDisposed || !this.auditRestored) return;
    this.collectAuditPending();
    if (this.auditPending.length === 0) return;
    const blobs = this.blobs;
    if (!blobs?.append) {
      this.acknowledgeAuditPending();
      return;
    }
    // Group consecutive months so a first-enable backfill of a 1000-record
    // window costs one append per month, not one syscall per record.
    const groups: Array<{ month: string; records: JournalRecord[]; data: string }> = [];
    for (const record of this.auditPending) {
      const month = /^\d{4}-\d{2}/.test(record.ts)
        ? record.ts.slice(0, 7)
        : this.now().toISOString().slice(0, 7);
      const tail = groups.at(-1);
      const line = `${JSON.stringify(record)}\n`;
      if (tail && tail.month === month) {
        tail.records.push(record);
        tail.data += line;
      } else {
        groups.push({ month, records: [record], data: line });
      }
    }
    let archivedCount = 0;
    let lastSeq = this.auditArchivedSeq;
    for (const group of groups) {
      try {
        await blobs.append(`audit/${group.month}.ndjson`, group.data, {
          durable: this.config.journalFsync === true,
        });
      } catch (error) {
        this.recordAuditError(`${group.month}: ${(error as Error).message}`);
        this.scheduleAuditRetry();
        break;
      }
      archivedCount += group.records.length;
      lastSeq = Math.max(lastSeq, group.records.at(-1)?.seq ?? lastSeq);
    }
    if (archivedCount > 0) {
      this.auditPending = this.auditPending.slice(archivedCount);
      this.auditArchivedSeq = lastSeq;
    }
    if (this.auditPending.length === 0) {
      this.auditRetryAttempt = 0;
      this.clearAuditRetry();
    }
  }

  private recordAuditError(message: string): void {
    const safe = sanitizeDiagnosticText(message, 240);
    this.auditErrors.push(safe);
    if (this.auditErrors.length > 20) this.auditErrors.shift();
    this.diagnostics.record({
      level: "warn",
      event: "audit.archive_failed",
      source: "core",
      message: safe,
    });
  }

  private clearAuditRetry(): void {
    if (this.auditRetryTimer !== undefined) {
      clearTimeout(this.auditRetryTimer);
      this.auditRetryTimer = undefined;
    }
  }

  /** Retry a failed restore/flush with exponential backoff, capped at 60s. */
  private scheduleAuditRetry(): void {
    if (this.auditDisposed || this.auditRetryTimer !== undefined) return;
    if (this.config.auditArchive === false) return;
    const delay = Math.min(60_000, this.auditRetryMs * 2 ** Math.min(this.auditRetryAttempt, 5));
    this.auditRetryAttempt += 1;
    this.auditRetryTimer = setTimeout(() => {
      this.auditRetryTimer = undefined;
      if (this.auditDisposed || this.config.auditArchive === false) return;
      this.auditWrites = this.auditWrites.then(() =>
        this.auditRestored ? this.flushAuditArchive() : this.restoreAuditArchive(),
      );
    }, delay);
    this.auditRetryTimer.unref?.();
  }

  /**
   * Find the newest archived sequence and append any state records the
   * archive missed. Monthly files sort chronologically; only the newest file
   * can contain the largest sequence, so startup reads one small tail file
   * rather than the whole archive history. A failed scan leaves the cursor
   * unverified and retries before any append may run.
   */
  private async restoreAuditArchive(): Promise<void> {
    const blobs = this.blobs;
    if (!blobs?.append) {
      this.auditRestored = true;
      return;
    }
    try {
      const files = (await blobs.list("audit"))
        .filter((name) => /^audit\/\d{4}-\d{2}\.ndjson$/.test(name))
        .sort();
      const newest = files.at(-1);
      this.auditArchivedSeq = 0;
      if (newest) {
        const text = await blobs.get(newest);
        const lines = text?.trimEnd().split("\n") ?? [];
        // A crash can leave a partial trailing line. Walk back to the newest
        // complete JSON record so a partial tail does not re-archive the
        // whole live window.
        for (let index = lines.length - 1; index >= 0; index -= 1) {
          try {
            const seq = (JSON.parse(lines[index] ?? "") as { seq?: unknown }).seq;
            if (typeof seq === "number" && Number.isSafeInteger(seq) && seq > 0) {
              this.auditArchivedSeq = seq;
              break;
            }
          } catch {
            // Try the previous complete line.
          }
        }
      }
      this.auditRestored = true;
      this.auditRetryAttempt = 0;
      this.clearAuditRetry();
      // Read the archive watermark even when the setting is currently off, so
      // turning it on later does not re-append an existing archive.
      if (this.config.auditArchive === false) return;
      await this.flushAuditArchive();
    } catch (error) {
      this.auditRestored = false;
      this.recordAuditError(`restore: ${(error as Error).message}`);
      this.scheduleAuditRetry();
    }
  }

  /** Recent append-only audit failures, newest last (bounded to 20). */
  auditArchiveErrors(): readonly string[] {
    return this.auditErrors.slice();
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
          await this.blobs.put(name, segment.records.map((row) => JSON.stringify(row)).join("\n"), {
            durable: this.config.journalFsync,
          });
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

  /**
   * Recent audit records, newest first.
   *
   * `offset` skips that many newest records so a caller can page through the
   * archived trail without loading everything at once. `all` returns the whole
   * filtered trail in one call; it is intended for file export, not for the
   * interactive panel.
   */
  async journal(
    options: { scope?: string; op?: string; limit?: number; offset?: number; all?: boolean } = {},
  ): Promise<{
    records: JournalRecord[];
    total: number;
    offset: number;
    limit: number;
    summary: { byOp: Record<string, number>; byScope: Record<string, number>; lastAt?: string };
    archive: { enabled: boolean; errors: string[] };
  }> {
    await this.ready();
    const scope = options.scope ? this.scopeId(options.scope) : undefined;
    const all = this.allJournal();
    const filtered = all.filter(
      (record) =>
        (scope ? record.scope === scope || record.scope.startsWith(`${scope}:`) : true) &&
        (options.op ? record.op === options.op : true),
    );
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
    const offset = options.all ? 0 : Math.min(Math.max(options.offset ?? 0, 0), filtered.length);
    const end = filtered.length - offset;
    const start = options.all ? 0 : Math.max(0, end - limit);
    const byOp: Record<string, number> = {};
    const byScope: Record<string, number> = {};
    for (const record of all) {
      byOp[record.op] = (byOp[record.op] ?? 0) + 1;
      byScope[record.scope] = (byScope[record.scope] ?? 0) + 1;
    }
    return {
      records: filtered.slice(start, end).reverse(),
      total: filtered.length,
      offset,
      limit: options.all ? filtered.length : limit,
      summary: { byOp, byScope, lastAt: all.at(-1)?.ts },
      archive: {
        enabled: this.config.auditArchive !== false && Boolean(this.blobs?.append),
        errors: this.auditErrors.slice(-5),
      },
    };
  }

  /**
   * Record that clear-text secret values left the plugin.
   *
   * Reveals are reads, so this never advances a scope revision; it only appends
   * an audit row carrying the scope, actor and key names. Values are never
   * stored. Session scopes stay in memory by design, matching apply/rollback,
   * which skip session audits for the same reason.
   *
   * @param scope scope whose resolved view was revealed
   * @param keys keys whose clear-text value was disclosed
   * @param actor stable caller id such as `tool:env_get`
   * @returns whether the row was persisted, the normalized keys and, when it
   *   was not, a machine-readable reason
   */
  async recordReveal(
    scope: string,
    keys: readonly string[],
    actor = "tool:env_get",
  ): Promise<{ recorded: boolean; keys: string[]; seq?: number; reason?: string }> {
    await this.ready();
    const id = this.scopeId(scope);
    const normalized = [
      ...new Set(keys.map((key) => String(key).trim()).filter((key) => key.length > 0)),
    ].sort();
    if (normalized.length === 0) return { recorded: false, keys: [], reason: "no-keys" };
    if (isSessionScope(id)) return { recorded: false, keys: normalized, reason: "session" };
    // A failing commit restores the journal/seq snapshot it took before its
    // own write. Serialize the audit append with the same queue so a reveal
    // that lands mid-commit cannot be dropped by that rollback.
    return this.commits.run(async () => {
      this.state.seq += 1;
      const seq = this.state.seq;
      this.appendJournal({
        seq,
        ts: this.stamp(),
        op: "reveal",
        scope: id,
        actor,
        result: "ok",
        warnings: [],
        keys: normalized,
      });
      try {
        await this.persist();
      } catch (error) {
        // The in-memory row stays and rides the next successful save; the caller
        // still gets the values and a warning that durability was not confirmed.
        this.recordDiagnostic({
          level: "warn",
          event: "audit.reveal_persist_failed",
          source: "core",
          op: "reveal",
          scope: id,
          keys: normalized,
          message: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error)),
        });
        return { recorded: false, keys: normalized, seq, reason: "persist-failed" };
      }
      return { recorded: true, keys: normalized, seq };
    });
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
      this.now(),
    );
    this.savePlan(plan);
    await this.persist();
    return plan;
  }

  /** Read a staged plan. */
  async getPlan(planId: string): Promise<ChangePlan> {
    await this.ready();
    const plan = this.state.plans[planId];
    if (!plan) throw new EnvError(ErrorCode.planExpired, `plan not found: ${planId}`);
    return plan;
  }

  /** Apply a staged plan. Commits are serialized so one plan applies once. */
  async apply(planId: string, actor = "tool:env_apply"): Promise<ApplyResult> {
    await this.ready();
    return this.commits.run(() => this.commitPlan(planId, actor));
  }

  private async commitPlan(planId: string, actor: string): Promise<ApplyResult> {
    const plan = this.state.plans[planId];
    if (!plan) throw new EnvError(ErrorCode.planExpired, `plan not found: ${planId}`);
    if (new Date(plan.expiresAt).getTime() < this.now().getTime()) {
      delete this.state.plans[planId];
      try {
        await this.persist();
      } catch (error) {
        // The plan is unusable either way, but a failed cleanup must not leave
        // memory and disk disagreeing about whether it still exists.
        this.state.plans[planId] = plan;
        try {
          await this.persist();
        } catch {
          // Report the original cleanup failure; the plan stays retryable.
        }
        throw new EnvError(
          ErrorCode.stateInconsistent,
          `plan ${planId} expired, but its cleanup could not be saved: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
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
    const keys = plan.ops.map((op) => (op.op === "set" ? op.entry.key : op.key));
    const restore = {
      revision: current,
      ledger: this.state.ledgers[plan.scope],
      seq: this.state.seq,
      journal: [...this.state.journal],
      segments: structuredClone(this.state.journalSegments ?? {}),
    };
    try {
      this.state.entries[plan.scope] = next;
      this.state.revisions[plan.scope] = current + 1;
      if (plan.ledger) this.state.ledgers[plan.scope] = plan.ledger;
      delete this.state.plans[planId];
      if (!isSessionScope(plan.scope)) {
        this.state.seq += 1;
        this.appendJournal({
          seq: this.state.seq,
          ts: this.stamp(),
          op: "apply",
          scope: plan.scope,
          before: snapshot,
          after: String(this.state.revisions[plan.scope]),
          actor,
          result: "ok",
          warnings: [],
          keys,
          diff: plan.diff,
        });
        await this.flushJournal();
      }
      await this.persist();
    } catch (error) {
      // The document did not reach disk. Put memory back in the pre-apply
      // shape and keep the plan so the caller can retry instead of living in a
      // state no restart would reproduce.
      this.state.entries[plan.scope] = before;
      this.state.revisions[plan.scope] = restore.revision;
      if (restore.ledger) this.state.ledgers[plan.scope] = restore.ledger;
      else delete this.state.ledgers[plan.scope];
      this.state.plans[planId] = plan;
      this.state.seq = restore.seq;
      this.state.journal = restore.journal;
      this.state.journalSegments = restore.segments;
      try {
        await this.persist();
      } catch {
        // A second failure is reported by the original error; the restored
        // memory state is still what the next successful write would persist.
      }
      throw error;
    }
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
    } catch (error) {
      // Events are advisory; a listener failure must not fail a committed write.
      this.recordDiagnostic({
        level: "warn",
        event: "event.listener_failed",
        source: "core",
        op: name,
        message: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error)),
      });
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
    reason: Snapshot["reason"] = "apply",
    protect?: string,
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
      reason,
    };
    if (this.blobs && !isSessionScope(scope)) {
      await this.blobs.put(this.snapshotBlob(base), JSON.stringify({ entries, ledger }));
      this.state.snapshots[ref] = base;
    } else {
      // Session snapshots stay in memory only; writing their payload to a blob
      // would put process-local values back on disk.
      this.state.snapshots[ref] = { ...base, entries: structuredClone(entries) };
    }
    const refs = Object.values(this.state.snapshots)
      .filter((item) => item.scope === scope)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    while (refs.length > this.config.maxSnapshots) {
      // A rollback is reading `protect`; evicting it here would leave the
      // journal's `after` ref dangling while the compensation snapshot is
      // still being created.
      const index = refs.findIndex((item) => item.ref !== protect);
      if (index < 0) break;
      const oldest = refs.splice(index, 1)[0];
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

  /** Restore one snapshot as a new, itself undoable revision. */
  async rollback(ref: string, actor = "tool:env_rollback"): Promise<ApplyResult> {
    await this.ready();
    return this.commits.run(() => this.commitRollback(ref, actor));
  }

  private async commitRollback(ref: string, actor: string): Promise<ApplyResult> {
    const snapshot = await this.readSnapshot(ref, true);
    const entries = snapshot.entries ?? {};
    const scope = snapshot.scope;
    const current = this.state.entries[scope] ?? {};
    const revisionBefore = this.state.revisions[scope] ?? 0;
    const diff = this.diffFor(scope, entries);
    const compensation = await this.prepareSnapshot(scope, current, "rollback", ref);
    const restore = {
      ledger: this.state.ledgers[scope],
      journal: [...this.state.journal],
      segments: structuredClone(this.state.journalSegments ?? {}),
      seq: this.state.seq,
    };
    try {
      this.state.entries[scope] = structuredClone(entries);
      if (snapshot.ledger) this.state.ledgers[scope] = structuredClone(snapshot.ledger);
      this.state.revisions[scope] = revisionBefore + 1;
      if (!isSessionScope(scope)) {
        this.state.seq += 1;
        this.appendJournal({
          seq: this.state.seq,
          ts: this.stamp(),
          op: "rollback",
          scope,
          before: compensation,
          after: ref,
          actor,
          result: "ok",
          warnings: [],
          keys: diff.filter((row) => row.action !== "unchanged").map((row) => row.key),
          diff,
        });
        await this.flushJournal();
      }
      await this.persist();
    } catch (error) {
      this.state.entries[scope] = current;
      this.state.revisions[scope] = revisionBefore;
      if (restore.ledger) this.state.ledgers[scope] = restore.ledger;
      else delete this.state.ledgers[scope];
      this.state.journal = restore.journal;
      this.state.journalSegments = restore.segments;
      this.state.seq = restore.seq;
      try {
        await this.persist();
      } catch {
        // keep the original failure
      }
      throw error;
    }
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
      snapshotRef: compensation,
    };
  }

  /** Run diagnostics for one scope or every scope. */
  async diagnose(scope?: string): Promise<Diagnostic[]> {
    await this.ready();
    const windows = isWindowsPlatform();
    if (scope) return diagnoseScope(this.state, this.scopeId(scope), this.activeScopes(), windows);
    return diagnoseAll(this.state, this.activeScopes(), windows);
  }

  /**
   * Describe the host surface this instance is running on.
   *
   * Recomputed per call instead of captured at mount: services composed after
   * core (tools, credentials, settings) only appear once their own mount ran,
   * and a panel that opens later must see the steady state rather than the
   * ordering artefact of the first millisecond.
   */
  hostContract(): HostContractReport {
    return probeHostContract(this.ctx);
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
    const segments = splitPath(path.value, windows).filter((segment) => {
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
    /** Keys whose resolved value carries secret material, in any form. */
    secretKeys: string[];
  }> {
    await this.ready();
    const id = this.scopeId(scope);
    const resolved = await this.resolve(id);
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
      scopes: scopeChain(this.state, id, this.activeScopes()).map((node) => node.id),
      values,
      refs,
      redacted,
      secretKeys,
    };
  }

  /** Raw entry map of one scope, used by providers before writing. */
  async rawEntries(scope: string): Promise<Record<string, EnvEntry>> {
    await this.ready();
    return structuredClone(this.state.entries[this.scopeId(scope)] ?? {});
  }

  /**
   * Apply one external provider snapshot. The default `replace` mode matches a
   * full provider export and drops unlisted keys; `merge` updates only the keys
   * present in `values`. Vault references are never replaced by plaintext in
   * either mode.
   */
  async commitExternal(
    scope: string,
    values: Record<string, string>,
    options: { mode?: "replace" | "merge" } = {},
  ): Promise<number> {
    await this.ready();
    const mode = options.mode ?? "replace";
    if (mode !== "replace" && mode !== "merge") {
      throw new EnvError(ErrorCode.valueInvalid, `unknown external commit mode: ${String(mode)}`);
    }
    return this.commits.run(() => this.commitExternalEntries(scope, values, mode));
  }

  private async commitExternalEntries(
    scope: string,
    values: Record<string, string>,
    mode: "replace" | "merge",
  ): Promise<number> {
    const id = this.scopeId(scope);
    const node = ensureScope(this.state, id);
    if (node.readOnly) {
      throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
    }
    const before = this.state.entries[id] ?? {};
    const byId = new Map(Object.values(before).map((entry) => [keyId(entry.key), entry]));
    const entries: Record<string, EnvEntry> = mode === "merge" ? { ...before } : {};
    const warnings: string[] = [];
    for (const [key, value] of Object.entries(values)) {
      const existing = byId.get(keyId(key));
      if (existing?.kind === "ref") {
        // The provider only exposes resolved plaintext. Re-importing it would
        // turn a vault reference into a literal secret, so keep the reference
        // and tell the caller the external value was not adopted.
        entries[existing.key] = existing;
        warnings.push(`kept vault reference for ${existing.key}; external plaintext ignored`);
        continue;
      }
      if (existing) {
        // Keep kind/strategy/priority: an external provider changed the value,
        // not how the layer contributes to the merge.
        const updated = {
          ...existing,
          value: createEntry(existing.key, value).value,
          updatedAt: this.stamp(),
          updatedBy: "provider",
        } as EnvEntry;
        entries[existing.key] = updated;
        byId.set(keyId(existing.key), updated);
      } else {
        const created = createEntry(key, value, { actor: "provider" });
        entries[created.key] = created;
        // Track the new key immediately. Otherwise a later key that differs
        // only by case would create a second entry in the same Windows scope.
        byId.set(keyId(created.key), created);
      }
    }
    const diff = this.diffFor(id, entries);
    const snapshot = await this.prepareSnapshot(id, before, "external");
    const previousRevision = this.state.revisions[id] ?? 0;
    const restore = {
      seq: this.state.seq,
      journal: [...this.state.journal],
      segments: structuredClone(this.state.journalSegments ?? {}),
    };
    try {
      this.state.entries[id] = entries;
      this.state.revisions[id] = previousRevision + 1;
      if (!isSessionScope(id)) {
        this.state.seq += 1;
        this.appendJournal({
          seq: this.state.seq,
          ts: this.stamp(),
          op: "external",
          scope: id,
          before: snapshot,
          after: String(this.state.revisions[id]),
          actor: "provider",
          result: "ok",
          warnings,
          keys: diff.filter((row) => row.action !== "unchanged").map((row) => row.key),
          diff,
        });
        await this.flushJournal();
      }
      await this.persist();
    } catch (error) {
      // The provider snapshot did not reach disk. Restore the pre-commit
      // entries and audit chain so a retry starts from the same revision.
      this.state.entries[id] = before;
      this.state.revisions[id] = previousRevision;
      this.state.seq = restore.seq;
      this.state.journal = restore.journal;
      this.state.journalSegments = restore.segments;
      try {
        await this.persist();
      } catch (restoreError) {
        // The original failure stays authoritative; restored memory is the
        // shape the next successful write will persist.
        this.recordDiagnostic({
          level: "warn",
          event: "external.restore_persist_failed",
          source: "core",
          op: "external",
          scope: id,
          keys: Object.keys(entries),
          message: sanitizeDiagnosticText(
            restoreError instanceof Error ? restoreError.message : String(restoreError),
          ),
        });
      }
      throw error;
    }
    this.emit("env/changed", {
      scope: id,
      keys: Object.keys(entries),
      revision: this.state.revisions[id],
      op: "external",
    });
    return this.state.revisions[id] ?? 0;
  }

  /** Resolved values as a plain map, for child-process environments. */
  async resolvedMap(scope: string): Promise<Record<string, string>> {
    const resolved = await this.resolve(scope);
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(resolved.values)) out[key] = value.value;
    return out;
  }

  /** Release the store, project watchers and the cross-process writer lease. */
  async dispose(): Promise<void> {
    this.auditDisposed = true;
    this.clearAuditRetry();
    for (const watch of this.projectWatches.values()) watch.handle.close();
    this.projectWatches.clear();
    try {
      // Let an in-flight archive append finish before the store closes; a
      // queued retry was already cancelled above and the state journal lets
      // the next start backfill whatever was not confirmed yet.
      await this.auditWrites;
      // Flush only in-flight diagnostic appends, clear retry timers, then
      // release the store. Pending advisory lines are dropped by design so a
      // read-only/full disk can never hold up host teardown.
      await this.diagnostics.dispose();
      await this.store.close?.();
    } finally {
      const lease = this.ownerLease;
      this.ownerLease = undefined;
      await lease?.release();
    }
  }
}
