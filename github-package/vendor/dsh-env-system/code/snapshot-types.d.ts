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
export declare const KEY_VERSION = 1;
export declare const KEY_BYTES = 32;
export declare const IV_BYTES = 12;
export declare const TAG_BYTES = 16;
export declare const CIPHER_ALGORITHM = "aes-256-gcm";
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
export interface EnvelopeV2 {
    version: typeof OS_SNAPSHOT_VERSION;
    scope: OsSnapshotScope;
    platform: NodeJS.Platform;
    revision: number;
    createdAt: string;
    pid: number;
    reason: string;
    redacted: string[];
    cipher: {
        alg: typeof CIPHER_ALGORITHM;
        iv: string;
        tag: string;
        data: string;
    };
}
export interface DecryptedPayload {
    before: Record<string, string>;
    changes: OsSnapshotChanges;
}
export declare function scopeOf(scope: string): OsSnapshotScope;
export declare function clampKeep(keep: number | undefined): number;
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
export declare function isLegacyRecord(value: unknown): value is OsSnapshotRecord;
export declare function isEnvelope(value: unknown): value is EnvelopeV2;
export declare function envelopeAad(meta: {
    version: number;
    scope: string;
    platform: string;
    revision: number;
    createdAt: string;
    pid: number;
    reason: string;
    redacted: readonly string[];
}): Buffer;
