// R43: public EnvService method signatures and delegation map.
import type {
  DiagnosticEntry,
  DiagnosticInput,
  FailureAuditInput,
  FailureAuditRecord,
} from "./diagnostics.js";
import type { ProjectFileInfo } from "./project-file.js";
import type { HostContractReport } from "./host-contract.js";
import type {
  ApplyResult,
  ChangePlan,
  Diagnostic,
  DiffItem,
  EntryView,
  EntryDetail,
  EnvEntry,
  EnvOp,
  JournalRecord,
  PathLedger,
  ProjectActivation,
  ProjectActivationPreview,
  ScopeId,
  ScopeNode,
  SetOptions,
  Snapshot,
} from "./types.js";
import type { CoreHealthView, ProjectWatchView, ResolveView } from "./service-contract.js";

export interface CoreServiceFacade {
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
  setMachineWriteEnabled(enabled: boolean): Promise<{ enabled: boolean }>;
  /** Release the store, project watchers and the cross-process writer lease. */
  dispose(): Promise<void>;
  /**
   * Run a stateless panel request under the session named by its URL. The
   * id is only a lookup key: an unknown or stale id gets an empty session,
   * never the global last activation.
   */
  runInSession<T>(id: string | undefined, run: () => T | Promise<T>): Promise<T>;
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
  removeProject(
    name: string,
    options?: { force?: boolean },
  ): Promise<{
    removed: true;
    scope: ScopeId;
    entries: number;
    snapshots: number;
    warnings?: string[];
  }>;
  /** Deepest project scope matching one working directory. */
  projectFor(cwd: string): Promise<ScopeNode | undefined>;
  /** Read the nearest `.dshenv.toml` without changing state. */
  discoverProject(cwd: string, fileName?: unknown): Promise<ProjectFileInfo | undefined>;
  /**
   * Describe what activating the nearest marker would change, without binding
   * the project, writing entries, starting a watcher or touching
   * `activeProject`. The panel uses this to show a diff before committing.
   */
  previewProjectActivation(
    cwd: string,
    options?: { fileName?: string },
  ): Promise<ProjectActivationPreview>;
  /** Last project activated from a marker file. */
  currentProject(): Promise<{
    active?: ProjectActivation;
    project?: ScopeNode;
    file?: ProjectFileInfo;
  }>;
  /**
   * Bind the scope described by the nearest marker and copy its `[env]` entries
   * into the project scope. Only project configuration is written; the OS is
   * not touched. `apply:false` returns the plan without committing it.
   */
  activateProject(
    cwd: string,
    options?: { fileName?: string; apply?: boolean; watch?: boolean },
  ): Promise<{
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
  watchProject(
    cwd: string,
    options?: { fileName?: string; apply?: boolean; debounceMs?: number },
  ): Promise<ProjectWatchView>;
  /**
   * Release this session's watch interest. A no-session call releases only
   * the panel slot, so it cannot stop a watcher a host session still uses.
   */
  unwatchProject(cwd: string): Promise<{ cwd: string; watching: boolean; removed: boolean }>;
  /** Clear the active project without deleting its scope or entries. */
  deactivateProject(): Promise<boolean>;
  /**
   * Align the active project with one host working directory. A marker found
   * from `cwd` activates the project; leaving every marker clears the active
   * project while keeping the project scope for later reuse. This method never
   * throws for a missing marker, so a host pre-step hook can call it directly.
   */
  syncProjectDirectory(
    cwd: string,
    options?: { fileName?: string; apply?: boolean; watch?: boolean },
  ): Promise<{
    action: "activated" | "deactivated" | "unchanged" | "none";
    cwd: string;
    active?: ProjectActivation;
    file?: ProjectFileInfo;
    previous?: ProjectActivation;
  }>;
  /** Current revision of one scope. */
  revision(scope: string): Promise<number>;
  /** Known scopes. */
  listScopes(): Promise<ScopeNode[]>;
  /** Resolve every visible value of a scope. */
  resolve(scope: string, windows?: boolean): Promise<ResolveView>;
  /** List entries owned by one scope. */
  list(
    scope: string,
    options?: { prefix?: string; limit?: number; reveal?: boolean },
  ): Promise<{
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
  count(scope: string): Promise<{ scope: ScopeId; revision: number; total: number }>;
  /** Read one resolved value with provenance and the per-layer chain. */
  get(key: string, scope: string, options?: { reveal?: boolean }): Promise<EntryDetail>;
  /** Snapshots, newest first. Payloads are hydrated from their blobs. */
  snapshots(scope?: string): Promise<Snapshot[]>;
  /** Ledger of PATH segments managed in one scope. */
  ledger(scope: string): Promise<PathLedger>;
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
  /** Export visible values, redacted by default. */
  export(
    scope: string,
    includeSecrets?: boolean,
  ): Promise<{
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
  /** Resolved values as a plain map, for child-process environments. */
  resolvedMap(scope: string): Promise<Record<string, string>>;
  /** Drop a staged plan without touching entries; returns whether it existed. */
  discardPlan(planId: string): Promise<boolean>;
  /** Stage one entry write; returns a plan that must be applied. */
  planSet(scope: string, key: string, value: string, options?: SetOptions): Promise<ChangePlan>;
  /** Stage one or more removals. */
  planUnset(scope: string, keys: readonly string[], actor?: string): Promise<ChangePlan>;
  /** Compute the diff a patch would produce without storing a plan. */
  preview(
    scope: string,
    patch: Record<string, string | null>,
    options?: SetOptions,
  ): Promise<DiffItem[]>;
  /** Stage several entry writes in one revision-safe plan. */
  planBatch(
    scope: string,
    values: Record<string, string>,
    options?: SetOptions & { managed?: Record<string, string>; order?: readonly string[] },
  ): Promise<ChangePlan>;
  /** Stage an arbitrary set of validated operations in one revision-safe plan. */
  planOps(scope: string, ops: EnvOp[], actor?: string, ledger?: PathLedger): Promise<ChangePlan>;
  /** Parse a `.env` document and stage every record as one plan. */
  importEnv(
    scope: string,
    content: string,
    options?: SetOptions & { actor?: string },
  ): Promise<{ plan: ChangePlan; count: number; keys: string[] }>;
  /**
   * Stage the safe, reversible part of a repair: case duplicates in one scope,
   * duplicate PATH segments and ledger entries whose directory disappeared.
   * Ambiguous precedence (C_shadow / C_amb) is reported, not rewritten.
   */
  fixIssues(scope: string): Promise<{ plan?: ChangePlan; actions: string[] }>;
  /** Stage a PATH rewrite that replaces managed segments. */
  planPath(
    scope: string,
    value: string,
    managed: Record<string, string>,
    order: readonly string[],
    actor?: string,
  ): Promise<ChangePlan>;
  /** Read a staged plan. */
  getPlan(planId: string): Promise<ChangePlan>;
  /** Recent append-only audit failures, newest last (bounded to 20). */
  auditArchiveErrors(): readonly string[];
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
    summary: { byOp: Record<string, number>; byScope: Record<string, number>; lastAt?: string };
    archive: { enabled: boolean; errors: string[] };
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
  recordReveal(
    scope: string,
    keys: readonly string[],
    actor?: string,
  ): Promise<{ recorded: boolean; keys: string[]; seq?: number; reason?: string }>;
  /** Restore one snapshot as a new, itself undoable revision. */
  rollback(ref: string, actor?: string): Promise<ApplyResult>;
  /** Apply a staged plan. Commits are serialized so one plan applies once. */
  apply(planId: string, actor?: string): Promise<ApplyResult>;
  /** Remove duplicate PATH segments in one scope. */
  fixPath(scope: string): Promise<ChangePlan | undefined>;
  /**
   * Apply one external provider snapshot. The default `replace` mode matches a
   * full provider export and drops unlisted keys; `merge` updates only the keys
   * present in `values`. Vault references are never replaced by plaintext in
   * either mode.
   */
  commitExternal(
    scope: string,
    values: Record<string, string>,
    options?: { mode?: "replace" | "merge" },
  ): Promise<number>;
}

export const CORE_SERVICE_DELEGATES: Readonly<
  Record<string, readonly (readonly [string, string])[]>
> = {
  lifecycle: [
    ["init", "init"],
    ["prunePlans", "prunePlans"],
    ["purgeSessions", "purgeSessions"],
    ["ready", "ready"],
    ["healthSnapshot", "healthSnapshot"],
    ["recordDiagnostic", "recordDiagnostic"],
    ["recordFailure", "recordFailure"],
    ["recentDiagnostics", "recentDiagnostics"],
    ["recentFailures", "recentFailures"],
    ["flushDiagnostics", "flushDiagnostics"],
    ["machineWriteAllowed", "machineWriteAllowed"],
    ["machineWriteEnabled", "machineWriteEnabled"],
    ["setMachineWriteEnabled", "setMachineWriteEnabled"],
    ["stamp", "stamp"],
    ["persistableState", "persistableState"],
    ["persist", "persist"],
    ["dispose", "dispose"],
    ["scopeId", "scopeId"],
  ],
  projectWatch: [
    ["activeScopes", "activeScopes"],
    ["rememberSession", "rememberSession"],
    ["sessionFor", "sessionFor"],
    ["runInSession", "runInSession"],
    ["liveWatchOwners", "liveWatchOwners"],
    ["addWatchOwner", "addWatchOwner"],
    ["releaseWatchOwner", "releaseWatchOwner"],
    ["closeWatchIfUnowned", "closeWatchIfUnowned"],
    ["activeProject", "activeProject"],
    ["scopeInUse", "scopeInUse"],
    ["isDescendantPath", "isDescendantPath"],
    ["watchRootForRelease", "watchRootForRelease"],
    ["releaseSubsumedWatches", "releaseSubsumedWatches"],
    ["sameProjectRoot", "sameProjectRoot"],
    ["refreshProject", "refreshProject"],
  ],
  project: [
    ["bindProject", "bindProject"],
    ["projects", "projects"],
    ["removeProject", "removeProject"],
    ["removeProjectEntries", "removeProjectEntries"],
    ["projectFor", "projectFor"],
    ["discoverProject", "discoverProject"],
    ["previewProjectActivation", "previewProjectActivation"],
    ["currentProject", "currentProject"],
  ],
  projectActivation: [
    ["activateProject", "activateProject"],
    ["watchProject", "watchProject"],
    ["unwatchProject", "unwatchProject"],
    ["deactivateProject", "deactivateProject"],
    ["syncProjectDirectory", "syncProjectDirectory"],
  ],
  values: [
    ["revision", "revision"],
    ["listScopes", "listScopes"],
    ["resolve", "resolveService"],
    ["list", "list"],
    ["count", "count"],
    ["toView", "toView"],
    ["get", "get"],
    ["layerChain", "layerChain"],
    ["layersFor", "layersFor"],
    ["diffFor", "diffFor"],
    ["savePlan", "savePlan"],
    ["snapshots", "snapshots"],
    ["ledger", "ledger"],
    ["diagnose", "diagnose"],
    ["hostContract", "hostContract"],
    ["export", "exportService"],
    ["rawEntries", "rawEntries"],
    ["resolvedMap", "resolvedMap"],
  ],
  plans: [
    ["discardPlan", "discardPlan"],
    ["planSet", "planSet"],
    ["planUnset", "planUnset"],
    ["preview", "preview"],
    ["planBatch", "planBatch"],
    ["planOps", "planOps"],
    ["importEnv", "importEnv"],
    ["fixIssues", "fixIssues"],
    ["planPath", "planPath"],
    ["getPlan", "getPlan"],
  ],
  journal: [
    ["allJournal", "allJournal"],
    ["validateJournal", "validateJournal"],
    ["appendJournal", "appendJournal"],
    ["queueAuditArchive", "queueAuditArchive"],
    ["collectAuditPending", "collectAuditPending"],
    ["acknowledgeAuditPending", "acknowledgeAuditPending"],
    ["flushAuditArchive", "flushAuditArchive"],
    ["recordAuditError", "recordAuditError"],
    ["clearAuditRetry", "clearAuditRetry"],
    ["scheduleAuditRetry", "scheduleAuditRetry"],
    ["restoreAuditArchive", "restoreAuditArchive"],
    ["auditArchiveErrors", "auditArchiveErrors"],
    ["segmentJournal", "segmentJournal"],
    ["pruneJournalSegments", "pruneJournalSegments"],
    ["flushJournal", "flushJournal"],
    ["deleteJournalFiles", "deleteJournalFiles"],
    ["journal", "journal"],
    ["recordReveal", "recordReveal"],
  ],
  snapshots: [
    ["snapshotBlob", "snapshotBlob"],
    ["readSnapshot", "readSnapshot"],
    ["prepareSnapshot", "prepareSnapshot"],
    ["collectSnapshotBlobs", "collectSnapshotBlobs"],
    ["rollback", "rollback"],
    ["commitRollback", "commitRollback"],
  ],
  apply: [
    ["apply", "apply"],
    ["commitPlan", "commitPlan"],
    ["emit", "emit"],
    ["fixPath", "fixPath"],
    ["commitExternal", "commitExternal"],
    ["commitExternalEntries", "commitExternalEntries"],
  ],
};
