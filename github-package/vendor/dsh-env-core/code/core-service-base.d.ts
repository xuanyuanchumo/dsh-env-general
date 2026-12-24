import type { Context } from "@deepseek-ai/cordis";
import { Config, type EnvServiceDeps } from "./service-contract.js";
import { Service } from "@deepseek-ai/cordis";
export declare abstract class CoreServiceBase extends Service {
    readonly config: Config;
    private store;
    private blobs;
    /** Effective data directory. Public so the panel can watch the same files. */
    readonly dataDir: string;
    private state;
    private readonly now;
    private initialized;
    private readonly initPromise;
    private readonly projectWatches;
    /**
     * Session-local project pointers. `state.activeProject` remains the last
     * activation for the panel and for callers without a session, but a tool
     * call must never resolve `project` through another session's pointer.
     */
    private readonly sessionProjects;
    /**
     * Live sessions by durable id, used by stateless panel HTTP requests. A
     * `WeakRef` keeps a closed session collectable while its activation still
     * owns a shared watcher or the panel hint.
     */
    private readonly sessionRefs;
    /**
     * Panel-only sessions that have no host object yet (or anymore). The stub
     * is kept stable so two panel requests for the same session share one
     * project pointer. The cap bounds memory from arbitrary header values.
     */
    private readonly sessionStubs;
    /** Session that wrote the current global panel hint; not persisted. */
    private activeProjectOwner;
    private journalChecked;
    private readonly journalDeletes;
    /** Serialized append-only audit writes; serialization prevents interleaving. */
    private auditWrites;
    /** Highest journal sequence confirmed present in the audit archive. */
    private auditArchivedSeq;
    /** Records not yet confirmed archived; kept in seq order for prefix retries. */
    private auditPending;
    /** True once the startup watermark scan completed (or append is unavailable). */
    private auditRestored;
    private auditRetryTimer;
    private auditRetryAttempt;
    private auditDisposed;
    private readonly auditRetryMs;
    /** Recent archive failures; advisory and bounded to avoid unbounded memory. */
    private readonly auditErrors;
    /** Session-only human opt-in for machine-wide writes; never persisted. */
    private machineWrite;
    /** Commits that mutate the state document run one at a time. */
    private readonly commits;
    /** Cross-process single-writer lease; absent for injected stores and opt-out. */
    private ownerLease;
    /** True when the service owns the medium and may emit the change marker. */
    private readonly ownsStore;
    /** Bounded operational diagnostics and append-only failure audit. */
    private readonly diagnostics;
    private readonly diagnosticSink?;
    private initState;
    private initError?;
    private markerWarned;
    constructor(ctx: Context, config: Config, deps?: EnvServiceDeps);
    /** Mirror normalized diagnostic events to the optional host logger. */
    private forwardDiagnostic;
    private get entries();
    protected abstract init(hasExplicitStore: boolean, backendName: string): Promise<void>;
}
