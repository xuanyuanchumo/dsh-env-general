// R43: OS snapshot key lifecycle, file primitives and AES-256-GCM envelope codec.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, link, lstat, mkdir, open, readdir, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  CIPHER_ALGORITHM,
  IV_BYTES,
  KEY_BYTES,
  KEY_VERSION,
  MAX_SNAPSHOT_BYTES,
  MAX_SNAPSHOT_KEY_BYTES,
  OS_SNAPSHOT_VERSION,
  TAG_BYTES,
  envelopeAad,
  isEnvelope,
  isLegacyRecord,
  snapshotDir,
  snapshotKeyPath,
  type DecryptedPayload,
  type EnvelopeV2,
  type OsSnapshotRecord,
  type OsSnapshotScope,
} from "./snapshot-types.js";

function parseSnapshotKey(text: string): Buffer {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("snapshot key file is corrupt");
  }
  const body = parsed as { version?: unknown; key?: unknown } | null;
  if (!body || body.version !== KEY_VERSION || typeof body.key !== "string") {
    throw new Error("snapshot key file is corrupt");
  }
  const key = Buffer.from(body.key, "base64");
  if (key.length !== KEY_BYTES) throw new Error("snapshot key file is corrupt");
  return key;
}

export async function snapshotNames(dir: string): Promise<string[]> {
  try {
    const info = await lstat(dir);
    // Fail closed on a symlinked snapshot root: reads must never be redirected
    // outside the plugin data directory. A regular file at the snapshot path is
    // a real misconfiguration and keeps rejecting so callers can surface it.
    if (info.isSymbolicLink()) return [];
    if (!info.isDirectory()) throw new Error("snapshot directory is not a directory");
    return await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function readSnapshotFileText(dir: string, name: string): Promise<string | undefined> {
  try {
    const dirInfo = await lstat(dir);
    if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) return undefined;
    const path = join(dir, name);
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_SNAPSHOT_BYTES) {
      return undefined;
    }
    const flags =
      process.platform === "win32"
        ? constants.O_RDONLY
        : constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
    let handle;
    try {
      handle = await open(path, flags);
    } catch {
      return undefined;
    }
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_SNAPSHOT_BYTES) return undefined;
      const text = await handle.readFile("utf8");
      return Buffer.byteLength(text, "utf8") > MAX_SNAPSHOT_BYTES ? undefined : text;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

export async function hasEncryptedSnapshots(dir: string): Promise<boolean> {
  for (const name of await snapshotNames(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const text = await readSnapshotFileText(dir, name);
      if (text === undefined) continue;
      const parsed = JSON.parse(text) as { version?: unknown };
      if (parsed?.version === OS_SNAPSHOT_VERSION) return true;
    } catch {
      // A corrupt or partial file cannot be decrypted either way; ignore it.
    }
  }
  return false;
}

export async function snapshotDirInfo(dir: string) {
  try {
    const info = await lstat(dir);
    if (info.isSymbolicLink()) throw new Error("snapshot directory must not be a symlink");
    if (!info.isDirectory()) throw new Error("snapshot directory is not a directory");
    return info;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function ensureSnapshotDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await snapshotDirInfo(dir);
  if (info === undefined) throw new Error("snapshot directory is not a directory");
  // Tighten an existing permissive directory on POSIX, mirroring the key file
  // hardening in R14. Windows inherits ACLs from the private data directory.
  if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
    try {
      await chmod(dir, 0o700);
    } catch {
      // Best-effort tightening; the private data directory remains the boundary.
    }
  }
}

/**
 * Read the key file without following links and tighten POSIX permissions.
 *
 * A symlinked key is rejected instead of followed so a local attacker cannot
 * redirect key reads to another file; permissive modes are narrowed back to
 * `0600` on a best-effort basis. Missing keys return `undefined` so callers
 * can decide between creating one and failing closed.
 */
export async function readSnapshotKeyMaterial(dataDir: string): Promise<Buffer | undefined> {
  const path = snapshotKeyPath(dataDir);
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (info.isSymbolicLink()) throw new Error("snapshot key file must not be a symlink");
  if (!info.isFile()) throw new Error("snapshot key file is corrupt");
  if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
    try {
      await chmod(path, 0o600);
    } catch {
      // Best-effort tightening; the contents are still validated below.
    }
  }
  const flags =
    process.platform === "win32"
      ? constants.O_RDONLY
      : constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  let handle;
  try {
    handle = await open(path, flags);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") {
      throw new Error("snapshot key file must not be a symlink");
    }
    throw error;
  }
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size > MAX_SNAPSHOT_KEY_BYTES) {
      throw new Error("snapshot key file is corrupt");
    }
    return parseSnapshotKey(await handle.readFile("utf8"));
  } finally {
    await handle.close();
  }
}

