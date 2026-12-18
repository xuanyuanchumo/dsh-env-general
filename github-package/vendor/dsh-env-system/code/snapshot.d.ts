/**
 * R1: durable pre-write snapshots of operating-system environment scopes.
 *
 * The in-memory rollback path in `EnvSystemService.write` is enough while the
 * process stays alive. A crash between two registry keys or between two POSIX
 * profile rewrites leaves no record of what the scope looked like before. This
 * module writes one compact snapshot per write to
 * `<dataDir>/os-snapshots/<scope>-<revision>.json` before the provider runs:
 *
 * - **Bounded**: only the newest `keep` revisions per scope are retained.
 * - **Private**: the directory is created `0700`, files are created `0600` with
 *   exclusive create, and are never world-readable.
 * - **Non-secret**: variables whose names look like credentials are stored as
 *   `sha256:<hex>` digests, so equality can still be verified without writing
 *   the secret to disk.
 * - **Advisory**: a snapshot failure must never block a guarded write; the
 *   caller surfaces it as a warning instead.
 * @module dsh-env-system/snapshot
 */
/** Directory under the plugin data directory that holds OS snapshots. */
export declare const OS_SNAPSHOT_DIR = "os-snapshots";
/** Current snapshot record version. */
export declare const OS_SNAPSHOT_VERSION = 1;
/** Revisions kept per scope by default and the hard upper bound. */
export declare const DEFAULT_SNAPSHOT_KEEP = 5;
export declare const MAX_SNAPSHOT_KEEP = 50;
/** Scope names a snapshot can describe. */
export type OsSnapshotScope = "user" | "sys";
/** Keys touched by one write; values live only in `before`. */
export interface OsSnapshotChanges {
    set: readonly string[];
    unset: readonly string[];
}
/** One persisted pre-write snapshot. */
export interface OsSnapshotRecord {
    version: 1;
    scope: OsSnapshotScope;
    platform: NodeJS.Platform;
    revision: number;
    createdAt: string;
    pid: number;
    reason: string;
    /**
     * Values read before the write. Credential-like variables are replaced by
     * `sha256:<hex>` so the file never carries a plaintext secret.
     */
    before: Record<string, string>;
    /** Keys whose `before` value is a digest instead of the plaintext value. */
    redacted: string[];
    changes: OsSnapshotChanges;
}
/** Values-free metadata shown by the safety report. */
export interface OsSnapshotMeta {
    scope: OsSnapshotScope;
    revision: number;
    createdAt: string;
    reason: string;
    bytes: number;
    keys: number;
    redacted: number;
}
/** Input accepted by {@link writeOsSnapshot}. */
export interface OsSnapshotInput {
    scope: OsSnapshotScope;
    platform: NodeJS.Platform;
    before: Readonly<Record<string, string>>;
    changes: OsSnapshotChanges;
    reason?: string;
}
/** Options accepted by {@link writeOsSnapshot}. */
export interface OsSnapshotOptions {
    /** Revisions to keep per scope; clamped to 1..{@link MAX_SNAPSHOT_KEEP}. */
    keep?: number;
}
/** Directory that holds every scope's snapshots. */
export declare function snapshotDir(dataDir: string): string;
/** File name of one snapshot; padding keeps lexical and numeric order aligned. */
export declare function snapshotFileName(scope: OsSnapshotScope, revision: number): string;
/** Replace credential-like values with a stable digest. */
export declare function redactSnapshotBefore(before: Readonly<Record<string, string>>): {
    values: Record<string, string>;
    redacted: string[];
};
/** Parse and validate one snapshot payload; returns undefined when malformed. */
export declare function parseOsSnapshot(text: string): OsSnapshotRecord | undefined;
/**
 * Persist the pre-write values of one scope and prune older revisions.
 *
 * Exclusive create (`wx`) makes two concurrent writers pick different
 * revisions instead of silently overwriting each other; callers normally hold
 * the scope lock, so a retry loop is only a second line of defence.
 */
export declare function writeOsSnapshot(dataDir: string, input: OsSnapshotInput, options?: OsSnapshotOptions): Promise<OsSnapshotRecord>;
/** Delete all but the newest `keep` snapshots of one scope. */
export declare function pruneOsSnapshots(dataDir: string, scopeInput: OsSnapshotScope, keep?: number): Promise<number>;
/** Values-free summaries of retained snapshots, newest first. */
export declare function listOsSnapshots(dataDir: string, scope?: OsSnapshotScope): Promise<OsSnapshotMeta[]>;
/** Load one snapshot record; returns undefined when missing or malformed. */
export declare function readOsSnapshot(dataDir: string, scopeInput: OsSnapshotScope, revision: number): Promise<OsSnapshotRecord | undefined>;
/** Load the newest valid snapshot of one scope. */
export declare function readLatestOsSnapshot(dataDir: string, scope: OsSnapshotScope): Promise<OsSnapshotRecord | undefined>;
