/**
 * Shared vocabulary of the environment model.
 * @module dsh-env-core/types
 */
/** Scope kinds from strongest system layer to weakest project layer. */
export type ScopeKind = "sys" | "user" | "dshGlobal" | "profile" | "session" | "project";
/** Full scope identifier, e.g. `user`, `profile:desktop`, `project:demo`. */
export type ScopeId = string;
/**
 * Merge strategy of one entry.
 * `mask` is a tombstone: it hides every weaker definition of the key and is
 * itself hidden by a stronger `replace`.
 */
export type Strategy = "replace" | "prepend" | "append" | "mask";
/** Value kind. `secret` is masked by default; `ref` points at an external vault. */
export type EnvKind = "string" | "path" | "secret" | "ref";
/** One stored entry. */
export interface EnvEntry {
    key: string;
    value: string;
    kind: EnvKind;
    strategy: Strategy;
    /** Higher wins inside one scope when duplicate keys exist after normalization. */
    priority: number;
    updatedAt: string;
    updatedBy?: string;
}
/** One scope node. */
export interface ScopeNode {
    id: ScopeId;
    kind: ScopeKind;
    label?: string;
    /** Parent scope id; omitted for roots. */
    parent?: ScopeId;
    readOnly?: boolean;
    /** Free-form origin, e.g. a project path. */
    origin?: string;
    /** Project directory globs, relative to {@link origin}. */
    globs?: string[];
    /**
     * Keys last written by the project marker. Marker changes remove only these
     * stale keys, leaving variables added manually in the project scope intact.
     */
    managed?: string[];
}
/** PATH bookkeeping for one scope: which segments this plugin owns. */
export interface PathLedger {
    /** runtimeId -> absolute segment. */
    managed: Record<string, string>;
    /** Stable order of managed ids. */
    order: string[];
}
/** A pending or applied change plan. */
export interface ChangePlan {
    id: string;
    scope: ScopeId;
    baseRevision: number;
    createdAt: string;
    expiresAt: string;
    ops: EnvOp[];
    diff: DiffItem[];
    actor: string;
    /**
     * PATH ledger to install together with the plan. Kept out of `EnvState`
     * until `apply` commits, so an abandoned plan never changes ownership.
     */
    ledger?: PathLedger;
}
/** One primitive operation inside a plan. */
export type EnvOp = {
    op: "set";
    entry: EnvEntry;
} | {
    op: "unset";
    /** Normalized key; without {@link exact} every case variant is removed. */
    key: string;
    /** Remove only this spelling, keeping other case variants (case-dup repair). */
    exact?: boolean;
};
/** One row of a diff. */
export interface DiffItem {
    key: string;
    action: "add" | "update" | "remove" | "unchanged";
    before?: string;
    after?: string;
    masked?: boolean;
    reason?: string;
}
/** A resolved value with provenance. */
export interface ResolvedValue {
    key: string;
    value: string;
    kind: EnvKind;
    secret: boolean;
    sources: ScopeId[];
}
/** One layer's contribution to a resolved key, for the override-chain view. */
export interface LayerValue {
    scope: ScopeId;
    present: boolean;
    kind?: EnvKind;
    masked: boolean;
    value?: string;
    strategy?: Strategy;
    priority?: number;
    updatedAt?: string;
    updatedBy?: string;
    state: "winner" | "shadowed" | "masked" | "composed" | "absent";
}
/** A resolved value with its full layer-by-layer provenance. */
export interface EntryDetail {
    /** Scope whose chain answered the query (after alias and session resolution). */
    scope: ScopeId;
    key: string;
    kind: EnvKind;
    value?: string;
    masked: boolean;
    sources: ScopeId[];
    layers: LayerValue[];
    /** The key is present but a higher layer used `mask` to hide every value. */
    hidden?: boolean;
    /** Scopes that contributed the mask tombstones. */
    maskedBy?: ScopeId[];
}
/** One stored snapshot of one scope. */
export interface Snapshot {
    ref: string;
    /** SHA-256 of the canonical snapshot payload; equal content shares one ref. */
    digest?: string;
    scope: ScopeId;
    revision: number;
    createdAt: string;
    /** Number of entries in the snapshot, even when the payload lives in a blob. */
    keyCount?: number;
    /** Entries are embedded only when the store has no blob backend. */
    entries?: Record<string, EnvEntry>;
    ledger?: PathLedger;
    /** Why the snapshot was captured; content-addressed refs keep the first reason. */
    reason?: "apply" | "rollback" | "external";
}
/** Archived journal records, kept after the live journal window fills. */
export interface JournalSegment {
    id: string;
    from: number;
    to: number;
    /** Number of records in the segment, even when the payload lives in a file. */
    count?: number;
    /** Relative blob name (`journal/<id>.ndjson`) once mirrored to disk. */
    file?: string;
    records?: JournalRecord[];
}
/** One audit journal record. */
export interface JournalRecord {
    seq: number;
    ts: string;
    /** Operation name: apply, rollback, import, fix, lock or unlock. */
    op: string;
    scope: ScopeId;
    before?: string;
    after?: string;
    actor: string;
    result: "ok" | "failed";
    warnings: string[];
    /** Keys touched by the operation. */
    keys?: string[];
    /** Masked diff rows captured at commit time. */
    diff?: DiffItem[];
}
/** Persisted state of the whole plugin. */
export interface EnvState {
    version: 1;
    scopes: Record<ScopeId, ScopeNode>;
    entries: Record<ScopeId, Record<string, EnvEntry>>;
    revisions: Record<ScopeId, number>;
    ledgers: Record<ScopeId, PathLedger>;
    snapshots: Record<string, Snapshot>;
    plans: Record<string, ChangePlan>;
    journal: JournalRecord[];
    /** Segments moved out of the live journal window, oldest first by seq. */
    journalSegments?: Record<string, JournalSegment>;
    seq: number;
    /** Last project activated from a `.dshenv.toml` marker. */
    activeProject?: ProjectActivation;
}
/** Options accepted by `set`. */
export interface SetOptions {
    strategy?: Strategy;
    kind?: EnvKind;
    priority?: number;
    actor?: string;
}
/** Diagnostic severity. */
export type Severity = "info" | "warning" | "error";
/** Canonical conflict codes shared by core diagnostics and PATH probes. */
export declare const DIAGNOSTIC_CODES: readonly ["C_shadow", "C_amb", "C_dup", "C_ver", "C_miss"];
/** One canonical diagnostic code. */
export type DiagnosticCode = (typeof DIAGNOSTIC_CODES)[number];
/** One diagnostic row. */
export interface Diagnostic {
    code: DiagnosticCode;
    severity: Severity;
    scope: ScopeId;
    key?: string;
    message: string;
    fix?: string;
    /** Original v0.4 code, kept for one release when callers still match old names. */
    legacyCode?: string;
}
/** Project metadata parsed from `.dshenv.toml`. */
export interface ProjectActivation {
    scope: ScopeId;
    file: string;
    cwd: string;
    activatedAt: string;
}
/**
 * Read-only view of what `activateProject` would change. Used by the panel to
 * show a diff before the user commits the marker's `[env]` entries.
 */