/**
 * Load the per-directory snapshot key, creating it on first use.
 *
 * The key is created with exclusive create (`wx`, mode 0600) so concurrent
 * first writers do not overwrite each other. If a key is missing while
 * encrypted snapshots already exist, the function refuses to mint a new key:
 * silently generating one would make every existing encrypted snapshot
 * undecryptable.
 */
export async function loadOrCreateSnapshotKey(dataDir: string): Promise<Buffer> {
  const dir = snapshotDir(dataDir);
  await ensureSnapshotDir(dir);
  const existingKey = await readSnapshotKeyMaterial(dataDir);
  if (existingKey !== undefined) return existingKey;
  if (await hasEncryptedSnapshots(dir)) {
    throw new Error(
      "snapshot key is missing while encrypted snapshots exist; refusing to create a new key",
    );
  }
  const path = snapshotKeyPath(dataDir);
  const material = randomBytes(KEY_BYTES);
  const body = `${JSON.stringify({
    version: KEY_VERSION,
    key: material.toString("base64"),
    createdAt: new Date().toISOString(),
  })}\n`;
  try {
    const handle = await open(path, "wx", 0o600);
    try {
      await handle.writeFile(body, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    return material;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const raced = await readSnapshotKeyMaterial(dataDir);
    if (raced === undefined) throw new Error("snapshot key file is corrupt");
    return raced;
  }
}

export async function readSnapshotKeyIfPresent(dataDir: string): Promise<Buffer | undefined> {
  try {
    return await readSnapshotKeyMaterial(dataDir);
  } catch {
    return undefined;
  }
}

export function encryptPayload(
  meta: Omit<EnvelopeV2, "cipher">,
  payload: DecryptedPayload,
  key: Buffer,
): EnvelopeV2["cipher"] {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(CIPHER_ALGORITHM, key, iv);
  cipher.setAAD(envelopeAad(meta));
  const plain = Buffer.from(JSON.stringify(payload), "utf8");
  const data = Buffer.concat([cipher.update(plain), cipher.final()]);
  return {
    alg: CIPHER_ALGORITHM,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
}

export function decryptEnvelope(envelope: EnvelopeV2, key: Buffer): OsSnapshotRecord | undefined {
  try {
    const iv = Buffer.from(envelope.cipher.iv, "base64");
    const tag = Buffer.from(envelope.cipher.tag, "base64");
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) return undefined;
    const decipher = createDecipheriv(CIPHER_ALGORITHM, key, iv);
    decipher.setAAD(envelopeAad(envelope));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([
      decipher.update(Buffer.from(envelope.cipher.data, "base64")),
      decipher.final(),
    ]).toString("utf8");
    const payload = JSON.parse(plain) as { before?: unknown; changes?: unknown };
    if (!payload.before || typeof payload.before !== "object" || Array.isArray(payload.before)) {
      return undefined;
    }
    const before: Record<string, string> = {};
    for (const [key, value] of Object.entries(payload.before as Record<string, unknown>)) {
      if (typeof value !== "string") return undefined;
      before[key] = value;
    }
    const changes = payload.changes as { set?: unknown; unset?: unknown } | undefined;
    if (
      !changes ||
      !Array.isArray(changes.set) ||
      !Array.isArray(changes.unset) ||
      !changes.set.every((item) => typeof item === "string") ||
      !changes.unset.every((item) => typeof item === "string")
    ) {
      return undefined;
    }
    return {
      version: OS_SNAPSHOT_VERSION,
      scope: envelope.scope,
      platform: envelope.platform,
      revision: envelope.revision,
      createdAt: envelope.createdAt,
      pid: envelope.pid,
      reason: envelope.reason,
      before,
      redacted: [...envelope.redacted],
      changes: { set: [...changes.set], unset: [...changes.unset] },
    };
  } catch {
    return undefined;
  }
}

/**
 * Parse and validate one snapshot payload.
 *
 * Legacy v1 plaintext records parse without a key. Encrypted v2 records need
 * `key`; without it (or when authentication fails) the function returns
 * `undefined`, matching the malformed-input contract.
 */
export function parseOsSnapshot(text: string, key?: Buffer): OsSnapshotRecord | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (isLegacyRecord(parsed)) return parsed;
  if (!isEnvelope(parsed)) return undefined;
  if (key === undefined) return undefined;
  return decryptEnvelope(parsed, key);
}

export async function existingRevisions(dir: string, scope: OsSnapshotScope): Promise<number[]> {
  const prefix = `${scope}-`;
  const revisions: number[] = [];
  for (const name of await snapshotNames(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
    const revision = Number.parseInt(name.slice(prefix.length, -".json".length), 10);
    if (Number.isInteger(revision) && revision > 0) revisions.push(revision);
  }
  return revisions.sort((a, b) => b - a);
}

export async function writeExclusiveFile(file: string, body: string): Promise<void> {
  const handle = await open(file, "wx", 0o600);
  try {
    await handle.writeFile(body, "utf8");
    await handle.sync();
  } catch (error) {
    try {
      await handle.close();
    } catch {
      // The handle may already be closed by the failed write.
    }
    try {
      await unlink(file);
    } catch {
      // A partial file that cannot be removed is ignored by list/read.
    }
    throw error;
  }
  await handle.close();
}

/**
 * Write `body` to a private temp file, sync it, then publish it at `file`
 * without ever exposing a partially written target. Hard links give atomic
 * exclusive publish; filesystems without hard links fall back to `wx`.
 */
export async function writeTempAndPublish(
  dir: string,
  file: string,
  body: string,
): Promise<"ok" | "exists"> {
  const tmp = join(dir, `.${randomUUID().slice(0, 8)}.snapshot.tmp`);
  try {
    await writeExclusiveFile(tmp, body);
    try {
      await link(tmp, file);
      return "ok";
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") return "exists";
      if (
        code !== "EPERM" &&
        code !== "ENOSYS" &&
        code !== "ENOTSUP" &&
        code !== "EOPNOTSUPP" &&
        code !== "EXDEV" &&
        code !== "EACCES"
      ) {
        throw error;
      }
      try {
        await writeExclusiveFile(file, body);
        return "ok";
      } catch (fallbackError) {
        if ((fallbackError as NodeJS.ErrnoException).code === "EEXIST") return "exists";
        throw fallbackError;
      }
    }
  } finally {
    try {
      await unlink(tmp);
    } catch {
      // Best-effort cleanup of the publish temp file.
    }
  }
}

/**
 * Replace an existing snapshot atomically via a synced temp file and rename.
 *
 * Used only for in-place format migration of records already owned by this
 * module; new snapshots keep exclusive publish via {@link writeTempAndPublish}.
 */
export async function writeTempReplace(dir: string, file: string, body: string): Promise<void> {
  const tmp = join(dir, `.${randomUUID().slice(0, 8)}.snapshot.tmp`);
  try {
    await writeExclusiveFile(tmp, body);
    await rename(tmp, file);
  } finally {
    try {
      await unlink(tmp);
    } catch {
      // Best-effort cleanup when rename succeeded or failed before committing.
    }
  }
}
