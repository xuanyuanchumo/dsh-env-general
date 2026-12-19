/**
 * R1/R8: durable pre-write snapshots of operating-system environment scopes.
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
 * - **Encrypted at rest (v2)**: values and change lists are sealed with
 *   AES-256-GCM using a per-data-directory key stored `0600` next to the
 *   snapshots. Encryption/authentication binds the public metadata (scope,
 *   revision, timestamp…) as AAD, so swapping files or editing metadata fails
 *   authentication. Legacy v1 plaintext records stay readable.
 * - **Atomic publish**: the ciphertext is written to a private temp file and
 *   linked into place with exclusive semantics, so readers never observe a
 *   half-written snapshot; filesystems without hard links fall back to `wx`.
 * - **Non-secret**: variables whose names look like credentials are stored as
 *   `sha256:<hex>` digests before encryption, so equality can still be verified
 *   without persisting the secret to disk.
 * - **Advisory**: a snapshot failure must never block a guarded write; the
 *   caller surfaces it as a warning instead.
 * @module dsh-env-system/snapshot
 */
/** Directory under the plugin data directory that holds OS snapshots. */
export declare const OS_SNAPSHOT_DIR = "os-snapshots";
/** Per-data-directory encryption key file (mode 0600, inside the snapshot dir). */
export declare const OS_SNAPSHOT_KEY_FILE = "snapshot.key";
/** Current snapshot record version (AES-256-GCM encrypted envelope). */
export declare const OS_SNAPSHOT_VERSION = 2;
/** Legacy plaintext snapshot version, still readable for upgrades. */
export declare const LEGACY_OS_SNAPSHOT_VERSION = 1;
/** Revisions kept per scope by default and the hard upper bound. */
export declare const DEFAULT_SNAPSHOT_KEEP = 5;
export declare const MAX_SNAPSHOT_KEEP = 50;
/** Upper bound for one snapshot record read from disk (4 MiB). */
export declare const MAX_SNAPSHOT_BYTES: number;
/** Upper bound for the tiny JSON key file. */
export declare const MAX_SNAPSHOT_KEY_BYTES = 4096;
/** Scope names a snapshot can describe. */
export type OsSnapshotScope = "user" | "sys";
/** Keys touched by one write; values live only in `before`. */
export interface OsSnapshotChanges {
    set: readonly string[];
    unset: readonly string[];
}
/** One persisted pre-write snapshot, decrypted in memory. */
export interface OsSnapshotRecord {
    version: typeof LEGACY_OS_SNAPSHOT_VERSION | typeof OS_SNAPSHOT_VERSION;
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
/** Changes needed to bring the current scope back to one snapshot. */
export interface OsRestorePlan {
    set: Record<string, string>;
    unset: string[];
    /** Credential-like keys whose values were redacted and cannot be restored. */
    skippedRedacted: string[];
    warnings: string[];
}
/** Directory that holds every scope's snapshots. */
export declare function snapshotDir(dataDir: string): string;
/** Path of the per-data-directory snapshot encryption key. */
export declare function snapshotKeyPath(dataDir: string): string;
/** File name of one snapshot; padding keeps lexical and numeric order aligned. */
export declare function snapshotFileName(scope: OsSnapshotScope, revision: number): string;
/** Replace credential-like values with a stable digest. */
export declare function redactSnapshotBefore(before: Readonly<Record<string, string>>): {
    values: Record<string, string>;
    redacted: string[];
};
/**
 * Load the per-directory snapshot key, creating it on first use.
 *
 * The key is created with exclusive create (`wx`, mode 0600) so concurrent
 * first writers do not overwrite each other. If a key is missing while
 * encrypted snapshots already exist, the function refuses to mint a new key:
 * silently generating one would make every existing encrypted snapshot
 * undecryptable.
 */
export declare function loadOrCreateSnapshotKey(dataDir: string): Promise<Buffer>;
/**
 * Parse and validate one snapshot payload.
 *
 * Legacy v1 plaintext records parse without a key. Encrypted v2 records need
 * `key`; without it (or when authentication fails) the function returns
 * `undefined`, matching the malformed-input contract.
 */
export declare function parseOsSnapshot(text: string, key?: Buffer): OsSnapshotRecord | undefined;
/**
 * Upgrade legacy plaintext (v1) snapshots of one scope to encrypted v2.
 *
 * Migration runs lazily before the next write of the same scope. Each record
 * is re-encrypted with the data-directory key and replaced atomically; a file
 * that cannot be replaced is left readable in legacy form rather than lost.
 * Returns the number of snapshots successfully migrated.
 */
export declare function migrateLegacySnapshots(dataDir: string, scopeInput: OsSnapshotScope, existingKey?: Buffer): Promise<number>;
/**
 * Persist the pre-write values of one scope and prune older revisions.
 *
 * Legacy plaintext snapshots of the same scope are migrated to encrypted v2
 * before the new revision is allocated. The ciphertext is published
 * atomically; revision allocation retries on `EEXIST` so callers never
 * overwrite an existing snapshot even if they race outside the scope lock.
 */
export declare function writeOsSnapshot(dataDir: string, input: OsSnapshotInput, options?: OsSnapshotOptions): Promise<OsSnapshotRecord>;
/** Delete all but the newest `keep` snapshots of one scope. */
export declare function pruneOsSnapshots(dataDir: string, scopeInput: OsSnapshotScope, keep?: number): Promise<number>;
/**
 * Values-free summaries of retained snapshots, newest first.
 *
 * Encrypted snapshots are authenticated before being listed; a tampered,
 * truncated, or undecryptable entry is skipped so the report never advertises
 * a restore point that cannot be used.
 */
export declare function listOsSnapshots(dataDir: string, scope?: OsSnapshotScope): Promise<OsSnapshotMeta[]>;
/** Load one snapshot record; returns undefined when missing, malformed or unreadable. */
export declare function readOsSnapshot(dataDir: string, scopeInput: OsSnapshotScope, revision: number): Promise<OsSnapshotRecord | undefined>;
/** Load the newest valid snapshot of one scope. */
export declare function readLatestOsSnapshot(dataDir: string, scope: OsSnapshotScope): Promise<OsSnapshotRecord | undefined>;
/**
 * Compute the guarded write that restores one snapshot over `current`.
 *
 * Redacted credentials are never restored (their digest is not the secret);
 * protected variables that drifted since the snapshot are skipped instead of
 * failing the whole restore; PATH is never removed even when the snapshot
 * predates it. The caller still runs the normal write guard on the result.
 */
export declare function planOsRestore(record: OsSnapshotRecord, current: Readonly<Record<string, string>>, platform: NodeJS.Platform): OsRestorePlan;
