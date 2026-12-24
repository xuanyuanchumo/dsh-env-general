import { Service, type Context } from "@deepseek-ai/cordis";
import { type DiagnosticEntry, type DiagnosticInput, type FailureAuditInput, type FailureAuditRecord } from "./diagnostics.js";
import { type ProjectFileInfo } from "./project-file.js";
import { type HostContractReport } from "./host-contract.js";
import type { ApplyResult, ChangePlan, Diagnostic, DiffItem, EntryView, EntryDetail, EnvEntry, EnvOp, JournalRecord, PathLedger, ProjectActivation, ProjectActivationPreview, ScopeId, ScopeNode, SetOptions, Snapshot } from "./types.js";
import { Config, type CoreHealthView, type EnvServiceDeps, type ProjectWatchView, type ResolveView } from "./service-contract.js";
export { CHANGE_MARKER, Config } from "./service-contract.js";
export type { CoreHealthStatus, CoreHealthView, EnvServiceDeps, ProjectWatchView, ResolveView, } from "./service-contract.js";
/** Engine API exposed as `ctx.envCore`. */
export declare class EnvService extends Service {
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
    private init;
    /** Drop plans whose TTL elapsed before this process started. */
    private prunePlans;
    /** Active named scopes configured for this mount. */
    private activeScopes;
    /**
     * Remember a DSH session object by its durable id. A resumed session can
     * replace an older object with the same id; move the project pointer when
     * the replacement has none, so the panel and the host keep one answer.
     */
    private rememberSession;
    private sessionFor;
    /**
     * Run a stateless panel request under the session named by its URL. The
     * id is only a lookup key: an unknown or stale id gets an empty session,
     * never the global last activation.
     */
    runInSession<T>(id: string | undefined, run: () => T | Promise<T>): Promise<T>;
    /** Live owners of one watcher, pruning collected and duplicate references. */
    private liveWatchOwners;
    private addWatchOwner;
    /**
     * Release one session's (or the panel's) interest in a root. The watcher
     * closes only when no session and no panel interest remain, so a panel
     * deactivation can never stop a watcher another session still uses.
     */
    private releaseWatchOwner;
    /** Close a watcher whose last session/panel owner is gone. */
    private closeWatchIfUnowned;
    /** Active project for the current session, or the panel-wide last activation. */
    private activeProject;
    /** True when a live session or the panel hint still points at one scope. */
    private scopeInUse;
    /** Resolve the public `project` alias against the active project marker. */
    private scopeId;
    /**
     * Session scopes are process-local by contract. Drop any that survived a
     * previous process before the engine becomes visible.
     */
    private purgeSessions;
    /** Resolve after the state document is loaded. */
    ready(): Promise<void>;
    /**
     * Values-free health snapshot that also works while initialization failed
     * or the data directory is locked by another live host. Never awaits ready
     * and never throws, so `/health` and diagnostics can report the failure mode.
     */
    healthSnapshot(): CoreHealthView;
    /** Record one operational diagnostic event without awaiting state readiness. */
    recordDiagnostic(input: DiagnosticInput): DiagnosticEntry;
    /**
     * Record one rejected/failed operation in the bounded in-memory ring and
     * append-only failure audit. Never requires `ready()` and never throws.
     */
    recordFailure(input: FailureAuditInput): FailureAuditRecord;
    /** Recent in-memory diagnostic entries (oldest first). */
    recentDiagnostics(limit?: number): DiagnosticEntry[];
    /** Recent in-memory failure audit records (oldest first). */
    recentFailures(limit?: number): FailureAuditRecord[];
    /** Wait for queued diagnostic/failure audit appends (tests and diagnostics). */
    flushDiagnostics(): Promise<void>;
    /** Whether machine-level writes are allowed in this session (panel opt-in only). */
    machineWriteAllowed(): boolean;
    /** Whether the session-only panel opt-in is active. */
    machineWriteEnabled(): boolean;
    /**
     * Toggle the session-only machine-write opt-in. The panel calls this only
     * after an explicit human confirmation and elevation check; no tool exposes
     * it, and restarting the process always returns to the default-off state.
     */
    setMachineWriteEnabled(enabled: boolean): Promise<{
        enabled: boolean;
    }>;
    private stamp;
    /** Session scopes are process-local: they never enter the persisted document. */
    private persistableState;
    /** Persist everything except session-local scopes. */
    private persist;
    private get entries();
    /** Current revision of one scope. */
    revision(scope: string): Promise<number>;
    /** Known scopes. */
    listScopes(): Promise<ScopeNode[]>;
    /**
     * Register or update a project scope with a directory root and optional
     * relative globs. The deepest matching root wins during resolution.
     */
    bindProject(name: string, origin: string, globs?: readonly string[]): Promise<ScopeNode>;
    /** Project scopes with a registered directory root. */
    projects(): Promise<ScopeNode[]>;
    /**
     * Delete one project scope and its owned data. The active project and every
     * live session pointer must be released first; otherwise a later marker
     * event could resurrect a half-deleted scope. Existing entries require
     * `force` so an accidental click cannot erase a project's variables.
     */
    removeProject(name: string, options?: {
        force?: boolean;
    }): Promise<{
        removed: true;
        scope: ScopeId;
        entries: number;
        snapshots: number;
        warnings?: string[];
    }>;
    private removeProjectEntries;
    /** Deepest project scope matching one working directory. */
    projectFor(cwd: string): Promise<ScopeNode | undefined>;
    /** Read the nearest `.dshenv.toml` without changing state. */
    discoverProject(cwd: string, fileName?: string): Promise<ProjectFileInfo | undefined>;
    /**
     * Describe what activating the nearest marker would change, without binding
     * the project, writing entries, starting a watcher or touching
     * `activeProject`. The panel uses this to show a diff before committing.
     */
    previewProjectActivation(cwd: string, options?: {
        fileName?: string;
    }): Promise<ProjectActivationPreview>;
    /**
     * Bind the scope described by the nearest marker and copy its `[env]` entries
     * into the project scope. Only project configuration is written; the OS is
     * not touched. `apply:false` returns the plan without committing it.
     */
    activateProject(cwd: string, options?: {
        fileName?: string;
        apply?: boolean;
        watch?: boolean;
    }): Promise<{
        project: ScopeNode;
        file: ProjectFileInfo;
        plan?: ChangePlan;
        applied?: ApplyResult;
        active: ProjectActivation;
    }>;
    /**
     * Watch the activated marker and its ancestors. The callback re-reads the
     * nearest marker, rebinds the project and applies its `[env]` entries. This
     * is the portable substitute for a host cwd event: a marker edit is visible
     * while the panel stays open, and a newly created marker is picked up from
     * any watched parent.
     */
    watchProject(cwd: string, options?: {
        fileName?: string;
        apply?: boolean;
        debounceMs?: number;
    }): Promise<ProjectWatchView>;
    /**
     * Release the activating session's (or panel's) watchers that sit under a
     * newly activated root and no longer have a marker of their own. They were
     * installed before the root marker existed and observe the same ancestors, so
     * keeping them would let a later marker edit reactivate the parent after the
     * session moved elsewhere. A nested directory with its own marker is a
     * separate project and is kept.
     */
    private releaseSubsumedWatches;
    /** True when `candidate` is strictly below `root`. */
    private isDescendantPath;
    /**
     * Map a caller directory to the watcher key. Watchers are keyed by the
     * canonical project root, while callers may still hold the subdirectory they
     * activated from.
     */
    private watchRootForRelease;
    /**
     * Release this session's watch interest. A no-session call releases only
     * the panel slot, so it cannot stop a watcher a host session still uses.
     */
    unwatchProject(cwd: string): Promise<{
        cwd: string;
        watching: boolean;
        removed: boolean;
    }>;
    /** Clear the active project without deleting its scope or entries. */
    deactivateProject(): Promise<boolean>;
    /**
     * Align the active project with one host working directory. A marker found
     * from `cwd` activates the project; leaving every marker clears the active
     * project while keeping the project scope for later reuse. This method never
     * throws for a missing marker, so a host pre-step hook can call it directly.
     */
    syncProjectDirectory(cwd: string, options?: {
        fileName?: string;
        apply?: boolean;
        watch?: boolean;
    }): Promise<{
        action: "activated" | "deactivated" | "unchanged" | "none";
        cwd: string;
        active?: ProjectActivation;
        file?: ProjectFileInfo;
        previous?: ProjectActivation;
    }>;
    private sameProjectRoot;
    /** Rebind a marker change; `null` means the marker disappeared. */
    private refreshProject;
    /** Last project activated from a marker file. */
    currentProject(): Promise<{
        active?: ProjectActivation;
        project?: ScopeNode;
        file?: ProjectFileInfo;
    }>;
    /** Resolve every visible value of a scope. */
    resolve(scope: string, windows?: boolean): Promise<ResolveView>;
    /** List entries owned by one scope. */
    list(scope: string, options?: {
        prefix?: string;
        limit?: number;
        reveal?: boolean;
    }): Promise<{
        scope: ScopeId;
        revision: number;
        entries: EntryView[];
        total: number;
        truncated: boolean;
    }>;
    /**
     * Count one scope without materialising or sorting its entries. The panel's
     * first-paint summary only needs revision and total, so this keeps an
     * 8k-entry scope off the allocation-heavy `list()` path.
     */
    count(scope: string): Promise<{
        scope: ScopeId;
        revision: number;
        total: number;
    }>;
    private toView;
    /** Read one resolved value with provenance and the per-layer chain. */
    get(key: string, scope: string, options?: {
        reveal?: boolean;
    }): Promise<EntryDetail>;
    /** One row per scope in the chain, including the losing layers. */
    private layerChain;
    private layersFor;
    private diffFor;
    private savePlan;
    /** Drop a staged plan without touching entries; returns whether it existed. */
    discardPlan(planId: string): Promise<boolean>;
    /** Stage one entry write; returns a plan that must be applied. */
    planSet(scope: string, key: string, value: string, options?: SetOptions): Promise<ChangePlan>;
    /** Stage one or more removals. */
    planUnset(scope: string, keys: readonly string[], actor?: string): Promise<ChangePlan>;
    /** Compute the diff a patch would produce without storing a plan. */
    preview(scope: string, patch: Record<string, string | null>, options?: SetOptions): Promise<DiffItem[]>;
    /** Snapshots, newest first. Payloads are hydrated from their blobs. */
    snapshots(scope?: string): Promise<Snapshot[]>;
    /** Ledger of PATH segments managed in one scope. */
    ledger(scope: string): Promise<PathLedger>;
    /** Stage several entry writes in one revision-safe plan. */
    planBatch(scope: string, values: Record<string, string>, options?: SetOptions & {
        managed?: Record<string, string>;
        order?: readonly string[];
    }): Promise<ChangePlan>;
    /** Stage an arbitrary set of validated operations in one revision-safe plan. */
    planOps(scope: string, ops: EnvOp[], actor?: string, ledger?: PathLedger): Promise<ChangePlan>;
    /** Parse a `.env` document and stage every record as one plan. */
    importEnv(scope: string, content: string, options?: SetOptions & {
        actor?: string;
    }): Promise<{
        plan: ChangePlan;
        count: number;
        keys: string[];
    }>;
    /**
     * Stage the safe, reversible part of a repair: case duplicates in one scope,
     * duplicate PATH segments and ledger entries whose directory disappeared.
     * Ambiguous precedence (C_shadow / C_amb) is reported, not rewritten.
     */
    fixIssues(scope: string): Promise<{
        plan?: ChangePlan;
        actions: string[];
    }>;
    /** Combine archived segments with the live journal window, sorted by seq. */
    private allJournal;
    /** Fail fast when persisted records skip a sequence number. */
    private validateJournal;
    /** Append one record and move the oldest window into an immutable segment. */
    private appendJournal;
    /**
     * Append newly committed records to the independent monthly audit archive.
     *
     * Called only after `store.save` resolves, so a failed or rolled-back commit
     * never leaves a false "ok" line in the compliance archive. `auditArchivedSeq`
     * advances only for records handed to the append chain; `restoreAuditArchive`
     * seeds the watermark from the archive and backfills only the missing tail.
     */
    private queueAuditArchive;
    /** Add every unarchived state record to the pending queue (idempotent). */
    private collectAuditPending;
    /** Drop pending records without writing (backend has no append capability). */
    private acknowledgeAuditPending;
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
    private flushAuditArchive;
    private recordAuditError;
    private clearAuditRetry;
    /** Retry a failed restore/flush with exponential backoff, capped at 60s. */
    private scheduleAuditRetry;
    /**
     * Find the newest archived sequence and append any state records the
     * archive missed. Monthly files sort chronologically; only the newest file
     * can contain the largest sequence, so startup reads one small tail file
     * rather than the whole archive history. A failed scan leaves the cursor
     * unverified and retries before any append may run.
     */
    private restoreAuditArchive;
    /** Recent append-only audit failures, newest last (bounded to 20). */
    auditArchiveErrors(): readonly string[];
    private segmentJournal;
    /** Drop archived segments beyond the count/age window; queue their files. */
    private pruneJournalSegments;
    /** Mirror archived segments to `<data>/journal/<id>.ndjson`; failures only warn. */
    private flushJournal;
    private deleteJournalFiles;
    /**
     * Recent audit records, newest first.
     *
     * `offset` skips that many newest records so a caller can page through the
     * archived trail without loading everything at once. `all` returns the whole
     * filtered trail in one call; it is intended for file export, not for the
     * interactive panel.
     */
    journal(options?: {
        scope?: string;
        op?: string;
        limit?: number;
        offset?: number;
        all?: boolean;
    }): Promise<{
        records: JournalRecord[];
        total: number;
        offset: number;
        limit: number;
        summary: {
            byOp: Record<string, number>;
            byScope: Record<string, number>;
            lastAt?: string;
        };
        archive: {
            enabled: boolean;
            errors: string[];
        };
    }>;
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
    recordReveal(scope: string, keys: readonly string[], actor?: string): Promise<{
        recorded: boolean;
        keys: string[];
        seq?: number;
        reason?: string;
    }>;
    /** Stage a PATH rewrite that replaces managed segments. */
    planPath(scope: string, value: string, managed: Record<string, string>, order: readonly string[], actor?: string): Promise<ChangePlan>;
    /** Read a staged plan. */
    getPlan(planId: string): Promise<ChangePlan>;
    /** Apply a staged plan. Commits are serialized so one plan applies once. */
    apply(planId: string, actor?: string): Promise<ApplyResult>;
    private commitPlan;
    private emit;
    private snapshotBlob;
    private readSnapshot;
    /**
     * Persist a content-addressed snapshot. Entries go to a blob when the store
     * provides one, keeping the state document small; otherwise they stay inline.
     */
    private prepareSnapshot;
    /** Delete snapshot blobs that no scope metadata references any more. */
    private collectSnapshotBlobs;
    /** Restore one snapshot as a new, itself undoable revision. */
    rollback(ref: string, actor?: string): Promise<ApplyResult>;
    private commitRollback;
    /** Run diagnostics for one scope or every scope. */
    diagnose(scope?: string): Promise<Diagnostic[]>;
    /**
     * Describe the host surface this instance is running on.
     *
     * Recomputed per call instead of captured at mount: services composed after
     * core (tools, credentials, settings) only appear once their own mount ran,
     * and a panel that opens later must see the steady state rather than the
     * ordering artefact of the first millisecond.
     */
    hostContract(): HostContractReport;
    /** Remove duplicate PATH segments in one scope. */
    fixPath(scope: string): Promise<ChangePlan | undefined>;
    /** Export visible values, redacted by default. */
    export(scope: string, includeSecrets?: boolean): Promise<{
        scope: ScopeId;
        scopes: ScopeId[];
        values: Record<string, string>;
        refs: Record<string, string>;
        redacted: boolean;
        /** Keys whose resolved value carries secret material, in any form. */
        secretKeys: string[];
    }>;
    /** Raw entry map of one scope, used by providers before writing. */
    rawEntries(scope: string): Promise<Record<string, EnvEntry>>;
    /**
     * Apply one external provider snapshot. The default `replace` mode matches a
     * full provider export and drops unlisted keys; `merge` updates only the keys
     * present in `values`. Vault references are never replaced by plaintext in
     * either mode.
     */
    commitExternal(scope: string, values: Record<string, string>, options?: {
        mode?: "replace" | "merge";
    }): Promise<number>;
    private commitExternalEntries;
    /** Resolved values as a plain map, for child-process environments. */
    resolvedMap(scope: string): Promise<Record<string, string>>;
    /** Release the store, project watchers and the cross-process writer lease. */
    dispose(): Promise<void>;
}
