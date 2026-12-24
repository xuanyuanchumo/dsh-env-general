import { type DecryptedPayload, type EnvelopeV2, type OsSnapshotRecord, type OsSnapshotScope } from "./snapshot-types.js";
export declare function snapshotNames(dir: string): Promise<string[]>;
export declare function readSnapshotFileText(dir: string, name: string): Promise<string | undefined>;
export declare function hasEncryptedSnapshots(dir: string): Promise<boolean>;
export declare function snapshotDirInfo(dir: string): Promise<import("fs").Stats | undefined>;
export declare function ensureSnapshotDir(dir: string): Promise<void>;
/**
 * Read the key file without following links and tighten POSIX permissions.
 *
 * A symlinked key is rejected instead of followed so a local attacker cannot
 * redirect key reads to another file; permissive modes are narrowed back to
 * `0600` on a best-effort basis. Missing keys return `undefined` so callers
 * can decide between creating one and failing closed.
 */
export declare function readSnapshotKeyMaterial(dataDir: string): Promise<Buffer | undefined>;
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
export declare function readSnapshotKeyIfPresent(dataDir: string): Promise<Buffer | undefined>;
export declare function encryptPayload(meta: Omit<EnvelopeV2, "cipher">, payload: DecryptedPayload, key: Buffer): EnvelopeV2["cipher"];
export declare function decryptEnvelope(envelope: EnvelopeV2, key: Buffer): OsSnapshotRecord | undefined;
/**
 * Parse and validate one snapshot payload.
 *
 * Legacy v1 plaintext records parse without a key. Encrypted v2 records need
 * `key`; without it (or when authentication fails) the function returns
 * `undefined`, matching the malformed-input contract.
 */
export declare function parseOsSnapshot(text: string, key?: Buffer): OsSnapshotRecord | undefined;
export declare function existingRevisions(dir: string, scope: OsSnapshotScope): Promise<number[]>;
export declare function writeExclusiveFile(file: string, body: string): Promise<void>;
/**
 * Write `body` to a private temp file, sync it, then publish it at `file`
 * without ever exposing a partially written target. Hard links give atomic
 * exclusive publish; filesystems without hard links fall back to `wx`.
 */
export declare function writeTempAndPublish(dir: string, file: string, body: string): Promise<"ok" | "exists">;
/**
 * Replace an existing snapshot atomically via a synced temp file and rename.
 *
 * Used only for in-place format migration of records already owned by this
 * module; new snapshots keep exclusive publish via {@link writeTempAndPublish}.
 */
export declare function writeTempReplace(dir: string, file: string, body: string): Promise<void>;
