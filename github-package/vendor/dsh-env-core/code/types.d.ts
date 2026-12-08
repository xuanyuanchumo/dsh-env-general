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
}
/** One primitive operation inside a plan. */
export type EnvOp = {
    op: "set";
    entry: EnvEntry;
} | {
    op: "unset";
    key: string;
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
/** A stored snapshot of one scope. */
export interface Snapshot {
    ref: string;
    scope: ScopeId;
    revision: number;
    createdAt: string;
    entries: Record<string, EnvEntry>;
    ledger?: PathLedger;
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
/** A mirror entry for version sources. */
export interface Mirror {
    host: string;
    kind: "official" | "mirror" | "custom";
    url: string;
    weight: number;
    lastOkAt?: string;
    lastLatencyMs?: number;
    failures: number;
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
    seq: number;
    mirrors: Record<string, Mirror>;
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
/** One diagnostic row. */
export interface Diagnostic {
    code: string;
    severity: Severity;
    scope: ScopeId;
    key?: string;
    message: string;
    fix?: string;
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
}