export interface ProjectActivationPreview {
    cwd: string;
    /** False when no marker was found from `cwd`. */
    found: boolean;
    file?: string;
    root?: string;
    name?: string;
    scope?: ScopeId;
    globs?: string[];
    env?: Record<string, string>;
    /** True when the project scope already exists in state. */
    bound: boolean;
    /** True when this scope is the current active project. */
    active: boolean;
    /** Set when the name is already bound to a different origin. */
    conflict?: string;
    /** Keys currently owned by the marker. */
    managed: string[];
    /** Keys the marker declares, with add/update relative to the project scope. */
    set: Array<{
        key: string;
        value: string;
        action: "add" | "update";
    }>;
    /** Managed keys the marker no longer declares; activating removes them. */
    unset: string[];
    /** Manually added project entries that activation leaves untouched. */
    manual: number;
}
/** View of one entry handed to tools. */
export interface EntryView {
    key: string;
    kind: EnvKind;
    masked: boolean;
    value?: string;
    strategy: Strategy;
    priority: number;
    updatedAt: string;
}
/** Result of applying a plan. */
export interface ApplyResult {
    scope: ScopeId;
    revision: number;
    applied: number;
    skipped: number;
    diff: DiffItem[];
    /** Pre-change snapshot, usable by callers for automatic compensation. */
    snapshotRef?: string;
}
