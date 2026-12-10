import { Service, type Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { type ProjectFileInfo } from "./project-file.js";
import { type StateStore } from "./store.js";
import type { ApplyResult, ChangePlan, Diagnostic, DiffItem, EntryView, EnvEntry, EnvOp, JournalRecord, PathLedger, ProjectActivation, ProjectActivationPreview, ScopeId, ScopeNode, SetOptions, Snapshot } from "./types.js";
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
export declare const Config: Schema<Config>;
/** Where the engine keeps state. */
export interface EnvServiceDeps {
    store?: StateStore;
    now?: () => Date;
}
/** Resolved view of one scope. */
export interface ResolveView {
    scope: ScopeId;
    revision: number;
    values: Record<string, {
        value: string;
        kind: string;
        secret: boolean;
        sources: ScopeId[];
    }>;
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
export declare class EnvService extends Service {
    readonly config: Config;
    private store;
    private blobs;
    private readonly dataDir;
    private state;
    private readonly now;
    private initialized;
    private readonly initPromise;
    private readonly projectWatches;
    private journalChecked;
    private readonly journalDeletes;
    /** Session-only human opt-in for machine-wide writes; never persisted. */
    private machineWrite;
    constructor(ctx: Context, config: Config, deps?: EnvServiceDeps);
    private init;
    /** Drop plans whose TTL elapsed before this process started. */
    private prunePlans;
    /** Active named scopes configured for this mount. */
    private activeScopes;
    /** Resolve the public `project` alias against the active project marker. */
    private scopeId;
    /**
     * Session scopes are process-local by contract. Drop any that survived a
     * previous process before the engine becomes visible.
     */
    private purgeSessions;
    /** Resolve after the state document is loaded. */
    ready(): Promise<void>;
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
    /** Stop watching one directory. Returns false when no watcher was installed. */
    unwatchProject(cwd: string): Promise<{
        cwd: string;
        watching: false;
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
    private toView;
    /** Read one resolved value with provenance. */
    get(key: string, scope: string, options?: {
        reveal?: boolean;
    }): Promise<{
        key: string;
        kind: string;
        value?: string;
        masked: boolean;
        sources: ScopeId[];
    }>;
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
    private segmentJournal;
    /** Drop archived segments beyond the count/age window; queue their files. */
    private pruneJournalSegments;
    /** Mirror archived segments to `<data>/journal/<id>.ndjson`; failures only warn. */
    private flushJournal;
    private deleteJournalFiles;
    /** Recent audit records, newest first. Archived segments remain visible. */
    journal(options?: {
        scope?: string;
        op?: string;
        limit?: number;
    }): Promise<{
        records: JournalRecord[];
        total: number;
        summary: {
            byOp: Record<string, number>;
            byScope: Record<string, number>;
            lastAt?: string;
        };
    }>;
    /** Stage a PATH rewrite that replaces managed segments. */
    planPath(scope: string, value: string, managed: Record<string, string>, order: readonly string[], actor?: string): Promise<ChangePlan>;
    /** Read a staged plan. */
    getPlan(planId: string): Promise<ChangePlan>;
    /** Apply a staged plan. */
    apply(planId: string, actor?: string): Promise<ApplyResult>;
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
    /** Restore one snapshot. */
    rollback(ref: string, actor?: string): Promise<ApplyResult>;
    /** Run diagnostics for one scope or every scope. */
    diagnose(scope?: string): Promise<Diagnostic[]>;
    /** Remove duplicate PATH segments in one scope. */
    fixPath(scope: string): Promise<ChangePlan | undefined>;
    /** Export visible values, redacted by default. */
    export(scope: string, includeSecrets?: boolean): Promise<{
        scope: ScopeId;
        scopes: ScopeId[];
        values: Record<string, string>;
        refs: Record<string, string>;
        redacted: boolean;
    }>;
    /** Raw entry map of one scope, used by providers before writing. */
    rawEntries(scope: string): Promise<Record<string, EnvEntry>>;
    /** Replace one scope's entries after an external provider succeeded. */
    commitExternal(scope: string, values: Record<string, string>): Promise<number>;
    /** Resolved values as a plain map, for child-process environments. */
    resolvedMap(scope: string): Promise<Record<string, string>>;
    /** Release the store and all project watchers; called by the plugin disposer. */
    dispose(): Promise<void>;
}
