import { Service, type Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { type StateStore } from "./store.js";
import type { ApplyResult, ChangePlan, Diagnostic, DiffItem, EntryView, EnvEntry, EnvOp, JournalRecord, PathLedger, ScopeId, ScopeNode, SetOptions, Snapshot } from "./types.js";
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
/** Engine API exposed as `ctx.envCore`. */
export declare class EnvService extends Service {
    readonly config: Config;
    private store;
    private state;
    private readonly now;
    private initialized;
    private readonly initPromise;
    constructor(ctx: Context, config: Config, deps?: EnvServiceDeps);
    private init;
    /** Resolve after the state document is loaded. */
    ready(): Promise<void>;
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
    /** Stage one entry write; returns a plan that must be applied. */
    planSet(scope: string, key: string, value: string, options?: SetOptions): Promise<ChangePlan>;
    /** Stage one or more removals. */
    planUnset(scope: string, keys: readonly string[], actor?: string): Promise<ChangePlan>;
    /** Compute the diff a patch would produce without storing a plan. */
    preview(scope: string, patch: Record<string, string | null>, options?: SetOptions): Promise<DiffItem[]>;
    /** Snapshots, newest first. */
    snapshots(scope?: string): Promise<Snapshot[]>;
    /** Ledger of PATH segments managed in one scope. */
    ledger(scope: string): Promise<PathLedger>;
    /** Stage several entry writes in one revision-safe plan. */
    planBatch(scope: string, values: Record<string, string>, options?: SetOptions & {
        managed?: Record<string, string>;
        order?: readonly string[];
    }): Promise<ChangePlan>;
    /** Stage an arbitrary set of validated operations in one revision-safe plan. */
    planOps(scope: string, ops: EnvOp[], actor?: string): Promise<ChangePlan>;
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
    /** Recent audit records, newest first. */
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
    private takeSnapshot;
    /** Restore one snapshot. */
    rollback(ref: string): Promise<ApplyResult>;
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
    /** Release the store; called by the plugin disposer. */
    dispose(): Promise<void>;
}
