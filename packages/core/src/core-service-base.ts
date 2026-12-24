// R43: EnvService state, constructor and shared lifecycle shell.
import type { Context } from "@deepseek-ai/cordis";
import {
  CoreDiagnostics,
  FileDiagnosticSink,
  type DiagnosticEntry,
  type DiagnosticsFileSink,
} from "./diagnostics.js";
import { SerialQueue } from "./serial.js";
import type { OwnerLease } from "./owner.js";
import { liveConfig } from "./live-config.js";
import { FileStateStore, defaultDataDir, type BlobStore, type StateStore } from "./store.js";
import type { EnvState, JournalRecord, ProjectActivation } from "./types.js";
import { Config, type EnvServiceDeps, type ProjectWatch } from "./service-contract.js";
import { Service } from "@deepseek-ai/cordis";

export abstract class CoreServiceBase extends Service {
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

  private get entries(): EnvState["entries"] {
    return this.state.entries;
  }

  protected abstract init(hasExplicitStore: boolean, backendName: string): Promise<void>;
}
