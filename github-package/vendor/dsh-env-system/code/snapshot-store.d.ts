import { type OsRestorePlan, type OsSnapshotInput, type OsSnapshotMeta, type OsSnapshotOptions, type OsSnapshotRecord, type OsSnapshotScope } from "./snapshot-types.js";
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
