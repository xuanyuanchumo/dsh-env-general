import type { Context } from "@deepseek-ai/cordis";
import { CoreDiagnostics, type DiagnosticEntry, type DiagnosticInput, type DiagnosticsFileSink, type FailureAuditInput, type FailureAuditRecord } from "./diagnostics.js";
import type { ProjectFileInfo } from "./project-file.js";
import { SerialQueue } from "./serial.js";
import type { OwnerLease } from "./owner.js";
import type { HostContractReport } from "./host-contract.js";
import type { BlobStore, StateStore } from "./store.js";
import type { ApplyResult, ChangePlan, Diagnostic, DiffItem, EntryView, EntryDetail, EnvEntry, EnvOp, EnvState, JournalRecord, PathLedger, ProjectActivation, ProjectActivationPreview, ScopeId, ScopeNode, SetOptions, Snapshot } from "./types.js";
import { Config, buildLayerChain, type CoreHealthView, type ProjectWatch, type ProjectWatchView, type ResolveView } from "./service-contract.js";
export interface CoreServiceHost {
    readonly config: Config;
    store: StateStore;
    blobs: BlobStore | undefined;
    /** Effective data directory. Public so the panel can watch the same files. */
    readonly dataDir: string;
    state: EnvState;
    readonly now: () => Date;
    initialized: boolean;
    readonly initPromise: Promise<void>;
    readonly projectWatches: Map<string, ProjectWatch>;
    /**
     * Session-local project pointers. `state.activeProject` remains the last
     * activation for the panel and for callers without a session, but a tool
     * call must never resolve `project` through another session's pointer.
     */
    readonly sessionProjects: WeakMap<object, ProjectActivation>;
    /**
     * Live sessions by durable id, used by stateless panel HTTP requests. A
     * `WeakRef` keeps a closed session collectable while its activation still
     * owns a shared watcher or the panel hint.
     */
    readonly sessionRefs: Map<string, WeakRef<object>>;
    /**
     * Panel-only sessions that have no host object yet (or anymore). The stub
     * is kept stable so two panel requests for the same session share one
     * project pointer. The cap bounds memory from arbitrary header values.
     */
    readonly sessionStubs: Map<string, object>;
    /** Session that wrote the current global panel hint; not persisted. */
    activeProjectOwner: WeakRef<object> | undefined;
    journalChecked: boolean;
    readonly journalDeletes: string[];
    /** Serialized append-only audit writes; serialization prevents interleaving. */
    auditWrites: Promise<void>;
    /** Highest journal sequence confirmed present in the audit archive. */
    auditArchivedSeq: number;
    /** Records not yet confirmed archived; kept in seq order for prefix retries. */
    auditPending: JournalRecord[];
    /** True once the startup watermark scan completed (or append is unavailable). */
    auditRestored: boolean;
    auditRetryTimer: ReturnType<typeof setTimeout> | undefined;
    auditRetryAttempt: number;
    auditDisposed: boolean;
    readonly auditRetryMs: number;
    /** Recent archive failures; advisory and bounded to avoid unbounded memory. */
    readonly auditErrors: string[];
    /** Session-only human opt-in for machine-wide writes; never persisted. */
    machineWrite: boolean;
    /** Commits that mutate the state document run one at a time. */
    readonly commits: SerialQueue;
    /** Cross-process single-writer lease; absent for injected stores and opt-out. */
    ownerLease: OwnerLease | undefined;
    /** True when the service owns the medium and may emit the change marker. */
    readonly ownsStore: boolean;
    /** Bounded operational diagnostics and append-only failure audit. */
    readonly diagnostics: CoreDiagnostics;
    readonly diagnosticSink: DiagnosticsFileSink;
    initState: "starting" | "ready" | "locked" | "failed";
    initError: {
        code: string;
        message: string;
    };
    markerWarned: boolean;
    ctx: Context;
    readonly entries: EnvState["entries"];
    forwardDiagnostic(entry: DiagnosticEntry): void;
    init(hasExplicitStore: boolean, backendName: string): Promise<void>;
    prunePlans(): boolean;
    activeScopes(): {
        profile?: string;
        session?: string;
    };
    rememberSession(session: object): void;
    sessionFor(id: string): object;
    runInSession<T>(id: string | undefined, run: () => T | Promise<T>): Promise<T>;
    liveWatchOwners(watch: ProjectWatch): object[];
    addWatchOwner(watch: ProjectWatch, session: object | null): void;
    releaseWatchOwner(root: string, session: object | null): boolean;
    closeWatchIfUnowned(root: string, watch: ProjectWatch): boolean;
    activeProject(): ProjectActivation | undefined;
    scopeInUse(scope: ScopeId): boolean;
    scopeId(scope: string): ScopeId;
    purgeSessions(): boolean;
    ready(): Promise<void>;
    healthSnapshot(): CoreHealthView;
    recordDiagnostic(input: DiagnosticInput): DiagnosticEntry;
    recordFailure(input: FailureAuditInput): FailureAuditRecord;
    recentDiagnostics(limit?: number): DiagnosticEntry[];
    recentFailures(limit?: number): FailureAuditRecord[];
    flushDiagnostics(): Promise<void>;
    machineWriteAllowed(): boolean;
    machineWriteEnabled(): boolean;
    setMachineWriteEnabled(enabled: boolean): Promise<{
        enabled: boolean;
    }>;
    stamp(): string;
    persistableState(): EnvState;
    persist(): Promise<void>;
    revision(scope: string): Promise<number>;
    listScopes(): Promise<ScopeNode[]>;
    bindProject(name: string, origin: string, globs?: readonly string[]): Promise<ScopeNode>;
    projects(): Promise<ScopeNode[]>;
    removeProject(name: string, options?: {
        force?: boolean;
    }): Promise<{
        removed: true;
        scope: ScopeId;
        entries: number;
        snapshots: number;
        warnings?: string[];
    }>;
    removeProjectEntries(name: string, options: {
        force?: boolean;
    }): Promise<{
        removed: true;
        scope: ScopeId;
        entries: number;
        snapshots: number;
        warnings?: string[];
    }>;
    projectFor(cwd: string): Promise<ScopeNode | undefined>;
    discoverProject(cwd: string, fileName?: unknown): Promise<ProjectFileInfo | undefined>;
    previewProjectActivation(cwd: string, options?: {
        fileName?: string;
    }): Promise<ProjectActivationPreview>;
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
    watchProject(cwd: string, options?: {
        fileName?: string;
        apply?: boolean;
        debounceMs?: number;
    }): Promise<ProjectWatchView>;
    releaseSubsumedWatches(root: string, session: object | null | undefined, fileName?: string): Promise<void>;
    isDescendantPath(root: string, candidate: string): boolean;
    watchRootForRelease(cwd: string, fileName: string): Promise<string>;
    unwatchProject(cwd: string): Promise<{
        cwd: string;
        watching: boolean;
        removed: boolean;
    }>;
    deactivateProject(): Promise<boolean>;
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
    sameProjectRoot(left: string, right: string): boolean;
    refreshProject(cwd: string, options: {
        fileName?: string;
        apply?: boolean;
    }): Promise<ProjectActivation | null | undefined>;
    currentProject(): Promise<{
        active?: ProjectActivation;
        project?: ScopeNode;
        file?: ProjectFileInfo;
    }>;
    resolve(scope: string, windows?: boolean): Promise<ResolveView>;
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
    count(scope: string): Promise<{
        scope: ScopeId;
        revision: number;
        total: number;
    }>;
    toView(entry: EnvEntry, reveal: boolean): EntryView;
    get(key: string, scope: string, options?: {
        reveal?: boolean;
    }): Promise<EntryDetail>;
    layerChain(id: ScopeId, key: string, reveal: boolean): ReturnType<typeof buildLayerChain>;
    layersFor(id: ScopeId): {
        scope: ScopeId;
        entries: Record<string, EnvEntry>;
    }[];
    diffFor(scope: ScopeId, nextEntries: Record<string, EnvEntry>): DiffItem[];
    savePlan(plan: ChangePlan): void;
    discardPlan(planId: string): Promise<boolean>;
    planSet(scope: string, key: string, value: string, options?: SetOptions): Promise<ChangePlan>;
    planUnset(scope: string, keys: readonly string[], actor?: string): Promise<ChangePlan>;
    preview(scope: string, patch: Record<string, string | null>, options?: SetOptions): Promise<DiffItem[]>;
    snapshots(scope?: string): Promise<Snapshot[]>;
    ledger(scope: string): Promise<PathLedger>;
    planBatch(scope: string, values: Record<string, string>, options?: SetOptions & {
        managed?: Record<string, string>;
        order?: readonly string[];
    }): Promise<ChangePlan>;
    planOps(scope: string, ops: EnvOp[], actor?: string, ledger?: PathLedger): Promise<ChangePlan>;
    importEnv(scope: string, content: string, options?: SetOptions & {
        actor?: string;
    }): Promise<{
        plan: ChangePlan;
        count: number;
        keys: string[];
    }>;
    fixIssues(scope: string): Promise<{
        plan?: ChangePlan;
        actions: string[];
    }>;
    allJournal(): JournalRecord[];
    validateJournal(): void;
    appendJournal(record: JournalRecord): void;
    queueAuditArchive(): void;
    collectAuditPending(): void;
    acknowledgeAuditPending(): void;
    flushAuditArchive(): Promise<void>;
    recordAuditError(message: string): void;
    clearAuditRetry(): void;
    scheduleAuditRetry(): void;
    restoreAuditArchive(): Promise<void>;
    auditArchiveErrors(): readonly string[];
    segmentJournal(): void;
    pruneJournalSegments(): void;
    flushJournal(): Promise<void>;
    deleteJournalFiles(): Promise<void>;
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
    recordReveal(scope: string, keys: readonly string[], actor?: string): Promise<{
        recorded: boolean;
        keys: string[];
        seq?: number;
        reason?: string;
    }>;
    planPath(scope: string, value: string, managed: Record<string, string>, order: readonly string[], actor?: string): Promise<ChangePlan>;
    getPlan(planId: string): Promise<ChangePlan>;
    apply(planId: string, actor?: string): Promise<ApplyResult>;
    commitPlan(planId: string, actor: string): Promise<ApplyResult>;
    emit(name: string, payload: unknown): void;
    snapshotBlob(snapshot: Snapshot): string;
    readSnapshot(ref: string, required: false): Promise<Snapshot | undefined>;
    readSnapshot(ref: string, required: true): Promise<Snapshot>;
    prepareSnapshot(scope: ScopeId, entries: Record<string, EnvEntry>, reason?: Snapshot["reason"], protect?: string): Promise<string>;
    collectSnapshotBlobs(): Promise<void>;
    rollback(ref: string, actor?: string): Promise<ApplyResult>;
    commitRollback(ref: string, actor: string): Promise<ApplyResult>;
    diagnose(scope?: string): Promise<Diagnostic[]>;
    hostContract(): HostContractReport;
    fixPath(scope: string): Promise<ChangePlan | undefined>;
    export(scope: string, includeSecrets?: boolean): Promise<{
        scope: ScopeId;
        scopes: ScopeId[];
        values: Record<string, string>;
        refs: Record<string, string>;
        redacted: boolean;
        /** Keys whose resolved value carries secret material, in any form. */
        secretKeys: string[];
    }>;
    rawEntries(scope: string): Promise<Record<string, EnvEntry>>;
    commitExternal(scope: string, values: Record<string, string>, options?: {
        mode?: "replace" | "merge";
    }): Promise<number>;
    commitExternalEntries(scope: string, values: Record<string, string>, mode: "replace" | "merge"): Promise<number>;
    resolvedMap(scope: string): Promise<Record<string, string>>;
    dispose(): Promise<void>;
}
