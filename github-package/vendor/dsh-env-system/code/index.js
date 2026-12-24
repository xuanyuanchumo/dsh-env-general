import { EnvError, ErrorCode, configureSettings, isPathKey, joinPath, keyId, liveConfig, normalizeSegment, splitPath, updateOwnVolatileSettings } from "dsh-env-core";
import Schema from "@deepseek-ai/schemastery";
import { access, chmod, link, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, posix, resolve, win32 } from "node:path";
import { homedir } from "node:os";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { Service } from "@deepseek-ai/cordis";
import { execFile } from "node:child_process";
import { TextDecoder, promisify } from "node:util";
// \0rolldown/runtime.js
var __defProp = Object.defineProperty;
var __exportAll = (all, flags) => {
	let target = Object.setPrototypeOf({}, null);
	for (var name in all) __defProp(target, name, {
		get: all[name],
		enumerable: true
	});
	if (!(flags & 1)) __defProp(target, Symbol.toStringTag, { value: "Module" });
	return flags & 2 ? target : Object.preventExtensions(target);
};
// src/sanitize.ts
/** Environment variables removed before spawning child processes. */
const SECRET_NAME = /(key|secret|token|password|credential)/i;
/** Names kept even when they match the secret pattern. */
const ALLOW = /* @__PURE__ */ new Set(["KEYBOARD", "KEY_REPEAT_DELAY"]);
/** Remove credentials from a child-process environment. */
function sanitizeEnv(env = process.env) {
	const out = {};
	for (const [key, value] of Object.entries(env)) {
		if (value === void 0) continue;
		if (SECRET_NAME.test(key) && !ALLOW.has(key)) continue;
		out[key] = value;
	}
	return out;
}
/** True when a variable name looks like a credential. */
function isSecretName(key) {
	return SECRET_NAME.test(key) && !ALLOW.has(key);
}
// src/snapshot-types.ts
/** Directory under the plugin data directory that holds OS snapshots. */
const OS_SNAPSHOT_DIR = "os-snapshots";
/** Per-data-directory encryption key file (mode 0600, inside the snapshot dir). */
const OS_SNAPSHOT_KEY_FILE = "snapshot.key";
/** Current snapshot record version (AES-256-GCM encrypted envelope). */
const OS_SNAPSHOT_VERSION = 2;
/** Legacy plaintext snapshot version, still readable for upgrades. */
const LEGACY_OS_SNAPSHOT_VERSION = 1;
/** Revisions kept per scope by default and the hard upper bound. */
const DEFAULT_SNAPSHOT_KEEP = 5;
const MAX_SNAPSHOT_KEEP = 50;
/** Upper bound for one snapshot record read from disk (4 MiB). */
const MAX_SNAPSHOT_BYTES = 4194304;
/** Upper bound for the tiny JSON key file. */
const MAX_SNAPSHOT_KEY_BYTES = 4096;
const CIPHER_ALGORITHM = "aes-256-gcm";
function scopeOf(scope) {
	if (scope === "user" || scope === "sys") return scope;
	throw new Error(`unsupported snapshot scope: ${String(scope)}`);
}
function clampKeep(keep) {
	if (keep === void 0 || !Number.isFinite(keep)) return 5;
	return Math.min(50, Math.max(1, Math.trunc(keep)));
}
/** Directory that holds every scope's snapshots. */
function snapshotDir(dataDir) {
	return join(resolve(dataDir), OS_SNAPSHOT_DIR);
}
/** Path of the per-data-directory snapshot encryption key. */
function snapshotKeyPath(dataDir) {
	return join(snapshotDir(dataDir), OS_SNAPSHOT_KEY_FILE);
}
/** File name of one snapshot; padding keeps lexical and numeric order aligned. */
function snapshotFileName(scope, revision) {
	return `${scope}-${String(revision).padStart(6, "0")}.json`;
}
function digest(value) {
	return `sha256:${createHash("sha256").update(value, "utf8").digest("hex")}`;
}
/** Replace credential-like values with a stable digest. */
function redactSnapshotBefore(before) {
	const values = {};
	const redacted = [];
	for (const key of Object.keys(before).sort()) {
		const value = before[key];
		if (isSecretName(key)) {
			values[key] = digest(value);
			redacted.push(key);
		} else values[key] = value;
	}
	return {
		values,
		redacted
	};
}
function isValidMeta(record) {
	return (record.scope === "user" || record.scope === "sys") && typeof record.revision === "number" && Number.isInteger(record.revision) && record.revision > 0 && typeof record.createdAt === "string" && typeof record.pid === "number" && typeof record.reason === "string" && Array.isArray(record.redacted) && record.redacted.every((item) => typeof item === "string");
}
function isLegacyRecord(value) {
	if (!value || typeof value !== "object") return false;
	const record = value;
	if (record.version !== 1) return false;
	if (!isValidMeta(record)) return false;
	if (!record.before || typeof record.before !== "object" || Array.isArray(record.before)) return false;
	const before = record.before;
	if (!Object.values(before).every((item) => typeof item === "string")) return false;
	const changes = record.changes;
	return !!changes && Array.isArray(changes.set) && Array.isArray(changes.unset) && changes.set.every((item) => typeof item === "string") && changes.unset.every((item) => typeof item === "string");
}
function isEnvelope(value) {
	if (!value || typeof value !== "object") return false;
	const envelope = value;
	if (envelope.version !== 2) return false;
	if (!isValidMeta(envelope)) return false;
	const cipher = envelope.cipher;
	return !!cipher && cipher.alg === "aes-256-gcm" && typeof cipher.iv === "string" && typeof cipher.tag === "string" && typeof cipher.data === "string";
}
function envelopeAad(meta) {
	return Buffer.from(JSON.stringify([
		meta.version,
		meta.scope,
		meta.platform,
		meta.revision,
		meta.createdAt,
		meta.pid,
		meta.reason,
		meta.redacted
	]), "utf8");
}
// src/snapshot-codec.ts
function parseSnapshotKey(text) {
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new Error("snapshot key file is corrupt");
	}
	const body = parsed;
	if (!body || body.version !== 1 || typeof body.key !== "string") throw new Error("snapshot key file is corrupt");
	const key = Buffer.from(body.key, "base64");
	if (key.length !== 32) throw new Error("snapshot key file is corrupt");
	return key;
}
async function snapshotNames(dir) {
	try {
		const info = await lstat(dir);
		if (info.isSymbolicLink()) return [];
		if (!info.isDirectory()) throw new Error("snapshot directory is not a directory");
		return await readdir(dir);
	} catch (error) {
		if (error.code === "ENOENT") return [];
		throw error;
	}
}
async function readSnapshotFileText(dir, name) {
	try {
		const dirInfo = await lstat(dir);
		if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) return void 0;
		const path = join(dir, name);
		const info = await lstat(path);
		if (info.isSymbolicLink() || !info.isFile() || info.size > 4194304) return;
		const flags = process.platform === "win32" ? constants.O_RDONLY : constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
		let handle;
		try {
			handle = await open(path, flags);
		} catch {
			return;
		}
		try {
			const stat = await handle.stat();
			if (!stat.isFile() || stat.size > 4194304) return void 0;
			const text = await handle.readFile("utf8");
			return Buffer.byteLength(text, "utf8") > 4194304 ? void 0 : text;
		} finally {
			await handle.close();
		}
	} catch {
		return;
	}
}
async function hasEncryptedSnapshots(dir) {
	for (const name of await snapshotNames(dir)) {
		if (!name.endsWith(".json")) continue;
		try {
			const text = await readSnapshotFileText(dir, name);
			if (text === void 0) continue;
			if (JSON.parse(text)?.version === 2) return true;
		} catch {}
	}
	return false;
}
async function snapshotDirInfo(dir) {
	try {
		const info = await lstat(dir);
		if (info.isSymbolicLink()) throw new Error("snapshot directory must not be a symlink");
		if (!info.isDirectory()) throw new Error("snapshot directory is not a directory");
		return info;
	} catch (error) {
		if (error.code === "ENOENT") return void 0;
		throw error;
	}
}
async function ensureSnapshotDir(dir) {
	await mkdir(dir, {
		recursive: true,
		mode: 448
	});
	const info = await snapshotDirInfo(dir);
	if (info === void 0) throw new Error("snapshot directory is not a directory");
	if (process.platform !== "win32" && (info.mode & 63) !== 0) try {
		await chmod(dir, 448);
	} catch {}
}
/**
* Read the key file without following links and tighten POSIX permissions.
*
* A symlinked key is rejected instead of followed so a local attacker cannot
* redirect key reads to another file; permissive modes are narrowed back to
* `0600` on a best-effort basis. Missing keys return `undefined` so callers
* can decide between creating one and failing closed.
*/
async function readSnapshotKeyMaterial(dataDir) {
	const path = snapshotKeyPath(dataDir);
	let info;
	try {
		info = await lstat(path);
	} catch (error) {
		if (error.code === "ENOENT") return void 0;
		throw error;
	}
	if (info.isSymbolicLink()) throw new Error("snapshot key file must not be a symlink");
	if (!info.isFile()) throw new Error("snapshot key file is corrupt");
	if (process.platform !== "win32" && (info.mode & 63) !== 0) try {
		await chmod(path, 384);
	} catch {}
	const flags = process.platform === "win32" ? constants.O_RDONLY : constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
	let handle;
	try {
		handle = await open(path, flags);
	} catch (error) {
		if (error.code === "ELOOP") throw new Error("snapshot key file must not be a symlink");
		throw error;
	}
	try {
		const opened = await handle.stat();
		if (!opened.isFile() || opened.size > 4096) throw new Error("snapshot key file is corrupt");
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
async function loadOrCreateSnapshotKey(dataDir) {
	const dir = snapshotDir(dataDir);
	await ensureSnapshotDir(dir);
	const existingKey = await readSnapshotKeyMaterial(dataDir);
	if (existingKey !== void 0) return existingKey;
	if (await hasEncryptedSnapshots(dir)) throw new Error("snapshot key is missing while encrypted snapshots exist; refusing to create a new key");
	const path = snapshotKeyPath(dataDir);
	const material = randomBytes(32);
	const body = `${JSON.stringify({
		version: 1,
		key: material.toString("base64"),
		createdAt: (/* @__PURE__ */ new Date()).toISOString()
	})}\n`;
	try {
		const handle = await open(path, "wx", 384);
		try {
			await handle.writeFile(body, "utf8");
			await handle.sync();
		} finally {
			await handle.close();
		}
		return material;
	} catch (error) {
		if (error.code !== "EEXIST") throw error;
		const raced = await readSnapshotKeyMaterial(dataDir);
		if (raced === void 0) throw new Error("snapshot key file is corrupt");
		return raced;
	}
}
async function readSnapshotKeyIfPresent(dataDir) {
	try {
		return await readSnapshotKeyMaterial(dataDir);
	} catch {
		return;
	}
}
function encryptPayload(meta, payload, key) {
	const iv = randomBytes(12);
	const cipher = createCipheriv(CIPHER_ALGORITHM, key, iv);
	cipher.setAAD(envelopeAad(meta));
	const plain = Buffer.from(JSON.stringify(payload), "utf8");
	const data = Buffer.concat([cipher.update(plain), cipher.final()]);
	return {
		alg: CIPHER_ALGORITHM,
		iv: iv.toString("base64"),
		tag: cipher.getAuthTag().toString("base64"),
		data: data.toString("base64")
	};
}
function decryptEnvelope(envelope, key) {
	try {
		const iv = Buffer.from(envelope.cipher.iv, "base64");
		const tag = Buffer.from(envelope.cipher.tag, "base64");
		if (iv.length !== 12 || tag.length !== 16) return void 0;
		const decipher = createDecipheriv(CIPHER_ALGORITHM, key, iv);
		decipher.setAAD(envelopeAad(envelope));
		decipher.setAuthTag(tag);
		const plain = Buffer.concat([decipher.update(Buffer.from(envelope.cipher.data, "base64")), decipher.final()]).toString("utf8");
		const payload = JSON.parse(plain);
		if (!payload.before || typeof payload.before !== "object" || Array.isArray(payload.before)) return;
		const before = {};
		for (const [key, value] of Object.entries(payload.before)) {
			if (typeof value !== "string") return void 0;
			before[key] = value;
		}
		const changes = payload.changes;
		if (!changes || !Array.isArray(changes.set) || !Array.isArray(changes.unset) || !changes.set.every((item) => typeof item === "string") || !changes.unset.every((item) => typeof item === "string")) return;
		return {
			version: 2,
			scope: envelope.scope,
			platform: envelope.platform,
			revision: envelope.revision,
			createdAt: envelope.createdAt,
			pid: envelope.pid,
			reason: envelope.reason,
			before,
			redacted: [...envelope.redacted],
			changes: {
				set: [...changes.set],
				unset: [...changes.unset]
			}
		};
	} catch {
		return;
	}
}
/**
* Parse and validate one snapshot payload.
*
* Legacy v1 plaintext records parse without a key. Encrypted v2 records need
* `key`; without it (or when authentication fails) the function returns
* `undefined`, matching the malformed-input contract.
*/
function parseOsSnapshot(text, key) {
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch {
		return;
	}
	if (isLegacyRecord(parsed)) return parsed;
	if (!isEnvelope(parsed)) return void 0;
	if (key === void 0) return void 0;
	return decryptEnvelope(parsed, key);
}
async function existingRevisions(dir, scope) {
	const prefix = `${scope}-`;
	const revisions = [];
	for (const name of await snapshotNames(dir)) {
		if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
		const revision = Number.parseInt(name.slice(prefix.length, -5), 10);
		if (Number.isInteger(revision) && revision > 0) revisions.push(revision);
	}
	return revisions.sort((a, b) => b - a);
}
async function writeExclusiveFile(file, body) {
	const handle = await open(file, "wx", 384);
	try {
		await handle.writeFile(body, "utf8");
		await handle.sync();
	} catch (error) {
		try {
			await handle.close();
		} catch {}
		try {
			await unlink(file);
		} catch {}
		throw error;
	}
	await handle.close();
}
/**
* Write `body` to a private temp file, sync it, then publish it at `file`
* without ever exposing a partially written target. Hard links give atomic
* exclusive publish; filesystems without hard links fall back to `wx`.
*/
async function writeTempAndPublish(dir, file, body) {
	const tmp = join(dir, `.${randomUUID().slice(0, 8)}.snapshot.tmp`);
	try {
		await writeExclusiveFile(tmp, body);
		try {
			await link(tmp, file);
			return "ok";
		} catch (error) {
			const code = error.code;
			if (code === "EEXIST") return "exists";
			if (code !== "EPERM" && code !== "ENOSYS" && code !== "ENOTSUP" && code !== "EOPNOTSUPP" && code !== "EXDEV" && code !== "EACCES") throw error;
			try {
				await writeExclusiveFile(file, body);
				return "ok";
			} catch (fallbackError) {
				if (fallbackError.code === "EEXIST") return "exists";
				throw fallbackError;
			}
		}
	} finally {
		try {
			await unlink(tmp);
		} catch {}
	}
}
/**
* Replace an existing snapshot atomically via a synced temp file and rename.
*
* Used only for in-place format migration of records already owned by this
* module; new snapshots keep exclusive publish via {@link writeTempAndPublish}.
*/
async function writeTempReplace(dir, file, body) {
	const tmp = join(dir, `.${randomUUID().slice(0, 8)}.snapshot.tmp`);
	try {
		await writeExclusiveFile(tmp, body);
		await rename(tmp, file);
	} finally {
		try {
			await unlink(tmp);
		} catch {}
	}
}
// src/safety-base.ts
/** Windows keys that may legitimately store a REG_EXPAND_SZ reference. */
const WINDOWS_EXPANDABLE_KEYS = ["PATH", "PSModulePath"];
/** True when a Windows variable is allowed to expand `%NAME%` references. */
function isExpandableWindowsKey(key) {
	const upper = key.toUpperCase();
	return WINDOWS_EXPANDABLE_KEYS.some((name) => name.toUpperCase() === upper);
}
/** Largest single environment value the Windows environment block accepts. */
const MAX_OS_VALUE_BYTES = 32767;
/** PATH shares the environment-block limit; the warning line protects legacy tools. */
const MAX_PATH_BYTES = 32767;
/** Legacy tooling truncates PATH near 8 KiB; crossing it is worth a warning. */
const WARN_PATH_BYTES = 8191;
/** Default limits shared by the guard and the report. */
const DEFAULT_SAFETY_LIMITS = {
	maxValueBytes: MAX_OS_VALUE_BYTES,
	maxPathBytes: MAX_PATH_BYTES,
	warnPathBytes: WARN_PATH_BYTES
};
/** Variable names this plugin must never modify or remove. */
const WINDOWS_PROTECTED = [
	"SystemRoot",
	"windir",
	"SystemDrive",
	"ComSpec",
	"PATHEXT",
	"OS",
	"NUMBER_OF_PROCESSORS",
	"PROCESSOR_ARCHITECTURE",
	"ProgramFiles",
	"ProgramFiles(x86)",
	"ProgramData",
	"ALLUSERSPROFILE"
];
const POSIX_PROTECTED = [
	"HOME",
	"USER",
	"LOGNAME",
	"SHELL",
	"PWD",
	"OLDPWD"
];
/** Directory segments that must survive any PATH rewrite when already present. */
const WINDOWS_CRITICAL_SEGMENTS = [
	"%SystemRoot%",
	"%SystemRoot%\\system32",
	"%SystemRoot%\\System32\\Wbem",
	"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0",
	"C:\\Windows\\System32",
	"C:\\Windows"
];
const POSIX_CRITICAL_SEGMENTS$1 = [
	"/usr/bin",
	"/bin",
	"/usr/sbin",
	"/sbin",
	"/usr/local/bin"
];
/** Directories that accept files from other users; putting them on PATH is risky. */
const STAGING_SEGMENTS = [
	"%TEMP%",
	"%TMP%",
	"C:\\Windows\\Temp",
	"C:\\Temp",
	"/tmp",
	"/var/tmp",
	"/dev/shm"
];
const WINDOWS = "win32";
function windowsOf(platform) {
	return platform === WINDOWS;
}
/** Keys protected on this platform, in declaration order. */
function protectedKeys(platform) {
	return windowsOf(platform) ? WINDOWS_PROTECTED : POSIX_PROTECTED;
}
/** True when this plugin refuses to change `key`. */
function isProtectedKey(platform, key) {
	const id = keyId(key, windowsOf(platform));
	return protectedKeys(platform).some((name) => keyId(name, windowsOf(platform)) === id);
}
/** Portable name pattern accepted by the environment model. */
const SAFE_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
function assertSafeKey(key) {
	if (!SAFE_KEY.test(key)) throw new EnvError(ErrorCode.valueInvalid, `refusing to write ${JSON.stringify(key)}: names must match [A-Za-z_][A-Za-z0-9_]*`, { details: {
		key,
		reason: "invalid-name"
	} });
}
function hasControlChars(value) {
	for (const char of value) {
		const code = char.codePointAt(0);
		if (code < 32 || code === 127) return true;
	}
	return false;
}
/** Byte length in the encoding the OS stores. */
function byteLength(value) {
	return Buffer.byteLength(value, "utf8");
}
/** One write request; structurally identical to the system service contract. */
function lookup(values, key, windows) {
	if (key in values) return values[key];
	if (!windows) return void 0;
	const id = keyId(key, true);
	const found = Object.keys(values).find((name) => keyId(name, true) === id);
	return found === void 0 ? void 0 : values[found];
}
// src/safety-guard.ts
/**
* Validate one OS write against the safety policy.
*
* Returns human-readable warnings for conditions that should be surfaced but
* must not block a legitimate write. Throws `E_UNSAFE_WRITE` for conditions
* that can break the machine or inject code.
*/
function guardSystemWrite(platform, changes, before = {}, options = {}) {
	const limits = options.limits ?? DEFAULT_SAFETY_LIMITS;
	const protect = options.protectCriticalKeys !== false;
	const windows = windowsOf(platform);
	const warnings = [];
	const setIds = /* @__PURE__ */ new Map();
	for (const key of Object.keys(changes.set)) {
		const id = keyId(key, windows);
		const previous = setIds.get(id);
		if (previous !== void 0) throw new EnvError(ErrorCode.unsafeWrite, `refusing to write duplicate key ${previous} and ${key} in the same write`, { details: {
			reason: "duplicate-key",
			keys: [previous, key]
		} });
		setIds.set(id, key);
	}
	const unsetIds = /* @__PURE__ */ new Map();
	for (const key of changes.unset) {
		const id = keyId(key, windows);
		const previous = unsetIds.get(id);
		if (previous !== void 0) throw new EnvError(ErrorCode.unsafeWrite, `refusing to unset duplicate key ${previous} and ${key} in the same write`, { details: {
			reason: "duplicate-key",
			keys: [previous, key]
		} });
		const setKey = setIds.get(id);
		if (setKey !== void 0) throw new EnvError(ErrorCode.unsafeWrite, `refusing to set and unset ${setKey} in the same write`, { details: {
			reason: "conflicting-key",
			key: setKey
		} });
		unsetIds.set(id, key);
	}
	for (const key of Object.keys(changes.set)) {
		assertSafeKey(key);
		const value = changes.set[key];
		if (hasControlChars(value)) throw new EnvError(ErrorCode.valueInvalid, `refusing to write ${key}: OS values must be single-line`, { details: {
			key,
			reason: "control-character"
		} });
		const size = byteLength(value);
		if (!isPathKey(key, windows) && size > limits.maxValueBytes) throw new EnvError(ErrorCode.valueInvalid, `refusing to write ${key}: ${size} bytes exceeds ${limits.maxValueBytes}`, { details: {
			key,
			reason: "too-long",
			bytes: size
		} });
		if (protect && isProtectedKey(platform, key)) {
			if (lookup(before, key, windows) !== value) throw new EnvError(ErrorCode.unsafeWrite, `refusing to change protected variable ${key}`, { details: {
				key,
				reason: "protected-key"
			} });
		}
		if (windows && !isPathKey(key, windows) && !isExpandableWindowsKey(key) && /%[^%]+%/.test(value)) warnings.push(`${key} contains %...% text but is stored as a literal REG_SZ value; it will not expand`);
	}
	for (const key of changes.unset) {
		assertSafeKey(key);
		if (isPathKey(key, windows)) throw new EnvError(ErrorCode.unsafeWrite, "refusing to remove PATH; write an explicit value instead", { details: {
			key,
			reason: "path-removal"
		} });
		if (protect && isProtectedKey(platform, key)) throw new EnvError(ErrorCode.unsafeWrite, `refusing to remove protected variable ${key}`, { details: {
			key,
			reason: "protected-key"
		} });
	}
	const pathKey = Object.keys(changes.set).find((key) => isPathKey(key, windows));
	if (pathKey !== void 0) warnings.push(...guardPathTransition(platform, before, changes.set[pathKey], limits, { allowPathShrink: options.allowPathShrink === true || changes.allowPathShrink === true }));
	return warnings;
}
function findPathValue(values, windows) {
	const key = Object.keys(values).find((name) => isPathKey(name, windows));
	return key === void 0 ? void 0 : values[key];
}
function segmentSet(value, windows) {
	return new Set(splitPath(value, windows).map((segment) => normalizeSegment(segment, windows)));
}
function duplicateCount(value, windows) {
	const seen = /* @__PURE__ */ new Set();
	let duplicates = 0;
	for (const segment of splitPath(value, windows)) {
		const id = normalizeSegment(segment, windows);
		if (seen.has(id)) duplicates += 1;
		else seen.add(id);
	}
	return duplicates;
}
function emptySegmentCount(value, windows) {
	const separator = windows ? ";" : ":";
	const parts = value.split(separator);
	if (parts.length <= 1) return 0;
	return parts.filter((part) => part.trim().length === 0).length;
}
/** True when a new Windows segment is an absolute drive or UNC path. */
function isAbsoluteWindows(segment) {
	if (/^[A-Za-z]:[\\/]/.test(segment)) return true;
	if (/^%[^%]+%(?:[\\/]|$)/.test(segment)) return true;
	return /^\\\\[^\\]+\\[^\\]+/.test(segment);
}
/** POSIX segment is absolute, or starts with a home/managed expansion. */
function isAbsolutePosix(segment) {
	if (segment.startsWith("/")) return true;
	return /^\$(?:\{HOME\}|HOME|DSH_[A-Z0-9_]+)[/\\]/.test(segment);
}
/** Remove one matching pair of surrounding quotes from a PATH segment. */
function stripQuotes(segment) {
	return segment.length > 1 && (segment.startsWith("\"") && segment.endsWith("\"") || segment.startsWith("'") && segment.endsWith("'")) ? segment.slice(1, -1) : segment;
}
function guardPathTransition(platform, before, nextValue, limits, options = {}) {
	const windows = windowsOf(platform);
	const warnings = [];
	if (nextValue.trim().length === 0) throw new EnvError(ErrorCode.unsafeWrite, "refusing to write an empty PATH", { details: { reason: "path-empty" } });
	const size = byteLength(nextValue);
	if (size > limits.maxPathBytes) throw new EnvError(ErrorCode.unsafeWrite, `refusing to write PATH: ${size} bytes exceeds ${limits.maxPathBytes}`, { details: {
		reason: "path-too-long",
		bytes: size
	} });
	if (size > limits.warnPathBytes) warnings.push(`PATH is ${size} bytes; tools that truncate near 8 KiB may lose entries`);
	const beforeValue = findPathValue(before, windows) ?? "";
	const beforeList = splitPath(beforeValue, windows);
	const beforeSegments = segmentSet(beforeValue, windows);
	const nextSegments = splitPath(nextValue, windows);
	if (nextSegments.length === 0) throw new EnvError(ErrorCode.unsafeWrite, "refusing to write a PATH without segments", { details: { reason: "path-empty" } });
	const added = nextSegments.filter((segment) => !beforeSegments.has(normalizeSegment(segment, windows)));
	for (const segment of added) {
		const details = {
			reason: "path-segment",
			segment
		};
		if (segment.includes("\"") || segment.includes("'")) throw new EnvError(ErrorCode.unsafeWrite, "refusing to add a PATH segment that contains quotes", { details });
		if (windows && segment.includes("%")) throw new EnvError(ErrorCode.unsafeWrite, "refusing to add a PATH segment that relies on %VAR% expansion", { details });
		if (segment.startsWith("\\\\?\\") || segment.startsWith("\\\\.\\")) throw new EnvError(ErrorCode.unsafeWrite, "refusing to add a device-namespace PATH segment", { details });
		if (segment.includes("..")) throw new EnvError(ErrorCode.unsafeWrite, "refusing to add a PATH segment containing ..", { details });
		if (windows ? !isAbsoluteWindows(segment) : !isAbsolutePosix(segment)) throw new EnvError(ErrorCode.unsafeWrite, "refusing to add a relative PATH segment", { details });
		if (!windows && (segment.includes("$(") || segment.includes("`"))) throw new EnvError(ErrorCode.unsafeWrite, "refusing to add a PATH segment with command substitution", { details });
	}
	const critical = windows ? WINDOWS_CRITICAL_SEGMENTS : POSIX_CRITICAL_SEGMENTS$1;
	const criticalIds = new Set(critical.map((segment) => normalizeSegment(segment, windows)));
	const nextIds = new Set(nextSegments.map((segment) => normalizeSegment(segment, windows)));
	for (const segment of critical) {
		const id = normalizeSegment(segment, windows);
		if (beforeSegments.has(id) && !nextIds.has(id)) throw new EnvError(ErrorCode.unsafeWrite, "refusing to remove a system directory from PATH", { details: {
			reason: "path-critical-segment",
			segment
		} });
	}
	if (options.allowPathShrink !== true && beforeList.length >= 2 && nextSegments.length < beforeList.length && (nextSegments.length <= 1 || nextSegments.length * 3 <= beforeList.length)) throw new EnvError(ErrorCode.unsafeWrite, `refusing to shrink PATH from ${beforeList.length} to ${nextSegments.length} segments; write the merged value or opt in explicitly`, { details: {
		reason: "path-shrink",
		before: beforeList.length,
		after: nextSegments.length
	} });
	const firstSystemIndex = nextSegments.findIndex((segment) => criticalIds.has(normalizeSegment(segment, windows)));
	if (firstSystemIndex > 0) {
		const systemSegment = nextSegments[firstSystemIndex];
		const home = homedir();
		for (const segment of nextSegments.slice(0, firstSystemIndex)) {
			const bare = stripQuotes(segment);
			if (isStaging(bare, windows)) warnings.push(`PATH entry ${segment} is a shared staging directory ahead of ${systemSegment}`);
			else if (relativeKind(bare, windows)) warnings.push(`PATH entry ${segment} is relative and precedes ${systemSegment}`);
			else if (home && isWithinDirectory(bare, home, windows)) warnings.push(`PATH entry ${segment} is user-controlled and precedes ${systemSegment}`);
		}
	}
	const beforeDuplicates = duplicateCount(beforeValue, windows);
	const nextDuplicates = duplicateCount(nextValue, windows);
	if (nextDuplicates > beforeDuplicates) throw new EnvError(ErrorCode.unsafeWrite, "refusing to write a PATH with new duplicates", { details: { reason: "path-duplicate" } });
	if (nextDuplicates > 0) warnings.push(`PATH still holds ${nextDuplicates} duplicate segment(s)`);
	const beforeEmpty = emptySegmentCount(beforeValue, windows);
	if (emptySegmentCount(nextValue, windows) > beforeEmpty) throw new EnvError(ErrorCode.unsafeWrite, "refusing to add empty PATH segments", { details: { reason: "path-empty-segment" } });
	return warnings;
}
function isStaging(segment, windows) {
	const id = normalizeSegment(segment, windows);
	return STAGING_SEGMENTS.some((item) => normalizeSegment(item, windows) === id);
}
/** True when `candidate` is `root` itself or lives underneath it. */
function isWithinDirectory(candidate, root, windows) {
	let path = normalizeSegment(candidate, windows);
	let base = normalizeSegment(root, windows);
	if (windows) {
		path = path.replace(/\//g, "\\");
		base = base.replace(/\//g, "\\");
	}
	if (!base) return false;
	if (path === base) return true;
	const separator = windows ? "\\" : "/";
	const prefix = base.endsWith(separator) ? base : `${base}${separator}`;
	return path.startsWith(prefix);
}
function hasExpansion(segment, windows) {
	return windows ? segment.includes("%") : segment.includes("$");
}
function relativeKind(segment, windows) {
	if (windows) return !isAbsoluteWindows(segment);
	return !isAbsolutePosix(segment);
}
// src/safety.ts
/**
* Safety guards for operating-system environment writes.
*
* Every OS write passes two independent layers:
*
* 1. Pre-write guard: rejects writes that would damage the machine or turn an
*    environment value into an injection vector. It never inspects the whole
*    scope; it only judges the keys this write touches, plus the invariants a
*    PATH transition must keep.
* 2. Read-back verification: the caller re-reads the scope and compares every
*    written key, so a provider that silently truncates or rewrites a value is
*    detected and rolled back.
*
* The guard is deliberately conservative: it can only block, never repair.
* Repairs belong to the reconciliation layer, which is auditable and planned.
*/
/** Default probe: detects links with lstat, then follows them with stat. */
async function defaultStatPath(path) {
	const link = await lstat(path);
	if (link.isSymbolicLink()) {
		const target = await stat(path);
		return {
			isDirectory: () => target.isDirectory(),
			mode: target.mode,
			isSymbolicLink: () => true
		};
	}
	return {
		isDirectory: () => link.isDirectory(),
		mode: link.mode,
		isSymbolicLink: () => false
	};
}
function criticalSegmentIds(windows) {
	return new Set((windows ? WINDOWS_CRITICAL_SEGMENTS : POSIX_CRITICAL_SEGMENTS$1).map((segment) => normalizeSegment(segment, windows)));
}
function readEnvValue(env, name, windows) {
	if (Object.prototype.hasOwnProperty.call(env, name)) return env[name];
	if (!windows) return void 0;
	const lower = name.toLowerCase();
	for (const key of Object.keys(env)) if (key.toLowerCase() === lower) return env[key];
}
/**
* Expand `%VAR%` (Windows) or `$VAR`/`${VAR}` (POSIX) references for analysis
* only. Returns `undefined` when any reference is unresolved, so callers never
* classify a partially expanded path.
*/
function expandForInspection(segment, windows, env) {
	if (windows) {
		if (!segment.includes("%")) return segment;
		let unresolved = false;
		const expanded = segment.replace(/%([^%]+)%/g, (match, name) => {
			const value = readEnvValue(env, name, true);
			if (value === void 0) {
				unresolved = true;
				return match;
			}
			return value;
		});
		return unresolved ? void 0 : expanded;
	}
	if (!segment.includes("$")) return segment;
	let unresolved = false;
	const expanded = segment.replace(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g, (match, braced, bare) => {
		const value = env[String(braced ?? bare)];
		if (value === void 0) {
			unresolved = true;
			return match;
		}
		return value;
	});
	return unresolved ? void 0 : expanded;
}
/**
* User-writable roots used by the PATH report. Explicit `userDirs` extend the
* home directory without consulting the ambient environment; otherwise common
* OS temp/profile variables are added so TEMP outside HOME is still recognized.
*/
function collectUserRoots(options, windows, env) {
	const raw = [options.homeDir ?? homedir()];
	if (options.userDirs !== void 0) raw.push(...options.userDirs);
	else if (windows) {
		raw.push(readEnvValue(env, "USERPROFILE", true), readEnvValue(env, "LOCALAPPDATA", true), readEnvValue(env, "APPDATA", true), readEnvValue(env, "TEMP", true), readEnvValue(env, "TMP", true));
		const drive = readEnvValue(env, "HOMEDRIVE", true);
		const homePath = readEnvValue(env, "HOMEPATH", true);
		if (drive && homePath) raw.push(`${drive}${homePath}`);
	} else raw.push(readEnvValue(env, "HOME", false), readEnvValue(env, "TMPDIR", false), readEnvValue(env, "XDG_DATA_HOME", false), readEnvValue(env, "XDG_CONFIG_HOME", false), readEnvValue(env, "DSH_HOME", false));
	if (options.extraUserDirs !== void 0) raw.push(...options.extraUserDirs);
	const seen = /* @__PURE__ */ new Set();
	const roots = [];
	for (const value of raw) {
		if (!value || !value.trim()) continue;
		const id = normalizeSegment(value, windows);
		if (!id || id === "/" || id === "\\" || /^[a-z]:[\\/]?$/.test(id)) continue;
		if (seen.has(id)) continue;
		seen.add(id);
		roots.push(value);
	}
	return roots;
}
/**
* Inspect one PATH value without returning secrets or the full value.
*
* Findings are ordered by severity so a UI can show the first item. The
* function reads directory metadata best effort; an unreadable directory is
* reported as missing instead of failing the whole report.
*
* Two findings go beyond the single-segment checks:
*
* - `linked-directory`: the directory is a symlink/junction, so its target can
*   be swapped outside the plugin's control;
* - `user-directory`: a directory under the user's home or another
*   user-writable root (including fully expanded `%VAR%`/`$VAR` segments)
*   appears before the first system directory. It is normally an ordinary
*   absolute directory, yet the same user (or anything running as that user)
*   can drop a shadowing binary into it;
* - `hijack-order`: a risky segment (relative, staging, world-writable, linked
*   or user-owned) appears before the first system directory, so a hostile
*   binary there would win name resolution. The report only flags it; it never
*   reorders user segments by itself.
*/
async function inspectPathValue(platform, value, options = {}) {
	const limits = options.limits ?? DEFAULT_SAFETY_LIMITS;
	const windows = windowsOf(platform);
	const statPath = options.statPath ?? defaultStatPath;
	const segments = splitPath(value, windows);
	const findings = [];
	const risky = [];
	const userOwned = [];
	const env = options.env ?? process.env;
	const userRoots = collectUserRoots(options, windows, env);
	const seen = /* @__PURE__ */ new Set();
	const duplicates = /* @__PURE__ */ new Set();
	const critical = criticalSegmentIds(windows);
	for (const [index, segment] of segments.entries()) {
		const id = normalizeSegment(segment, windows);
		if (seen.has(id)) duplicates.add(segment);
		else seen.add(id);
		const quoted = segment.length > 1 && (segment.startsWith("\"") && segment.endsWith("\"") || segment.startsWith("'") && segment.endsWith("'"));
		const bare = stripQuotes(segment);
		if (relativeKind(bare, windows)) {
			findings.push({
				code: "relative-segment",
				detail: segment
			});
			risky.push({
				index,
				detail: segment,
				code: "relative-segment"
			});
			continue;
		}
		if (quoted) findings.push({
			code: "quoted-segment",
			detail: segment
		});
		if (hasExpansion(bare, windows)) findings.push({
			code: "expandable-segment",
			detail: segment
		});
		if (isStaging(bare, windows)) {
			findings.push({
				code: "staging-directory",
				detail: segment
			});
			risky.push({
				index,
				detail: segment,
				code: "staging-directory"
			});
		}
		if (hasExpansion(bare, windows)) {
			const expanded = expandForInspection(bare, windows, env);
			if (expanded !== void 0) {
				if (!isStaging(bare, windows) && isStaging(expanded, windows)) {
					findings.push({
						code: "staging-directory",
						detail: segment
					});
					risky.push({
						index,
						detail: segment,
						code: "staging-directory"
					});
				}
				if (userRoots.some((root) => isWithinDirectory(expanded, root, windows))) userOwned.push({
					index,
					segment
				});
			}
			continue;
		}
		try {
			const info = await statPath(bare);
			if (!info.isDirectory()) findings.push({
				code: "missing-directory",
				detail: segment
			});
			else {
				if (!windows && (info.mode & 2) !== 0) {
					findings.push({
						code: "world-writable-directory",
						detail: segment
					});
					risky.push({
						index,
						detail: segment,
						code: "world-writable-directory"
					});
				}
				if (info.isSymbolicLink?.() === true) {
					findings.push({
						code: "linked-directory",
						detail: segment
					});
					risky.push({
						index,
						detail: segment,
						code: "linked-directory"
					});
				}
				if (userRoots.some((root) => isWithinDirectory(bare, root, windows))) userOwned.push({
					index,
					segment
				});
			}
		} catch {
			findings.push({
				code: "missing-directory",
				detail: segment
			});
		}
	}
	const systemIndex = segments.findIndex((segment) => critical.has(normalizeSegment(segment, windows)));
	if (systemIndex >= 0) {
		const systemSegment = segments[systemIndex];
		const flagged = /* @__PURE__ */ new Set();
		for (const item of risky) {
			if (item.index >= systemIndex || flagged.has(item.index)) continue;
			flagged.add(item.index);
			findings.push({
				code: "hijack-order",
				detail: `${item.detail} precedes ${systemSegment}`
			});
		}
		for (const item of userOwned) {
			if (item.index >= systemIndex || flagged.has(item.index)) continue;
			flagged.add(item.index);
			findings.push({
				code: "user-directory",
				detail: item.segment
			});
			findings.push({
				code: "hijack-order",
				detail: `${item.segment} precedes ${systemSegment}`
			});
		}
	}
	for (const segment of duplicates) findings.push({
		code: "duplicate-segment",
		detail: segment
	});
	if (emptySegmentCount(value, windows) > 0) findings.push({
		code: "empty-segment",
		detail: `${emptySegmentCount(value, windows)} empty`
	});
	const bytes = byteLength(value);
	if (bytes > limits.warnPathBytes) findings.push({
		code: "too-long",
		detail: `${bytes} bytes`
	});
	const risk = findings.some((item) => item.code === "relative-segment" || item.code === "hijack-order") || bytes > limits.maxPathBytes ? "high" : findings.length > 0 ? "warn" : "ok";
	return {
		segments: segments.length,
		bytes,
		risk,
		findings
	};
}
// src/snapshot-store.ts
/**
* Upgrade legacy plaintext (v1) snapshots of one scope to encrypted v2.
*
* Migration runs lazily before the next write of the same scope. Each record
* is re-encrypted with the data-directory key and replaced atomically; a file
* that cannot be replaced is left readable in legacy form rather than lost.
* Returns the number of snapshots successfully migrated.
*/
async function migrateLegacySnapshots(dataDir, scopeInput, existingKey) {
	const scope = scopeOf(scopeInput);
	const dir = snapshotDir(dataDir);
	await ensureSnapshotDir(dir);
	const key = existingKey ?? await loadOrCreateSnapshotKey(dataDir);
	let migrated = 0;
	for (const revision of await existingRevisions(dir, scope)) {
		const fileName = snapshotFileName(scope, revision);
		const file = join(dir, fileName);
		const text = await readSnapshotFileText(dir, fileName);
		if (text === void 0) continue;
		let parsed;
		try {
			parsed = JSON.parse(text);
		} catch {
			continue;
		}
		if (!isLegacyRecord(parsed) || parsed.scope !== scope || parsed.revision !== revision) continue;
		const meta = {
			version: 2,
			scope: parsed.scope,
			platform: parsed.platform,
			revision: parsed.revision,
			createdAt: parsed.createdAt,
			pid: parsed.pid,
			reason: parsed.reason,
			redacted: parsed.redacted
		};
		const envelope = {
			...meta,
			cipher: encryptPayload(meta, {
				before: parsed.before,
				changes: parsed.changes
			}, key)
		};
		try {
			await writeTempReplace(dir, file, `${JSON.stringify(envelope)}\n`);
			migrated += 1;
		} catch {}
	}
	return migrated;
}
/**
* Persist the pre-write values of one scope and prune older revisions.
*
* Legacy plaintext snapshots of the same scope are migrated to encrypted v2
* before the new revision is allocated. The ciphertext is published
* atomically; revision allocation retries on `EEXIST` so callers never
* overwrite an existing snapshot even if they race outside the scope lock.
*/
async function writeOsSnapshot(dataDir, input, options = {}) {
	const scope = scopeOf(input.scope);
	const keep = clampKeep(options.keep);
	const dir = snapshotDir(dataDir);
	await ensureSnapshotDir(dir);
	const key = await loadOrCreateSnapshotKey(dataDir);
	try {
		await migrateLegacySnapshots(dataDir, scope, key);
	} catch {}
	const { values, redacted } = redactSnapshotBefore(input.before);
	let revision = ((await existingRevisions(dir, scope))[0] ?? 0) + 1;
	let record;
	for (let attempt = 0; attempt < 8; attempt += 1) {
		const candidate = {
			version: 2,
			scope,
			platform: input.platform,
			revision,
			createdAt: (/* @__PURE__ */ new Date()).toISOString(),
			pid: process.pid,
			reason: input.reason ?? "write",
			before: values,
			redacted,
			changes: {
				set: [...input.changes.set],
				unset: [...input.changes.unset]
			}
		};
		const meta = {
			version: 2,
			scope,
			platform: candidate.platform,
			revision: candidate.revision,
			createdAt: candidate.createdAt,
			pid: candidate.pid,
			reason: candidate.reason,
			redacted: candidate.redacted
		};
		const envelope = {
			...meta,
			cipher: encryptPayload(meta, {
				before: candidate.before,
				changes: candidate.changes
			}, key)
		};
		if (await writeTempAndPublish(dir, join(dir, snapshotFileName(scope, revision)), `${JSON.stringify(envelope)}\n`) === "ok") {
			record = candidate;
			break;
		}
		revision += 1;
	}
	if (!record) throw new Error(`could not allocate a snapshot revision for ${scope}`);
	await pruneOsSnapshots(dataDir, scope, keep);
	return record;
}
/** Delete all but the newest `keep` snapshots of one scope. */
async function pruneOsSnapshots(dataDir, scopeInput, keep = 5) {
	const scope = scopeOf(scopeInput);
	const limit = clampKeep(keep);
	const dir = snapshotDir(dataDir);
	const revisions = await existingRevisions(dir, scope);
	let removed = 0;
	for (const revision of revisions.slice(limit)) try {
		await rm(join(dir, snapshotFileName(scope, revision)), { force: true });
		removed += 1;
	} catch {}
	return removed;
}
async function loadRecord(dataDir, dir, file, cache) {
	const text = await readSnapshotFileText(dir, file);
	if (text === void 0) return void 0;
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch {
		return;
	}
	if (isLegacyRecord(parsed)) return {
		record: parsed,
		bytes: Buffer.byteLength(text, "utf8")
	};
	if (!isEnvelope(parsed)) return void 0;
	if (!cache.loaded) {
		cache.loaded = true;
		cache.key = await readSnapshotKeyIfPresent(dataDir);
	}
	if (!cache.key) return void 0;
	const record = decryptEnvelope(parsed, cache.key);
	return record === void 0 ? void 0 : {
		record,
		bytes: Buffer.byteLength(text, "utf8")
	};
}
/**
* Values-free summaries of retained snapshots, newest first.
*
* Encrypted snapshots are authenticated before being listed; a tampered,
* truncated, or undecryptable entry is skipped so the report never advertises
* a restore point that cannot be used.
*/
async function listOsSnapshots(dataDir, scope) {
	const dir = snapshotDir(dataDir);
	const scopes = scope ? [scope] : ["user", "sys"];
	const cache = { loaded: false };
	const metas = [];
	for (const item of scopes) for (const revision of await existingRevisions(dir, item)) {
		const loaded = await loadRecord(dataDir, dir, snapshotFileName(item, revision), cache);
		if (!loaded || loaded.record.scope !== item) continue;
		const { record, bytes } = loaded;
		metas.push({
			scope: item,
			revision: record.revision,
			createdAt: record.createdAt,
			reason: record.reason,
			bytes,
			keys: Object.keys(record.before).length,
			redacted: record.redacted.length
		});
	}
	return metas.sort((a, b) => {
		if (a.scope !== b.scope) return a.scope === "user" ? -1 : 1;
		return b.revision - a.revision;
	});
}
/** Load one snapshot record; returns undefined when missing, malformed or unreadable. */
async function readOsSnapshot(dataDir, scopeInput, revision) {
	const scope = scopeOf(scopeInput);
	if (!Number.isInteger(revision) || revision <= 0) return void 0;
	const loaded = await loadRecord(dataDir, snapshotDir(dataDir), snapshotFileName(scope, revision), { loaded: false });
	if (!loaded || loaded.record.scope !== scope) return void 0;
	return loaded.record;
}
/** Load the newest valid snapshot of one scope. */
async function readLatestOsSnapshot(dataDir, scope) {
	const dir = snapshotDir(dataDir);
	for (const revision of await existingRevisions(dir, scope)) {
		const record = await readOsSnapshot(dataDir, scope, revision);
		if (record) return record;
	}
}
/**
* Compute the guarded write that restores one snapshot over `current`.
*
* Redacted credentials are never restored (their digest is not the secret);
* protected variables that drifted since the snapshot are skipped instead of
* failing the whole restore; PATH is never removed even when the snapshot
* predates it. The caller still runs the normal write guard on the result.
*/
function planOsRestore(record, current, platform) {
	const windows = platform === "win32";
	const normalize = (key) => windows ? key.toLowerCase() : key;
	const currentByKey = /* @__PURE__ */ new Map();
	for (const key of Object.keys(current)) currentByKey.set(normalize(key), key);
	const snapshotKeys = new Set(Object.keys(record.before).map(normalize));
	const redacted = new Set(record.redacted);
	const plan = {
		set: {},
		unset: [],
		skippedRedacted: [],
		warnings: []
	};
	for (const key of Object.keys(record.before)) {
		if (redacted.has(key)) {
			plan.skippedRedacted.push(key);
			plan.warnings.push(`snapshot value for ${key} was redacted; it cannot be restored`);
			continue;
		}
		const value = record.before[key];
		const currentKey = currentByKey.get(normalize(key));
		if (isProtectedKey(platform, key)) {
			if (currentKey === void 0 || current[currentKey] !== value) plan.warnings.push(`protected variable ${key} changed since snapshot; skipped`);
			continue;
		}
		if (currentKey === void 0) plan.set[key] = value;
		else if (current[currentKey] !== value) plan.set[currentKey] = value;
	}
	for (const key of Object.keys(current)) {
		if (snapshotKeys.has(normalize(key))) continue;
		if (isPathKey(key, windows)) {
			plan.warnings.push(`PATH is not present in snapshot #${record.revision}; refusing to remove it`);
			continue;
		}
		if (isProtectedKey(platform, key)) {
			plan.warnings.push(`protected variable ${key} was added after snapshot #${record.revision}; skipped`);
			continue;
		}
		plan.unset.push(key);
	}
	return plan;
}
// src/service-contract.ts
/** Schemastery schema of {@link Config}. */
const Config = Schema.object({
	allowSystemWrite: Schema.boolean().default(false),
	pathLedger: Schema.boolean().default(true).volatile().description("Reconcile PATH while writing"),
	protectCriticalKeys: Schema.boolean().default(true).description("Refuse writes that would change system-critical variables"),
	sanitizeEnv: Schema.boolean().default(true).volatile().description("Strip credentials from child-process environments"),
	sampleShell: Schema.boolean().default(false).volatile().description("Resolve profile expansions through a fixed shell sample"),
	shellSampleMode: Schema.union(["clean", "login"]).default("clean").volatile().description("clean skips user rc files; login runs the shell's login startup files"),
	inventoryWarmup: Schema.boolean().default(true),
	inventoryCacheMs: Schema.natural().default(3e4).volatile().description("Reuse a completed inventory for this many milliseconds"),
	snapshotKeep: Schema.natural().default(5).description("Pre-write OS snapshots kept per scope (1-50)"),
	pathUserDirs: Schema.array(Schema.string()).default([]).description("Extra user-writable roots checked by the PATH risk report")
});
// src/posix-codec.ts
const BEGIN = "# >>> dsh-env-general >>>";
const END = "# <<< dsh-env-general <<<";
/**
* Startup files a user's terminal may read. `~/.profile` is always written
* (the historical target); the other files are updated only when they already
* exist, so the plugin never creates a zsh/bash/fish configuration a user does
* not have.
*/
const POSIX_PROFILE_CANDIDATES = [
	{
		name: ".profile",
		dialect: "posix"
	},
	{
		name: ".bash_profile",
		dialect: "posix"
	},
	{
		name: ".bash_login",
		dialect: "posix"
	},
	{
		name: ".bashrc",
		dialect: "posix"
	},
	{
		name: ".zprofile",
		dialect: "posix"
	},
	{
		name: ".zshrc",
		dialect: "posix"
	},
	{
		name: ".config/fish/config.fish",
		dialect: "fish"
	}
];
const PROFILE_CANDIDATES = POSIX_PROFILE_CANDIDATES;
/** File that carries the managed block. */
function posixProfilePath() {
	return join(homedir(), ".profile");
}
/** Files and syntax this platform should keep in sync for new terminals. */
async function posixProfileTargets(home = homedir()) {
	const targets = [];
	for (const [index, candidate] of PROFILE_CANDIDATES.entries()) {
		const file = join(home, candidate.name);
		if (index === 0) {
			targets.push({
				file,
				dialect: candidate.dialect
			});
			continue;
		}
		try {
			if ((await stat(file)).isFile()) targets.push({
				file,
				dialect: candidate.dialect
			});
		} catch {}
	}
	return targets;
}
function shellQuote(value) {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}
const VAR_TOKEN = /\$[A-Za-z_][A-Za-z0-9_]*|\$\{[A-Za-z_][A-Za-z0-9_]*\}/g;
/**
* Quote a PATH value while keeping `$DSH_*_HOME` style references expandable.
* Single-quoting the whole value would turn the reference into a literal
* directory name; leaving it bare would break paths that contain spaces.
*/
function shellWord(value) {
	if (!value.includes("$")) return shellQuote(value);
	let out = "";
	let last = 0;
	for (const match of value.matchAll(VAR_TOKEN)) {
		const index = match.index ?? 0;
		if (index > last) out += shellQuote(value.slice(last, index));
		out += match[0];
		last = index + match[0].length;
	}
	if (last < value.length) out += shellQuote(value.slice(last));
	return out.length > 0 ? out : "''";
}
/** Decode one shell word without expanding variables (round-trip with state). */
function decodeShellWord(value) {
	const trimmed = value.trim();
	let out = "";
	let index = 0;
	while (index < trimmed.length) {
		const char = trimmed[index];
		if (char === "'") {
			const end = trimmed.indexOf("'", index + 1);
			if (end < 0) {
				out += trimmed.slice(index + 1);
				break;
			}
			out += trimmed.slice(index + 1, end);
			index = end + 1;
			continue;
		}
		if (char === "\"") {
			index += 1;
			while (index < trimmed.length) {
				const inner = trimmed[index];
				if (inner === "\"") {
					index += 1;
					break;
				}
				if (inner === "\\" && index + 1 < trimmed.length && "\"\\$`".includes(trimmed[index + 1])) {
					out += trimmed[index + 1];
					index += 2;
					continue;
				}
				out += inner;
				index += 1;
			}
			continue;
		}
		if (char === "\\" && index + 1 < trimmed.length) {
			out += trimmed[index + 1];
			index += 2;
			continue;
		}
		out += char;
		index += 1;
	}
	return out;
}
/**
* Quote a fish value without letting command/glob expansion run. Literal
* pieces use single quotes; variable references stay expandable (`"$VAR"` or
* fish's brace form `{$VAR}`) only for PATH templates, mirroring POSIX.
*/
function fishWord(value, expand) {
	if (!expand || !value.includes("$")) return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
	let out = "";
	let last = 0;
	for (const match of value.matchAll(VAR_TOKEN)) {
		const index = match.index ?? 0;
		if (index > last) out += `'${value.slice(last, index).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
		const token = match[0];
		if (token.startsWith("${")) out += `{$${token.slice(2, -1)}}`;
		else out += `"${token}"`;
		last = index + token.length;
	}
	if (last < value.length) out += `'${value.slice(last).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
	return out || "''";
}
/** Decode the subset of fish quoting this module writes, keeping `$VAR` text. */
function decodeFishWord(value) {
	const text = value.trim();
	let out = "";
	let index = 0;
	while (index < text.length) {
		const char = text[index];
		if (char === "'") {
			index += 1;
			while (index < text.length) {
				const inner = text[index];
				if (inner === "'") {
					index += 1;
					break;
				}
				if (inner === "\\" && index + 1 < text.length) {
					const next = text[index + 1];
					if (next === "'" || next === "\\") {
						out += next;
						index += 2;
						continue;
					}
				}
				out += inner;
				index += 1;
			}
			continue;
		}
		if (char === "\"") {
			index += 1;
			while (index < text.length) {
				const inner = text[index];
				if (inner === "\"") {
					index += 1;
					break;
				}
				if (inner === "\\" && index + 1 < text.length && "\"\\$".includes(text[index + 1])) {
					out += text[index + 1];
					index += 2;
					continue;
				}
				out += inner;
				index += 1;
			}
			continue;
		}
		if (char === "{") {
			const braced = /^\{\$([A-Za-z_][A-Za-z0-9_]*)\}/u.exec(text.slice(index));
			if (braced?.[1]) {
				out += `\${${braced[1]}}`;
				index += braced[0].length;
				continue;
			}
		}
		if (char === "\\" && index + 1 < text.length) {
			out += text[index + 1];
			index += 2;
			continue;
		}
		out += char;
		index += 1;
	}
	return out;
}
function splitBlock(text) {
	const lines = text === "" ? [] : text.split("\n");
	const kept = [];
	const values = {};
	let insertAt = -1;
	let found = false;
	for (let index = 0; index < lines.length;) {
		const line = lines[index];
		if (line.trim() !== BEGIN) {
			kept.push(line);
			index += 1;
			continue;
		}
		let end = -1;
		for (let probe = index + 1; probe < lines.length; probe += 1) if (lines[probe].trim() === END) {
			end = probe;
			break;
		}
		if (end < 0) {
			kept.push(line);
			index += 1;
			continue;
		}
		if (insertAt < 0) insertAt = kept.length;
		found = true;
		for (const inner of lines.slice(index + 1, end)) {
			const exported = inner.match(/^\s*export\s+([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
			if (exported?.[1] && exported[2] !== void 0) {
				values[exported[1]] = decodeShellWord(exported[2]);
				continue;
			}
			const fish = inner.match(/^\s*set\s+-gx\s+([A-Za-z_][A-Za-z0-9_]*)\s+(.*)$/);
			if (fish?.[1] && fish[2] !== void 0) values[fish[1]] = decodeFishWord(fish[2]);
		}
		index = end + 1;
	}
	return {
		lines: kept,
		insertAt: insertAt < 0 ? kept.length : insertAt,
		values,
		found
	};
}
function dialectOf(file) {
	return file.endsWith(".fish") ? "fish" : "posix";
}
function renderBlockLines(values, dialect) {
	const lines = [BEGIN];
	for (const [key, value] of Object.entries(values)) if (dialect === "fish") lines.push(`set -gx ${key} ${fishWord(value, key === "PATH")}`);
	else lines.push(`export ${key}=${key === "PATH" ? shellWord(value) : shellQuote(value)}`);
	lines.push(END);
	return lines;
}
/** Read values managed in the shell profile block. */
async function readPosix(file = posixProfilePath()) {
	try {
		return splitBlock(await readFile(file, "utf8")).values;
	} catch (error) {
		if (error.code === "ENOENT") return {};
		throw error;
	}
}
// src/posix-profiles.ts
function renderProfileText(text, changes, dialect) {
	const block = splitBlock(text);
	const values = {
		...block.values,
		...changes.set
	};
	for (const key of changes.unset) delete values[key];
	const before = block.lines.slice(0, block.insertAt);
	const after = block.lines.slice(block.insertAt);
	const lines = [...before];
	if (Object.keys(values).length > 0) {
		if (lines.length > 0 && lines[lines.length - 1]?.trim() !== "") lines.push("");
		lines.push(...renderBlockLines(values, dialect));
	}
	if (after.length > 0) {
		if (lines.length > 0 && lines[lines.length - 1]?.trim() !== "" && after[0]?.trim() !== "") lines.push("");
		lines.push(...after);
	}
	return lines.join("\n");
}
async function planProfile(changes, file, dialect, options) {
	let exists = false;
	try {
		await lstat(file);
		exists = true;
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	let before;
	let target = file;
	let mode;
	if (exists) {
		const resolveReal = options.realpath ?? realpath;
		try {
			target = await resolveReal(file);
		} catch (error) {
			if (error.code === "ENOENT") throw new EnvError(ErrorCode.providerFailed, `profile ${file} is a dangling symlink; refusing to replace the link`);
			throw error;
		}
		try {
			before = await readFile(target, "utf8");
			const info = await stat(target);
			if (info.isFile()) mode = info.mode & 511;
		} catch (error) {
			if (error.code === "ENOENT") throw new EnvError(ErrorCode.providerFailed, `profile ${file} is a dangling symlink; refusing to replace the link`);
			throw error;
		}
	}
	return {
		file,
		target,
		dialect,
		...before !== void 0 ? { before } : {},
		...mode !== void 0 ? { mode } : {},
		content: renderProfileText(before ?? "", changes, dialect)
	};
}
async function verifyProfiles(plans, changes) {
	for (const plan of plans) {
		const after = await readPosix(plan.target);
		for (const [key, value] of Object.entries(changes.set)) if (after[key] !== value) throw new EnvError(ErrorCode.verifyFailed, `profile read-back mismatch for ${key} in ${plan.file}`);
		for (const key of changes.unset) if (key in after) throw new EnvError(ErrorCode.verifyFailed, `profile ${plan.file} still contains ${key} after removal`);
	}
}
async function restorePlan(plan, renameFile) {
	if (plan.before === void 0) {
		await rm(plan.target, { force: true });
		return;
	}
	const tmp = `${plan.target}.dsh-env-restore-${randomUUID().slice(0, 8)}.tmp`;
	try {
		const mode = plan.mode ?? 384;
		await writeFile(tmp, plan.before, { mode });
		await chmod(tmp, mode);
		await renameFile(tmp, plan.target);
	} finally {
		try {
			await rm(tmp, { force: true });
		} catch {}
	}
}
async function restoreCommitted(committed, renameFile) {
	const failures = [];
	for (const plan of [...committed].reverse()) try {
		await restorePlan(plan, renameFile);
	} catch (error) {
		failures.push(`${plan.file}: ${error instanceof Error ? error.message : String(error)}`);
	}
	return failures;
}
/**
* Two-phase commit for one or more profiles (R4).
*
* Phase 1 writes every new content to a private temp file next to its target;
* nothing visible changes until all temp files exist. Phase 2 renames each
* temp file over its target. A failure in phase 2 or in the read-back check
* restores every already-committed file from the captured original content, so
* a multi-file write never leaves half of the startup files updated.
*/
async function commitProfiles(plans, changes, options) {
	const renameFile = options.rename ?? rename;
	try {
		for (const plan of plans) {
			await mkdir(dirname(plan.target), { recursive: true });
			const tmp = `${plan.target}.dsh-env-${randomUUID().slice(0, 8)}.tmp`;
			const mode = plan.mode ?? 384;
			await writeFile(tmp, plan.content, { mode });
			await chmod(tmp, mode);
			plan.tmp = tmp;
		}
	} catch (error) {
		for (const plan of plans) if (plan.tmp) try {
			await rm(plan.tmp, { force: true });
		} catch {}
		throw error;
	}
	const committed = [];
	try {
		for (const plan of plans) {
			await renameFile(plan.tmp, plan.target);
			plan.tmp = void 0;
			committed.push(plan);
		}
	} catch (error) {
		for (const plan of plans) if (plan.tmp) try {
			await rm(plan.tmp, { force: true });
		} catch {}
		const failures = await restoreCommitted(committed, renameFile);
		const detail = error instanceof Error ? error.message : String(error);
		if (failures.length > 0) throw new EnvError(ErrorCode.providerFailed, `profile write failed (${detail}); restore also failed for ${failures.join("; ")}`, { cause: error });
		throw error;
	}
	try {
		await verifyProfiles(plans, changes);
	} catch (error) {
		const failures = await restoreCommitted(committed, renameFile);
		const detail = error instanceof Error ? error.message : String(error);
		if (failures.length > 0) throw new EnvError(ErrorCode.providerFailed, `${detail}; restore also failed for ${failures.join("; ")}`, { cause: error });
		throw error;
	}
}
/** Merge set/unset operations into the managed block and rewrite the profile. */
async function writePosix(changes, file = posixProfilePath(), options = {}) {
	await commitProfiles([await planProfile(changes, file, dialectOf(file), options)], changes, options);
}
/** Read the managed blocks of every profile that exists for this home. */
async function readPosixProfiles(home = homedir()) {
	const values = {};
	for (const target of await posixProfileTargets(home)) Object.assign(values, await readPosix(target.file));
	return values;
}
/**
* Write one consistent managed block to every existing startup file: `.profile`
* plus the bash/zsh/fish files the user already has. The commit is two-phase
* (all temp files, then all renames, restore on failure), and a failed
* read-back throws so the system service can restore the scope as well.
*/
async function writePosixProfiles(changes, home = homedir(), options = {}) {
	const plans = [];
	for (const target of await posixProfileTargets(home)) plans.push(await planProfile(changes, target.file, target.dialect, options));
	await commitProfiles(plans, changes, options);
}
// src/windows.ts
const execFileAsync = promisify(execFile);
/** Registry roots per scope. */
const REGISTRY_PATHS = {
	user: "HKCU\\Environment",
	sys: "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
	/**
	* Session-scoped values Windows writes at logon (USERDOMAIN, LOGONSERVER,
	* APPDATA…). Read-only: changing them is the logon session's business.
	*/
	volatile: "HKCU\\Volatile Environment"
};
/** Channel name Windows uses to announce environment changes. */
const ENVIRONMENT_BROADCAST_CHANNEL = "Environment";
const BROADCAST_SCRIPT = [
	"$sig='[DllImport(\"user32.dll\", SetLastError=true, CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);'",
	"Add-Type -Namespace DshEnvBroadcast -Name Native -MemberDefinition $sig",
	"$channel=$env:DSH_ENV_BROADCAST_CHANNEL; if(-not $channel){$channel='Environment'}",
	"$result=[UIntPtr]::Zero",
	"[void][DshEnvBroadcast.Native]::SendMessageTimeout([IntPtr]0xffff,0x001A,[UIntPtr]::Zero,$channel,2,100,[ref]$result)"
].join("; ");
/**
* Broadcast `WM_SETTINGCHANGE` with the `Environment` channel. Without it,
* Explorer and terminals started before the write keep the old environment
* until the user logs out; the registry itself is already correct. Runs
* PowerShell because Node has no Win32 message API; callers treat failures as
* best-effort.
*/
async function broadcastWindowsEnvironment(channel = ENVIRONMENT_BROADCAST_CHANNEL) {
	if (process.platform !== "win32") return;
	await execFileAsync("powershell.exe", [
		"-NoProfile",
		"-NonInteractive",
		"-Command",
		BROADCAST_SCRIPT
	], {
		env: {
			...cleanEnv(),
			DSH_ENV_BROADCAST_CHANNEL: channel
		},
		timeout: 1e4,
		windowsHide: true
	});
}
function cleanEnv() {
	const env = { ...process.env };
	for (const key of Object.keys(env)) if (/(key|secret|token|password)/i.test(key)) delete env[key];
	return env;
}
/** Map `reg.exe` failures to stable plugin error codes. */
function classifyRegistryError(error) {
	const err = error;
	const text = `${err.stderr ?? ""} ${err.message ?? ""}`;
	if (/拒绝访问|Access is denied|access denied|0x5\b/i.test(text)) return new EnvError(ErrorCode.elevationRequired, "writing this scope requires elevation; use the user scope for HKCU without administrator rights");
	return new EnvError(ErrorCode.providerFailed, `registry operation failed: ${text.trim()}`);
}
/**
* Decode raw `reg.exe` output independent of the console code page.
*
* When stdout is redirected, reg.exe writes bytes in the active console code
* page: UTF-8 on code page 65001 systems, GBK on Chinese code page 936. Node's
* default UTF-8 decoding turns GBK values (and localized errors such as
* "拒绝访问") into replacement characters, which would break read-back
* verification and elevation classification. Honour UTF-16/UTF-8 BOMs, accept
* strictly valid UTF-8, and otherwise fall back to GBK before a lossless
* one-byte fallback.
*/
function decodeRegistryOutput(data) {
	if (data === void 0 || data === null) return "";
	if (typeof data === "string") return data;
	const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
	if (bytes.length >= 2 && bytes[0] === 255 && bytes[1] === 254) return bytes.subarray(2).toString("utf16le");
	if (bytes.length >= 3 && bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) return bytes.subarray(3).toString("utf8");
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {}
	try {
		return new TextDecoder("gbk", { fatal: true }).decode(bytes);
	} catch {
		return bytes.toString("latin1");
	}
}
async function reg(args) {
	try {
		const { stdout } = await execFileAsync("reg.exe", args, {
			windowsHide: true,
			env: cleanEnv(),
			timeout: 15e3,
			encoding: "buffer"
		});
		return decodeRegistryOutput(stdout);
	} catch (error) {
		const decoded = decodeRegistryOutput(error.stderr);
		throw classifyRegistryError({
			code: error.code,
			stderr: decoded.trim().length > 0 ? decoded : void 0,
			message: error instanceof Error ? error.message : String(error)
		});
	}
}
async function probeWindowsElevation() {
	const powershell = process.env.SystemRoot ? `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe` : "powershell.exe";
	const { stdout } = await execFileAsync(powershell, [
		"-NoProfile",
		"-NonInteractive",
		"-Command",
		"([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)"
	], {
		windowsHide: true,
		env: cleanEnv(),
		timeout: 15e3
	});
	return { stdout };
}
/** Detect whether the current Windows token is elevated (UAC high integrity). */
async function isElevatedWindows(probe = probeWindowsElevation) {
	try {
		const { stdout } = await probe();
		return stdout.trim().toLowerCase() === "true";
	} catch {
		return false;
	}
}
/**
* Decide the registry type by variable name, not by value shape.
*
* R2: inferring `REG_EXPAND_SZ` from any `%` made a literal percent sign in an
* arbitrary variable expand. Only the two variables Windows itself treats as
* expandable (`PATH`, `PSModulePath`) get `REG_EXPAND_SZ`, and only when the
* value actually carries a `%NAME%` reference. Everything else is `REG_SZ`.
*/
function registryValueType(key, value) {
	return isExpandableWindowsKey(key) && /%[^%]+%/.test(value) ? "REG_EXPAND_SZ" : "REG_SZ";
}
/** Parse `reg query` output into typed rows; malformed rows are ignored. */
function parseRegQueryEntries(stdout) {
	const entries = [];
	for (const line of stdout.split(/\r?\n/)) {
		const match = line.match(/^\s{4}(.+?)\s{4}(REG_[A-Z_]+)\s{4}([\s\S]*)$/);
		if (!match) continue;
		const [, name, type, value] = match;
		if (!name || type === void 0 || value === void 0) continue;
		entries.push({
			name,
			type,
			value
		});
	}
	return entries;
}
/** Parse the output of `reg query` for one environment key. */
function parseRegQuery(stdout) {
	const values = {};
	for (const entry of parseRegQueryEntries(stdout)) values[entry.name] = entry.value;
	return values;
}
/** Read one registry scope as a plain map. */
async function readWindows(scope, run = reg) {
	return parseRegQuery(await run(["query", REGISTRY_PATHS[scope]]));
}
/** Apply set/unset operations to one registry scope and verify the result. */
async function writeWindows(scope, changes, run = reg, broadcast) {
	const root = REGISTRY_PATHS[scope];
	const expectedTypes = /* @__PURE__ */ new Map();
	for (const [key, value] of Object.entries(changes.set)) {
		const type = registryValueType(key, value);
		expectedTypes.set(key.toLowerCase(), type);
		await run([
			"add",
			root,
			"/v",
			key,
			"/t",
			type,
			"/d",
			value,
			"/f"
		]);
	}
	for (const key of changes.unset) try {
		await run([
			"delete",
			root,
			"/v",
			key,
			"/f"
		]);
	} catch (error) {
		if (error instanceof EnvError && error.code === ErrorCode.providerFailed && /找不到|unable to find|not find/i.test(error.message)) continue;
		throw error;
	}
	const afterEntries = parseRegQueryEntries(await run(["query", root]));
	const afterNames = new Map(afterEntries.map((entry) => [entry.name.toLowerCase(), entry]));
	for (const [key, value] of Object.entries(changes.set)) {
		const entry = afterNames.get(key.toLowerCase());
		if (!entry || entry.value !== value) throw new EnvError(ErrorCode.verifyFailed, `registry read-back mismatch for ${key}`);
		const expected = expectedTypes.get(key.toLowerCase());
		if (entry.type !== expected) throw new EnvError(ErrorCode.verifyFailed, `registry value type mismatch for ${key}: stored ${entry.type}, expected ${expected}`);
	}
	for (const key of changes.unset) if (afterNames.has(key.toLowerCase())) throw new EnvError(ErrorCode.verifyFailed, `registry still contains ${key} after removal`);
	if (broadcast && (Object.keys(changes.set).length > 0 || changes.unset.length > 0)) try {
		await broadcast(ENVIRONMENT_BROADCAST_CHANNEL);
	} catch {}
}
// src/shell-profiles.ts
/**
* Static inventory of shell startup files. POSIX rc files are parsed for
* `export`/bare/fish assignments; Windows additionally reads the PowerShell 7
* and Windows PowerShell 5.1 profiles so the shell domain covers the host's
* native terminal as well as Git Bash.
* @module dsh-env-system/shell-profiles
*/
/** Candidate POSIX shell rc files, in the order a login shell would source them. */
function shellProfileFiles(home = homedir()) {
	return [
		".profile",
		".bash_profile",
		".bashrc",
		".zshrc",
		".config/fish/config.fish"
	].map((name) => join(home, name));
}
const EXPORT_LINE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/u;
const FISH_LINE = /^set\s+(?:-[A-Za-z]+\s+)*([A-Za-z_][A-Za-z0-9_]*)\s+(.+)$/u;
const EXPANSION = /[$`]/u;
/** Strip one matched quote pair and any trailing unquoted comment. */
function shellValue(raw) {
	const text = raw.trim();
	const head = text[0];
	if (text.length >= 2 && (head === "\"" || head === "'") && text.endsWith(head)) return text.slice(1, -1).trim();
	const comment = text.search(/\s#/u);
	return (comment === -1 ? text : text.slice(0, comment)).trim();
}
/**
* Parse `export KEY=VALUE`, bare `KEY=VALUE` and fish `set -gx KEY VALUE` lines
* at column zero. Lines inside `if`/function bodies are indented and therefore
* skipped: the reader reports what a shell would export, not what it might
* conditionally export.
*/
function parseShellProfile(text) {
	const values = {};
	const unresolved = [];
	for (const line of text.replace(/^\uFEFF/u, "").split(/\r?\n/u)) {
		if (!line || /^[\s#]/u.test(line)) continue;
		const match = FISH_LINE.exec(line) ?? EXPORT_LINE.exec(line);
		if (!match?.[1] || match[2] === void 0) continue;
		const key = match[1];
		const value = shellValue(match[2]);
		if (value === "") continue;
		values[key] = value;
		if (EXPANSION.test(value)) {
			if (!unresolved.includes(key)) unresolved.push(key);
		} else {
			const index = unresolved.indexOf(key);
			if (index !== -1) unresolved.splice(index, 1);
		}
	}
	return {
		values,
		unresolved
	};
}
/** Read every existing rc file; later files win, matching shell sourcing order. */
async function readShellProfiles(files = shellProfileFiles()) {
	const values = {};
	const unresolved = /* @__PURE__ */ new Set();
	const read = [];
	for (const file of files) {
		let text;
		try {
			text = await readFile(file, "utf8");
		} catch {
			continue;
		}
		read.push(file);
		const parsed = parseShellProfile(text);
		for (const [key, value] of Object.entries(parsed.values)) {
			values[key] = value;
			if (parsed.unresolved.includes(key)) unresolved.add(key);
			else unresolved.delete(key);
		}
	}
	return {
		files: read,
		values,
		unresolved: [...unresolved]
	};
}
/**
* PowerShell profile candidates for the current user, in load order. Windows
* PowerShell 5.1 comes before PowerShell 7 so the newer host profile wins when
* both define the same key.
*/
function powershellProfileFiles(home = homedir(), env = process.env, joinPath = join) {
	const documents = [joinPath(home, "Documents")];
	if (env.OneDrive) documents.push(joinPath(env.OneDrive, "Documents"));
	if (env.USERPROFILE && env.USERPROFILE.toLowerCase() !== home.toLowerCase()) documents.push(joinPath(env.USERPROFILE, "Documents"));
	const files = [];
	for (const base of documents) for (const folder of ["WindowsPowerShell", "PowerShell"]) for (const name of ["profile.ps1", "Microsoft.PowerShell_profile.ps1"]) {
		const file = joinPath(base, folder, name);
		if (!files.includes(file)) files.push(file);
	}
	return files;
}
const PS_ENV_LINE = /^\$env:([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+?)\s*$/u;
const PS_SET_ITEM_LINE = /^Set-Item\s+-Path\s+['"]?Env:([A-Za-z_][A-Za-z0-9_]*)['"]?\s+-Value\s+(.+?)\s*$/iu;
function parsePowerShellWord(raw) {
	const text = raw.trim();
	if (!text) return void 0;
	const head = text[0];
	if (head === "'") {
		let out = "";
		let index = 1;
		while (index < text.length) {
			const char = text[index];
			if (char === "'") {
				if (text[index + 1] === "'") {
					out += "'";
					index += 2;
					continue;
				}
				const rest = text.slice(index + 1).trim();
				if (rest && !rest.startsWith("#")) return void 0;
				return {
					value: out,
					unresolved: false
				};
			}
			out += char;
			index += 1;
		}
		return;
	}
	if (head === "\"") {
		let out = "";
		let index = 1;
		let unresolved = false;
		while (index < text.length) {
			const char = text[index];
			if (char === "\"") {
				if (text[index + 1] === "\"") {
					out += "\"";
					index += 2;
					continue;
				}
				const rest = text.slice(index + 1).trim();
				if (rest && !rest.startsWith("#")) return void 0;
				return {
					value: out,
					unresolved
				};
			}
			if (char === "`" && index + 1 < text.length) {
				out += text[index + 1];
				index += 2;
				continue;
			}
			if (char === "$") unresolved = true;
			out += char;
			index += 1;
		}
		return;
	}
	const comment = text.search(/\s#/u);
	const value = (comment === -1 ? text : text.slice(0, comment)).trim();
	if (!value) return void 0;
	return {
		value,
		unresolved: /[$`(;|]/u.test(value)
	};
}
/**
* Parse unconditional column-zero PowerShell environment assignments:
* `$env:NAME = 'literal'` and `Set-Item -Path Env:NAME -Value 'literal'`.
* Double-quoted values with `$` expansion stay verbatim and are marked
* unresolved, matching the POSIX reader's contract.
*/
function parsePowerShellProfile(text) {
	const values = {};
	const unresolved = [];
	for (const line of text.replace(/^\uFEFF/u, "").split(/\r?\n/u)) {
		if (!line || /^[\s#]/u.test(line)) continue;
		const match = PS_ENV_LINE.exec(line) ?? PS_SET_ITEM_LINE.exec(line);
		if (!match?.[1] || match[2] === void 0) continue;
		const parsed = parsePowerShellWord(match[2]);
		if (!parsed || parsed.value === "") continue;
		const key = match[1];
		values[key] = parsed.value;
		if (parsed.unresolved) {
			if (!unresolved.includes(key)) unresolved.push(key);
		} else {
			const index = unresolved.indexOf(key);
			if (index !== -1) unresolved.splice(index, 1);
		}
	}
	return {
		values,
		unresolved
	};
}
/**
* Read the Windows terminal environment statically: Git Bash rc files first,
* then Windows PowerShell 5.1 and PowerShell 7 profiles (PowerShell 7 last).
*/
async function readWindowsShellProfiles(home = homedir(), env = process.env) {
	const values = {};
	const unresolved = /* @__PURE__ */ new Set();
	const files = [];
	const apply = (parsed) => {
		for (const [key, value] of Object.entries(parsed.values)) {
			values[key] = value;
			if (parsed.unresolved.includes(key)) unresolved.add(key);
			else unresolved.delete(key);
		}
	};
	const bash = await readShellProfiles(shellProfileFiles(home));
	files.push(...bash.files);
	apply(bash);
	for (const file of powershellProfileFiles(home, env)) {
		let text;
		try {
			text = await readFile(file, "utf8");
		} catch {
			continue;
		}
		files.push(file);
		const parsed = parsePowerShellProfile(text);
		apply(parsed);
		for (const key of parsed.unresolved) unresolved.add(key);
	}
	return {
		files,
		values,
		unresolved: [...unresolved]
	};
}
// src/domains.ts
/**
* Read-only inventory of the environment domains around the plugin: the DSH
* process, the Windows registry (user, machine and session volatile), the POSIX
* profile block and the shell rc files a user actually sources.
* @module dsh-env-system/domains
*/
/** Every domain a read may cover. */
const OS_DOMAINS = [
	"process",
	"user",
	"sys",
	"volatile",
	"shell"
];
function messageOf$4(error) {
	return error instanceof Error ? error.message : String(error);
}
function processValues(env) {
	const values = {};
	for (const [key, value] of Object.entries(env)) if (typeof value === "string") values[key] = value;
	return values;
}
async function readWindowsDomain(id, deps) {
	const writable = id === "user" ? true : id === "sys" ? deps.machineWritable === true && deps.elevated === true : false;
	try {
		return {
			id,
			available: true,
			writable,
			values: await deps.readRegistry(id),
			source: REGISTRY_PATHS[id]
		};
	} catch (error) {
		return {
			id,
			available: false,
			reason: messageOf$4(error),
			writable: false,
			values: {}
		};
	}
}
/**
* Read the requested domains. A domain that cannot be read reports why instead
* of failing the whole inventory, so a panel can still show the others.
*/
async function readOsDomains(ids = OS_DOMAINS, deps = {}) {
	const windows = (deps.platform ?? process.platform) === "win32";
	const readRegistry = deps.readRegistry ?? readWindows;
	const readProfile = deps.readProfile ?? readPosixProfiles;
	const readShell = deps.readShell ?? (windows ? readWindowsShellProfiles : readShellProfiles);
	const ready = {
		...deps,
		readRegistry
	};
	const out = [];
	for (const id of new Set(ids)) {
		if (id === "process") {
			out.push({
				id,
				available: true,
				writable: false,
				values: processValues(deps.processEnv ?? process.env),
				source: "DSH 进程环境"
			});
			continue;
		}
		if (id === "shell") {
			try {
				let shell;
				let source;
				if (deps.sampleShell) try {
					shell = await deps.sampleShell();
					source = shell.files.length > 0 ? `实时采样 ${shell.files.join(", ")}` : "实时采样未返回文件";
				} catch (sampleError) {
					shell = await readShell();
					source = `实时采样失败，回退配置文件：${messageOf$4(sampleError)}`;
				}
				else {
					shell = await readShell();
					const empty = windows ? "未找到 PowerShell 或 shell 配置文件" : "未找到 shell 配置文件";
					source = shell.files.join(", ") || empty;
				}
				out.push({
					id,
					available: true,
					writable: false,
					values: shell.values,
					unresolved: shell.unresolved,
					source
				});
			} catch (error) {
				out.push({
					id,
					available: false,
					reason: messageOf$4(error),
					writable: false,
					values: {}
				});
			}
			continue;
		}
		if (id === "volatile") {
			if (!windows) {
				out.push({
					id,
					available: false,
					reason: "会话易变环境只有 Windows 提供",
					writable: false,
					values: {}
				});
				continue;
			}
			out.push(await readWindowsDomain("volatile", ready));
			continue;
		}
		if (id === "sys") {
			if (!windows) {
				out.push({
					id,
					available: false,
					reason: "该平台没有机器级环境作用域；用户值在 shell 配置中",
					writable: false,
					values: {}
				});
				continue;
			}
			out.push(await readWindowsDomain("sys", ready));
			continue;
		}
		if (windows) {
			out.push(await readWindowsDomain("user", ready));
			continue;
		}
		try {
			const values = await readProfile();
			out.push({
				id,
				available: true,
				writable: true,
				values,
				source: "~/.profile 与已有 shell rc 受管块"
			});
		} catch (error) {
			out.push({
				id,
				available: false,
				reason: messageOf$4(error),
				writable: false,
				values: {}
			});
		}
	}
	return out;
}
/** Merge precedence: machine first, process last, so the closest wins. */
const OS_MERGE_ORDER = [
	"sys",
	"user",
	"volatile",
	"shell",
	"process"
];
/**
* Merge domains into the view a child process would see. Domains are ordered by
* the platform's real precedence (`sys → user → volatile → shell → process`),
* so a caller that passes them in registry order cannot let the machine value
* shadow the user value. Later domains win and PATH-like values are left
* verbatim; callers that need expansion use `expandPathValue` from the runtime
* package.
*
* On Windows variable names are case-insensitive: when a later domain carries
* `PATH` while an earlier one stored `Path`, the earlier spelling is removed
* instead of surviving as a second key that exact-match lookups could read
* back as the effective value.
*/
function mergeDomains(domains, windows = process.platform === "win32") {
	const merged = {};
	const spellings = /* @__PURE__ */ new Map();
	const ordered = [...domains].sort((left, right) => OS_MERGE_ORDER.indexOf(left.id) - OS_MERGE_ORDER.indexOf(right.id));
	for (const domain of ordered) {
		if (!domain.available) continue;
		if (!windows) {
			Object.assign(merged, domain.values);
			continue;
		}
		const current = /* @__PURE__ */ new Map();
		for (const key of Object.keys(domain.values)) {
			const id = key.toUpperCase();
			const list = current.get(id) ?? [];
			list.push(key);
			current.set(id, list);
		}
		for (const [id, keys] of current) {
			for (const previous of spellings.get(id) ?? []) if (!keys.includes(previous)) delete merged[previous];
			spellings.set(id, keys);
		}
		Object.assign(merged, domain.values);
	}
	return merged;
}
// src/inventory.ts
/**
* Process-local inventory cache around the read-only OS environment domains.
*
* A panel can open long after plugin activation, but the first paint must not
* pay for three registry queries or a shell-profile read. The cache warms in the
* background, serves a stale snapshot while one refresh is in flight, and keeps
* only one reader per domain set so repeated route calls cannot stampede the OS.
*
* Values stay in memory only. The status projection deliberately exposes counts
* and reasons, never values: the OS panel still goes through `env_os` for the
* masked rows.
*/
const DEFAULT_CACHE_MS = 3e4;
/** A failed scan is not repeated on every status poll; the panel retries later. */
const DEFAULT_RETRY_MS = 3e3;
function messageOf$3(error) {
	return error instanceof Error ? error.message : String(error);
}
function iso(value) {
	return new Date(value).toISOString();
}
/** Keep a stable request order and reject duplicates while preserving caller order. */
function normalizeDomains(ids, fallback) {
	const requested = ids && ids.length > 0 ? ids : fallback;
	const out = [];
	for (const id of requested) {
		if (!OS_DOMAINS.includes(id) || out.includes(id)) continue;
		out.push(id);
	}
	return out;
}
/** Cache key is order-insensitive; the read still preserves caller order. */
function cacheKey(domains) {
	return [...domains].sort().join("|");
}
function summarize(domains) {
	return domains.map((domain) => ({
		id: domain.id,
		available: domain.available,
		writable: domain.writable,
		count: Object.keys(domain.values).length,
		...domain.source ? { source: domain.source } : {},
		...domain.reason ? { reason: domain.reason } : {},
		...domain.unresolved && domain.unresolved.length > 0 ? { unresolved: domain.unresolved.length } : {}
	}));
}
function stateOf(domains) {
	if (domains.length === 0) return "error";
	const available = domains.filter((domain) => domain.available).length;
	if (available === 0) return "error";
	return available === domains.length ? "ready" : "degraded";
}
/**
* Single-flight, stale-while-revalidate cache for OS domain reads.
*
* `get()` never rejects for a reader failure: it returns an error projection so
* the panel can show the degraded state and keep its other tabs usable.
*/
var OsInventoryCache = class {
	entries = /* @__PURE__ */ new Map();
	inflight = /* @__PURE__ */ new Map();
	starts = /* @__PURE__ */ new Map();
	failures = /* @__PURE__ */ new Map();
	deps;
	cacheMsSource;
	retryMs;
	revision = 0;
	disposed = false;
	constructor(deps) {
		this.deps = deps;
		this.cacheMsSource = deps.cacheMs;
		this.retryMs = typeof deps.retryMs === "number" && Number.isFinite(deps.retryMs) ? Math.max(0, Math.trunc(deps.retryMs)) : DEFAULT_RETRY_MS;
	}
	/** Current cache lifetime, resolved on every read for volatile config. */
	cacheMs() {
		const value = typeof this.cacheMsSource === "function" ? this.cacheMsSource() : this.cacheMsSource;
		return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : DEFAULT_CACHE_MS;
	}
	/** Last known status without starting a read. */
	status(ids) {
		const list = this.resolve(ids);
		const key = cacheKey(list);
		const entry = this.entries.get(key);
		if (entry) {
			const ageMs = Math.max(0, this.now() - entry.capturedAt);
			const cacheMs = this.cacheMs();
			const stale = entry.invalidated || cacheMs === 0 || ageMs > cacheMs;
			return this.project(entry, stale, this.inflight.has(key));
		}
		const failure = this.failures.get(key);
		if (failure) {
			if (this.inflight.has(key)) return this.emptyScan(list, "scanning", "request", this.starts.get(key), true);
			const scan = this.emptyScan(list, "error", failure.trigger, failure.startedAt, false);
			scan.finishedAt = iso(failure.capturedAt);
			scan.durationMs = failure.durationMs;
			scan.error = failure.error;
			scan.stale = this.failureReady(key);
			return scan;
		}
		const startedAt = this.starts.get(key);
		return this.emptyScan(list, startedAt === void 0 ? "idle" : "scanning", startedAt === void 0 ? "request" : "request", startedAt, this.inflight.has(key));
	}
	/** Read a set, reusing a fresh snapshot when possible. */
	async get(ids, options = {}) {
		const list = this.resolve(ids);
		const key = cacheKey(list);
		const entry = this.entries.get(key);
		const cacheMs = this.cacheMs();
		const fresh = entry !== void 0 && !entry.invalidated && cacheMs > 0 && this.now() - entry.capturedAt <= cacheMs;
		if (entry && fresh && options.force !== true) return {
			domains: entry.domains,
			scan: this.project(entry, false, false)
		};
		if (entry && !entry.invalidated && cacheMs > 0 && options.force !== true) {
			this.background(list, key, options.trigger ?? "request");
			return {
				domains: entry.domains,
				scan: this.project(entry, true, true)
			};
		}
		return this.run(list, key, options.trigger ?? (options.force === true ? "refresh" : "request"));
	}
	/** Force one read and wait for it. */
	refresh(ids, trigger = "refresh") {
		const list = this.resolve(ids);
		return this.run(list, cacheKey(list), trigger);
	}
	/**
	* Drop cached values after a write. The next caller performs a fresh read;
	* an in-flight scan is detached so its pre-write result cannot be published.
	*/
	invalidate() {
		for (const entry of this.entries.values()) entry.invalidated = true;
		this.entries.clear();
		this.inflight.clear();
		this.starts.clear();
		this.failures.clear();
	}
	/** Stop publishing results from scans still running at plugin teardown. */
	dispose() {
		this.disposed = true;
		this.entries.clear();
		this.inflight.clear();
		this.starts.clear();
		this.failures.clear();
	}
	/** Whether a failed scan may be retried now (outside the backoff window). */
	failureReady(key) {
		const failure = this.failures.get(key);
		if (!failure) return false;
		return this.now() - failure.capturedAt >= this.retryMs;
	}
	now() {
		return this.deps.now?.() ?? Date.now();
	}
	resolve(ids) {
		return normalizeDomains(ids, this.deps.defaultDomains());
	}
	background(list, key, trigger) {
		if (this.disposed || this.inflight.has(key)) return;
		this.run(list, key, trigger).catch(() => void 0);
	}
	run(list, key, trigger) {
		if (this.disposed) return Promise.resolve(this.fatal(list, "inventory disposed"));
		const current = this.inflight.get(key);
		if (current) return current;
		const startedAt = this.now();
		this.starts.set(key, startedAt);
		let promise;
		promise = (async () => {
			let domains = [];
			let error;
			try {
				domains = await this.deps.read(list);
			} catch (reason) {
				error = messageOf$3(reason);
			}
			const capturedAt = this.now();
			const durationMs = Math.max(0, capturedAt - startedAt);
			const attached = this.inflight.get(key) === promise;
			if (error || domains.length === 0) {
				const detail = error ?? "no OS domains were read";
				if (this.disposed || !attached) return this.fatal(list, detail, startedAt, capturedAt, durationMs, trigger);
				this.entries.delete(key);
				this.failures.set(key, {
					startedAt,
					capturedAt,
					durationMs,
					trigger,
					error: detail
				});
				return this.fatal(list, detail, startedAt, capturedAt, durationMs, trigger);
			}
			if (this.disposed || !attached) {
				const scan = this.project({
					domains,
					startedAt,
					capturedAt,
					durationMs,
					trigger,
					revision: this.revision,
					invalidated: true
				}, true, false);
				return {
					domains,
					scan
				};
			}
			this.revision += 1;
			this.failures.delete(key);
			const entry = {
				domains,
				startedAt,
				capturedAt,
				durationMs,
				trigger,
				revision: this.revision,
				invalidated: false
			};
			this.entries.set(key, entry);
			return {
				domains,
				scan: this.project(entry, false, false)
			};
		})();
		this.inflight.set(key, promise);
		promise.then(() => {
			if (this.inflight.get(key) === promise) {
				this.inflight.delete(key);
				this.starts.delete(key);
			}
		}, () => {
			if (this.inflight.get(key) === promise) {
				this.inflight.delete(key);
				this.starts.delete(key);
			}
		});
		return promise;
	}
	project(entry, stale, refreshing) {
		const domains = summarize(entry.domains);
		const available = domains.filter((domain) => domain.available).length;
		return {
			state: stateOf(entry.domains),
			trigger: entry.trigger,
			startedAt: iso(entry.startedAt),
			finishedAt: iso(entry.capturedAt),
			durationMs: entry.durationMs,
			ageMs: Math.max(0, this.now() - entry.capturedAt),
			stale,
			refreshing,
			revision: entry.revision,
			cacheMs: this.cacheMs(),
			domains,
			available,
			unavailable: domains.length - available,
			total: domains.length,
			entries: domains.filter((domain) => domain.available).reduce((total, domain) => total + domain.count, 0)
		};
	}
	emptyScan(list, state, trigger, startedAt, refreshing = false) {
		return {
			state,
			trigger,
			...startedAt !== void 0 ? { startedAt: iso(startedAt) } : {},
			stale: true,
			refreshing,
			revision: this.revision,
			cacheMs: this.cacheMs(),
			domains: list.map((id) => ({
				id,
				available: false,
				writable: false,
				count: 0,
				reason: state === "idle" ? "尚未扫描" : state === "scanning" ? "正在扫描" : "扫描失败"
			})),
			available: 0,
			unavailable: list.length,
			total: list.length,
			entries: 0
		};
	}
	fatal(list, error, startedAt, capturedAt, durationMs, trigger = "request") {
		const scan = this.emptyScan(list, "error", trigger, startedAt, false);
		scan.error = error;
		if (capturedAt !== void 0) scan.finishedAt = iso(capturedAt);
		if (durationMs !== void 0) scan.durationMs = durationMs;
		scan.revision = this.revision;
		return {
			domains: [],
			scan
		};
	}
};
// src/system-service-base.ts
var SystemServiceBase = class extends Service {
	config;
	deps;
	hostEnv;
	readOtherScope;
	statPath;
	explicitDataDir;
	lockOptions;
	elevationDeps;
	ownerContext;
	inventoryCache;
	terminalReader;
	sampleRunner;
	constructor(ctx, config, deps = {}, elevationDeps = {}) {
		super(ctx, "envSystem");
		const host = this;
		this.ownerContext = ctx;
		this.config = liveConfig(config);
		this.terminalReader = deps.readTerminal;
		this.sampleRunner = deps.runShellSample;
		this.statPath = deps.statPath;
		this.explicitDataDir = deps.dataDir;
		this.lockOptions = deps.lockOptions;
		this.hostEnv = deps.hostEnv === false || deps.hostEnv === void 0 ? void 0 : deps.hostEnv;
		const platform = deps.platform ?? process.platform;
		const realWindowsAdapters = deps.readWindows === void 0;
		this.readOtherScope = deps.readOtherScope ?? (realWindowsAdapters && platform === "win32" ? (scope) => host.read(scope) : void 0);
		this.deps = {
			platform,
			readWindows: deps.readWindows ?? readWindows,
			writeWindows: deps.writeWindows ?? writeWindows,
			readPosix: deps.readPosix ?? readPosixProfiles,
			writePosix: deps.writePosix ?? writePosixProfiles,
			...deps.readShell ? { readShell: deps.readShell } : {},
			isElevated: deps.isElevated ?? isElevatedWindows
		};
		this.elevationDeps = {
			env: elevationDeps.env ?? process.env,
			execPath: elevationDeps.execPath ?? process.execPath,
			versions: elevationDeps.versions ?? process.versions,
			ipc: elevationDeps.ipc ?? typeof process.send === "function",
			exists: elevationDeps.exists
		};
		this.inventoryCache = new OsInventoryCache({
			read: (ids) => host.readDomains(ids),
			defaultDomains: () => host.capabilities().reads,
			cacheMs: () => this.config.inventoryCacheMs
		});
	}
};
// src/system-service-facade.ts
const SYSTEM_SERVICE_DELEGATES = {
	lifecycle: [
		["start", "start"],
		["elevation", "elevation"],
		["isElevated", "isElevated"],
		["capabilities", "capabilities"],
		["dataDir", "dataDir"],
		["machineAllowed", "machineAllowed"],
		["invalidate", "invalidate"],
		["childEnv", "childEnv"],
		["osSnapshots", "osSnapshots"]
	],
	read: [
		["read", "read"],
		["domains", "domains"],
		["inventory", "inventory"],
		["scanStatus", "scanStatus"],
		["readDomains", "readDomains"],
		["terminalInfo", "terminalInfo"],
		["sampleTerminal", "sampleTerminal"],
		["configureSampling", "configureSampling"]
	],
	write: [
		["write", "write"],
		["writeReport", "writeReport"],
		["restoreOsSnapshot", "restoreOsSnapshot"],
		["reconcileHostPath", "reconcileHostPath"],
		["otherScopeValues", "otherScopeValues"],
		["syncLivePathAfterWrite", "syncLivePathAfterWrite"],
		["commitWithRollback", "commitWithRollback"],
		["writeRaw", "writeRaw"]
	],
	safety: [["safetyReport", "safetyReport"]]
};
// src/elevation.ts
/**
* Executable names that belong to generic runtimes rather than a stable
* desktop application. Waiting for every `electron.exe` or `node.exe` to exit
* would be ambiguous, so those hosts keep the manual path.
*/
const GENERIC_PROCESS_NAMES = /* @__PURE__ */ new Set([
	"electron",
	"node",
	"node64",
	"powershell",
	"pwsh",
	"cmd",
	"bash",
	"sh",
	"java",
	"python",
	"python3"
]);
function fileExists(path, exists) {
	try {
		return exists(path);
	} catch {
		return false;
	}
}
function pathFlavor(platform) {
	return platform === "win32" ? win32 : posix;
}
function processNameOf(appPath, platform) {
	const name = pathFlavor(platform).basename(appPath);
	return name.toLowerCase().endsWith(".exe") ? name.slice(0, -4) : name;
}
function absoluteFor(value, platform) {
	return pathFlavor(platform).isAbsolute(value);
}
/**
* The desktop boot passes `DSH_DESKTOP_NODE_EXECUTABLE` to its Node-mode
* child when a shell launcher is configured; the primary DSH child is spawned
* without it, but it is attached to the main process over an IPC channel and
* exposes `process.send`. A plain `dsh.cmd` launch reuses the same Electron
* executable **without** IPC, so `ipc` is what separates a desktop host from
* a CLI session running through the desktop's Node runtime.
*/
function desktopExecutable(input) {
	if (input.platform !== "win32") return void 0;
	const marker = input.env?.DSH_DESKTOP_NODE_EXECUTABLE?.trim();
	if (marker && absoluteFor(marker, input.platform)) return marker;
	if (input.versions?.electron && input.execPath && absoluteFor(input.execPath, input.platform) && input.ipc === true) return input.execPath;
}
function psQuote(value) {
	return `'${value.replace(/'/g, "''")}'`;
}
/** Describe the host without side effects. */
function describeElevation(input) {
	const exists = input.exists ?? existsSync;
	const appPath = desktopExecutable(input);
	const base = {
		platform: input.platform,
		mode: appPath ? "desktop" : input.platform === "win32" ? "cli" : "unsupported",
		elevated: input.elevated,
		canRelaunch: false
	};
	if (!appPath) {
		base.reason = input.platform === "win32" ? "not-desktop" : "not-windows";
		return base;
	}
	base.appPath = appPath;
	base.processName = processNameOf(appPath, input.platform);
	if (input.elevated) {
		base.reason = "already-elevated";
		return base;
	}
	if (!fileExists(appPath, exists)) {
		base.reason = "missing-executable";
		return base;
	}
	if (GENERIC_PROCESS_NAMES.has(base.processName?.toLowerCase() ?? "")) {
		base.reason = "generic-process";
		return base;
	}
	base.canRelaunch = true;
	base.command = `Start-Process -FilePath ${psQuote(appPath)} -Verb RunAs`;
	return base;
}
// src/system-service-lifecycle.ts
var system_service_lifecycle_exports = /* @__PURE__ */ __exportAll({
	capabilities: () => capabilities,
	childEnv: () => childEnv,
	dataDir: () => dataDir,
	elevation: () => elevation,
	invalidate: () => invalidate,
	isElevated: () => isElevated,
	machineAllowed: () => machineAllowed,
	osSnapshots: () => osSnapshots,
	start: () => start
});
/**
* Kick the deferred startup scan and return a disposer. The timer is
* intentionally short but asynchronous: service registration must finish
* before the first registry query, and an unref'd timer cannot hold the host
* process open during shutdown.
*/
function start(host) {
	const cleanup = () => {
		host.inventoryCache.dispose();
	};
	if (host.config.inventoryWarmup === false) return cleanup;
	let disposed = false;
	const timer = setTimeout(() => {
		if (disposed) return;
		host.inventory(void 0, { trigger: "startup" }).catch(() => void 0);
	}, 50);
	timer.unref?.();
	return () => {
		disposed = true;
		clearTimeout(timer);
		cleanup();
	};
}
/**
* Values-free description of the host's elevation state. Desktop hosts get
* an exact executable path and a manual PowerShell relaunch command; CLI
* and non-Windows hosts keep the generic manual guidance.
*/
async function elevation(host) {
	const elevated = await host.isElevated();
	return describeElevation({
		platform: host.deps.platform,
		elevated,
		env: host.elevationDeps.env,
		execPath: host.elevationDeps.execPath,
		versions: host.elevationDeps.versions,
		ipc: host.elevationDeps.ipc,
		exists: host.elevationDeps.exists
	});
}
/** Whether this process has the OS privilege needed for machine writes. */
async function isElevated(host) {
	if (host.deps.platform !== "win32") return typeof process.getuid === "function" && process.getuid() === 0;
	return host.deps.isElevated();
}
/** Platform and supported scopes. */
function capabilities(host) {
	const windows = host.deps.platform === "win32";
	return {
		platform: host.deps.platform,
		reads: windows ? [
			"user",
			"sys",
			"volatile",
			"shell"
		] : ["user", "shell"],
		writes: windows ? host.machineAllowed() ? ["user", "sys"] : ["user"] : ["user"]
	};
}
/**
* Directory that owns pre-write snapshots (R1) and scope locks (R3).
* Prefers an injected deps value (hermetic tests), then the core service's
* `dataDir`. Uses the owner context because Cordis rebinds `this.ctx` to
* the caller when the service is invoked through another plugin.
*/
function dataDir(host) {
	if (host.explicitDataDir !== void 0) return host.explicitDataDir;
	const core = host.ownerContext.get?.("envCore");
	return typeof core?.dataDir === "string" && core.dataDir.length > 0 ? core.dataDir : void 0;
}
/**
* The registry is writable only when a human enabled the session-only panel
* opt-in on the core service. The provider never turns this on by itself;
* the legacy `allowSystemWrite` config key is accepted but ignored.
*/
function machineAllowed(host) {
	return (host.ctx.get?.("envCore"))?.machineWriteAllowed?.() === true;
}
/** Drop cached OS values after a write or a cross-process change. */
function invalidate(host) {
	host.inventoryCache.invalidate();
}
/** Sanitized copy of the current process environment. */
function childEnv(host) {
	return host.config.sanitizeEnv ? sanitizeEnv() : { ...process.env };
}
/** Values-free metadata of retained OS snapshots (optionally one scope). */
async function osSnapshots(host, scope) {
	const dataDir = host.dataDir();
	if (dataDir === void 0) return [];
	return listOsSnapshots(dataDir, scope);
}
// src/shell-sample.ts
/**
* Opt-in shell sampling: resolve the environment a shell would actually
* produce by running a fixed command, without taking any user-supplied input.
*
* Safety boundaries:
* - POSIX shells and Windows PowerShell 7 / Windows PowerShell 5.1 only.
* - The binary is picked from a fixed allowlist, never from `PATH`.
* - The command is a module constant; callers cannot pass arguments.
* - The child gets a minimal environment (no plugin secrets) and a 2 s timeout.
* - `clean` (default) skips rc/profile files; `login` must be explicitly selected.
* - Output is capped at 256 KiB and parsed as NUL-separated `KEY=VALUE` pairs.
* - Sampling is off by default and only runs when the host explicitly enables it.
* @module dsh-env-system/shell-sample
*/
/** Constant POSIX command; no caller input reaches the shell. */
const SHELL_SAMPLE_COMMAND = "env -0";
/** Constant PowerShell command emitting the same NUL-separated pair format. */
const POWERSHELL_SAMPLE_COMMAND = "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; foreach ($e in [Environment]::GetEnvironmentVariables().GetEnumerator()) { [Console]::Out.Write([string]$e.Key + '=' + [string]$e.Value + [char]0) }";
/** Absolute POSIX candidates, tried in order; `PATH` is never consulted. */
const SHELL_SAMPLE_CANDIDATES = [
	"/bin/bash",
	"/usr/bin/bash",
	"/bin/zsh",
	"/usr/bin/zsh",
	"/usr/bin/fish",
	"/bin/fish",
	"/bin/sh",
	"/usr/bin/sh",
	"/bin/dash",
	"/usr/bin/dash"
];
/** Absolute Windows PowerShell candidates, tried in order; `PATH` is not read. */
function windowsShellSampleCandidates(env = process.env) {
	const programFiles = env.ProgramFiles || "C:\\Program Files";
	const programFilesX86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
	const systemRoot = env.SystemRoot || env.WINDIR || "C:\\Windows";
	return [
		win32.join(programFiles, "PowerShell", "7", "pwsh.exe"),
		win32.join(programFiles, "PowerShell", "7-preview", "pwsh.exe"),
		win32.join(programFilesX86, "PowerShell", "7", "pwsh.exe"),
		win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	];
}
/** Defaults chosen to bound a runaway rc file. */
const SHELL_SAMPLE_DEFAULTS = {
	timeoutMs: 2e3,
	maxBytes: 262144,
	maxEntries: 4096,
	/** `clean` avoids executing `.bashrc`/`.zshrc` by default. */
	mode: "clean"
};
const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/u;
function messageOf$2(error) {
	return error instanceof Error ? error.message : String(error);
}
function isPowerShell(shell) {
	const name = shell.split(/[\\/]/u).pop()?.toLowerCase() ?? "";
	return name.includes("powershell") || name.startsWith("pwsh");
}
async function defaultResolveShell(platform) {
	const windows = platform === "win32";
	const candidates = windows ? windowsShellSampleCandidates() : SHELL_SAMPLE_CANDIDATES;
	for (const file of candidates) try {
		await access(file, windows ? constants.F_OK : constants.X_OK);
		return file;
	} catch {}
}
/** Fixed argument lists; no caller-provided shell code can enter. */
function shellSampleArgs(shell, mode = SHELL_SAMPLE_DEFAULTS.mode) {
	if (isPowerShell(shell)) return mode === "clean" ? [
		"-NoLogo",
		"-NoProfile",
		"-NonInteractive",
		"-Command",
		POWERSHELL_SAMPLE_COMMAND
	] : [
		"-NoLogo",
		"-NonInteractive",
		"-Command",
		POWERSHELL_SAMPLE_COMMAND
	];
	const name = shell.split(/[\\/]/u).pop()?.toLowerCase() ?? "";
	if (name.includes("fish")) return mode === "clean" ? [
		"--no-config",
		"-c",
		SHELL_SAMPLE_COMMAND
	] : [
		"-l",
		"-c",
		SHELL_SAMPLE_COMMAND
	];
	if (name.includes("zsh")) return mode === "clean" ? [
		"-f",
		"-c",
		SHELL_SAMPLE_COMMAND
	] : ["-lc", SHELL_SAMPLE_COMMAND];
	if (name.includes("bash") && mode === "clean") return [
		"--noprofile",
		"--norc",
		"-c",
		SHELL_SAMPLE_COMMAND
	];
	return mode === "clean" ? ["-c", SHELL_SAMPLE_COMMAND] : ["-lc", SHELL_SAMPLE_COMMAND];
}
/** Execute one command with the bounded options; exported for a smoke test. */
function runShellCommand(file, args, options) {
	return new Promise((resolve, reject) => {
		execFile(file, [...args], {
			timeout: options.timeout,
			maxBuffer: options.maxBuffer,
			env: options.env,
			windowsHide: true,
			encoding: "utf8"
		}, (error, stdout) => {
			if (error) reject(error);
			else resolve({ stdout });
		});
	});
}
/** Parse NUL-separated output; malformed entries are skipped, not guessed. */
function parseShellSample(stdout, maxEntries = SHELL_SAMPLE_DEFAULTS.maxEntries) {
	const values = {};
	let count = 0;
	for (const entry of stdout.replace(/^\uFEFF/u, "").split("\0")) {
		if (!entry) continue;
		const separator = entry.indexOf("=");
		if (separator <= 0) continue;
		const key = entry.slice(0, separator);
		if (!KEY.test(key)) continue;
		if (count >= maxEntries) return {
			values,
			truncated: true
		};
		values[key] = entry.slice(separator + 1);
		count += 1;
	}
	return {
		values,
		truncated: false
	};
}
/** Minimal child environment: no plugin secrets, reproducible output. */
function shellSampleChildEnv(platform, shell, env = process.env) {
	if (platform === "win32" && isPowerShell(shell)) {
		const systemRoot = env.SystemRoot ?? env.WINDIR ?? "C:\\Windows";
		const userProfile = env.USERPROFILE ?? env.HOME ?? "C:\\";
		const temp = env.TEMP ?? `${systemRoot}\\Temp`;
		return {
			SystemRoot: systemRoot,
			WINDIR: systemRoot,
			SystemDrive: env.SystemDrive ?? "C:",
			ComSpec: env.ComSpec ?? `${systemRoot}\\System32\\cmd.exe`,
			USERPROFILE: userProfile,
			HOME: userProfile,
			TEMP: temp,
			TMP: env.TMP ?? temp,
			PATH: `${systemRoot}\\System32;${systemRoot}`,
			PATHEXT: ".COM;.EXE;.BAT;.CMD"
		};
	}
	return {
		HOME: env.HOME ?? "/",
		PATH: "/usr/local/bin:/usr/bin:/bin",
		TERM: "dumb",
		LANG: "C"
	};
}
/**
* Run the fixed sampling command. Throws `E_PROVIDER_FAILED` when the platform
* has no allowlisted shell, no candidate binary exists, or the command fails.
*/
async function sampleShellEnvironment(options = {}) {
	const platform = options.platform ?? process.platform;
	const shell = await (options.resolveShell ?? (() => defaultResolveShell(platform)))();
	if (!shell) {
		const candidates = platform === "win32" ? windowsShellSampleCandidates() : SHELL_SAMPLE_CANDIDATES;
		throw new EnvError(ErrorCode.providerFailed, `no allowlisted shell found (${candidates.join(", ")})`);
	}
	const run = options.run ?? runShellCommand;
	const mode = options.mode ?? SHELL_SAMPLE_DEFAULTS.mode;
	let stdout;
	try {
		({stdout} = await run(shell, shellSampleArgs(shell, mode), {
			timeout: options.timeoutMs ?? SHELL_SAMPLE_DEFAULTS.timeoutMs,
			maxBuffer: options.maxBytes ?? SHELL_SAMPLE_DEFAULTS.maxBytes,
			env: shellSampleChildEnv(platform, shell)
		}));
	} catch (error) {
		throw new EnvError(ErrorCode.providerFailed, `shell sampling failed: ${messageOf$2(error)}`);
	}
	return {
		shell,
		...parseShellSample(stdout, options.maxEntries)
	};
}
// src/terminal-shared.ts
function messageOf$1(error) {
	return error instanceof Error ? error.message : String(error);
}
async function defaultExists(file, platform) {
	try {
		await access(file, platform === "win32" ? constants.F_OK : constants.X_OK);
		return true;
	} catch {
		return false;
	}
}
function splitPathList(value, separator) {
	if (!value) return [];
	const seen = /* @__PURE__ */ new Set();
	const out = [];
	for (const raw of value.split(separator)) {
		const dir = raw.trim().replace(/^"(.*)"$/u, "$1").trim();
		if (!dir) continue;
		const key = dir.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(dir);
		if (out.length >= 64) break;
	}
	return out;
}
function normalizedPathKey(file, platform) {
	return platform === "win32" ? file.replace(/\//gu, "\\").toLowerCase() : file;
}
function sampleCapable(kind, platform) {
	if (platform === "win32") return kind === "pwsh" || kind === "windows-powershell";
	return kind === "bash" || kind === "zsh" || kind === "fish" || kind === "sh" || kind === "dash";
}
function shellInfo(kind, label, path, source, platform) {
	return {
		id: `${kind}:${normalizedPathKey(path, platform)}`,
		kind,
		label,
		path,
		source,
		sampleCapable: sampleCapable(kind, platform)
	};
}
// src/terminal-profiles.ts
const BLOCK_BEGIN = "# >>> dsh-env-general >>>";
const BLOCK_END = "# <<< dsh-env-general <<<";
const ASSIGNMENT_PATTERNS = [
	/^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=/u,
	/^\s*set\s+(?:-[A-Za-z]+\s+)+[A-Za-z_][A-Za-z0-9_]*\s+/u,
	/^\s*\$env:[A-Za-z_][A-Za-z0-9_]*\s*=/u,
	/^\s*Set-Item\s+-Path\s+['"]?Env:/iu
];
/** Count managed assignments without returning their values. */
function inspectManagedBlock(text) {
	const lines = text.replace(/\r\n?/gu, "\n").split("\n");
	let managed = false;
	let blocks = 0;
	let managedKeys = 0;
	for (let index = 0; index < lines.length;) {
		if (lines[index].trim() !== BLOCK_BEGIN) {
			index += 1;
			continue;
		}
		let end = -1;
		for (let probe = index + 1; probe < lines.length; probe += 1) if (lines[probe].trim() === BLOCK_END) {
			end = probe;
			break;
		}
		if (end < 0) {
			index += 1;
			continue;
		}
		managed = true;
		blocks += 1;
		for (const line of lines.slice(index + 1, end)) {
			if (!line.trim() || line.trim().startsWith("#")) continue;
			if (ASSIGNMENT_PATTERNS.some((pattern) => pattern.test(line))) managedKeys += 1;
		}
		index = end + 1;
	}
	return {
		managed: managed && blocks > 0,
		managedKeys
	};
}
function groupOfPosixFile(name) {
	if (name === ".profile") return "profile";
	if (name.endsWith(".fish")) return "fish";
	if (name.includes("zsh") || name.includes("zprofile")) return "zsh";
	return "bash";
}
function profileCandidates(platform, home, env) {
	const candidates = [];
	for (const row of POSIX_PROFILE_CANDIDATES) candidates.push({
		path: platform === "win32" ? win32.join(home, row.name) : posix.join(home, row.name),
		group: groupOfPosixFile(row.name),
		optional: platform === "win32" || row.name !== ".profile"
	});
	if (platform === "win32") for (const file of powershellProfileFiles(home, env, win32.join)) {
		const lower = file.toLowerCase();
		candidates.push({
			path: file,
			group: lower.includes("\\windowspowershell\\") ? "windows-powershell" : "powershell-7",
			optional: true
		});
	}
	return candidates;
}
/**
* Inspect startup files. Missing optional files are omitted; `.profile` on
* POSIX is kept as a not-yet-created row because it is the default write
* target. Values are never returned, only managed-block metadata.
*/
async function inspectTerminalProfiles(options = {}) {
	const platform = options.platform ?? process.platform;
	const env = options.env ?? process.env;
	const home = options.home ?? homedir();
	const exists = options.exists ?? ((file) => defaultExists(file, platform));
	const readText = options.readText ?? ((file) => readFile(file, "utf8"));
	const writable = platform !== "win32";
	const seen = /* @__PURE__ */ new Set();
	const out = [];
	for (const candidate of profileCandidates(platform, home, env)) {
		const key = normalizedPathKey(candidate.path, platform);
		if (seen.has(key)) continue;
		seen.add(key);
		if (!await exists(candidate.path)) {
			if (candidate.optional) continue;
			out.push({
				path: candidate.path,
				group: candidate.group,
				exists: false,
				readable: false,
				writable,
				managed: false,
				managedKeys: 0
			});
			continue;
		}
		try {
			const block = inspectManagedBlock(await readText(candidate.path));
			out.push({
				path: candidate.path,
				group: candidate.group,
				exists: true,
				readable: true,
				writable,
				managed: block.managed,
				managedKeys: block.managedKeys
			});
		} catch (error) {
			out.push({
				path: candidate.path,
				group: candidate.group,
				exists: true,
				readable: false,
				writable,
				managed: false,
				managedKeys: 0,
				reason: messageOf$1(error)
			});
		}
	}
	return out;
}
// src/terminal.ts
/**
* Read-only terminal inventory: which shells exist on this machine, which
* startup files carry the plugin's managed block, and what metadata the
* terminal page can show without executing any user-controlled command.
*
* Detection only checks a fixed list of absolute candidates and bounded PATH
* directories with `access`; nothing is spawned and no PATH entry is ever
* executed. Profile inspection reads text and returns metadata only (never
* variable values), so a secret accidentally assigned in an rc file cannot
* leak through the terminal report.
* @module dsh-env-system/terminal
*/
async function detectWindowsShells(env, home, exists) {
	const programFiles = env.ProgramFiles || "C:\\Program Files";
	const programFilesX86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
	const systemRoot = env.SystemRoot || env.WINDIR || "C:\\Windows";
	const localAppData = env.LOCALAPPDATA || win32.join(home, "AppData", "Local");
	const candidates = [
		{
			kind: "pwsh",
			label: "PowerShell 7",
			path: win32.join(programFiles, "PowerShell", "7", "pwsh.exe"),
			source: "known-path"
		},
		{
			kind: "pwsh",
			label: "PowerShell 7 (preview)",
			path: win32.join(programFiles, "PowerShell", "7-preview", "pwsh.exe"),
			source: "known-path"
		},
		{
			kind: "pwsh",
			label: "PowerShell 7",
			path: win32.join(programFilesX86, "PowerShell", "7", "pwsh.exe"),
			source: "known-path"
		},
		{
			kind: "windows-powershell",
			label: "Windows PowerShell 5.1",
			path: win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
			source: "known-path"
		},
		{
			kind: "git-bash",
			label: "Git Bash",
			path: win32.join(programFiles, "Git", "bin", "bash.exe"),
			source: "known-path"
		},
		{
			kind: "git-bash",
			label: "Git Bash",
			path: win32.join(programFiles, "Git", "usr", "bin", "bash.exe"),
			source: "known-path"
		},
		{
			kind: "git-bash",
			label: "Git Bash",
			path: win32.join(programFilesX86, "Git", "bin", "bash.exe"),
			source: "known-path"
		},
		{
			kind: "git-bash",
			label: "Git Bash",
			path: win32.join(localAppData, "Programs", "Git", "bin", "bash.exe"),
			source: "known-path"
		},
		{
			kind: "git-bash",
			label: "Git Bash",
			path: win32.join(localAppData, "Programs", "Git", "usr", "bin", "bash.exe"),
			source: "known-path"
		},
		{
			kind: "wsl",
			label: "WSL bash",
			path: win32.join(systemRoot, "System32", "bash.exe"),
			source: "known-path"
		},
		{
			kind: "cmd",
			label: "Command Prompt",
			path: env.ComSpec || win32.join(systemRoot, "System32", "cmd.exe"),
			source: "known-path"
		}
	];
	const pathDirs = splitPathList(env.PATH ?? env.Path, ";");
	for (const dir of pathDirs) {
		candidates.push({
			kind: "pwsh",
			label: "PowerShell 7",
			path: win32.join(dir, "pwsh.exe"),
			source: "path"
		}, {
			kind: "windows-powershell",
			label: "Windows PowerShell 5.1",
			path: win32.join(dir, "powershell.exe"),
			source: "path"
		});
		const bash = win32.join(dir, "bash.exe");
		if (/\\git\\/iu.test(bash)) candidates.push({
			kind: "git-bash",
			label: "Git Bash",
			path: bash,
			source: "path"
		});
		else if (/\\system32\\bash\.exe$/iu.test(bash)) candidates.push({
			kind: "wsl",
			label: "WSL bash",
			path: bash,
			source: "path"
		});
		let root;
		if (await exists(win32.join(dir, "git.exe"))) root = /\\cmd$/iu.test(dir) ? win32.dirname(dir) : dir;
		else if (await exists(win32.join(dir, "cmd", "git.exe"))) root = dir;
		if (root) candidates.push({
			kind: "git-bash",
			label: "Git Bash",
			path: win32.join(root, "bin", "bash.exe"),
			source: "path"
		}, {
			kind: "git-bash",
			label: "Git Bash",
			path: win32.join(root, "usr", "bin", "bash.exe"),
			source: "path"
		});
	}
	const seen = /* @__PURE__ */ new Set();
	const found = [];
	for (const candidate of candidates) {
		const key = normalizedPathKey(candidate.path, "win32");
		if (seen.has(key)) continue;
		seen.add(key);
		if (!await exists(candidate.path)) continue;
		found.push(shellInfo(candidate.kind, candidate.label, candidate.path, candidate.source, "win32"));
	}
	return found;
}
async function detectPosixShells(env, exists) {
	const known = [
		{
			kind: "bash",
			label: "Bash",
			candidates: ["/bin/bash", "/usr/bin/bash"]
		},
		{
			kind: "zsh",
			label: "Zsh",
			candidates: ["/bin/zsh", "/usr/bin/zsh"]
		},
		{
			kind: "fish",
			label: "fish",
			candidates: ["/usr/bin/fish", "/bin/fish"]
		},
		{
			kind: "sh",
			label: "sh",
			candidates: ["/bin/sh", "/usr/bin/sh"]
		},
		{
			kind: "dash",
			label: "dash",
			candidates: ["/bin/dash", "/usr/bin/dash"]
		}
	];
	const found = [];
	const seen = /* @__PURE__ */ new Set();
	for (const row of known) for (const file of row.candidates) {
		if (!await exists(file)) continue;
		const key = normalizedPathKey(file, "linux");
		if (seen.has(key)) break;
		seen.add(key);
		found.push(shellInfo(row.kind, row.label, file, "known-path", "linux"));
		break;
	}
	const login = env.SHELL;
	if (login && login.startsWith("/")) {
		const name = posix.basename(login).toLowerCase();
		const kind = known.find((row) => row.kind === name)?.kind;
		const key = normalizedPathKey(login, "linux");
		if (kind && !seen.has(key) && await exists(login)) {
			seen.add(key);
			found.push({
				...shellInfo(kind, `${known.find((row) => row.kind === kind).label} (login shell)`, login, "env-shell", "linux"),
				sampleCapable: known.some((row) => row.kind === kind && row.candidates.includes(login))
			});
		}
	}
	return found;
}
/**
* Detect local shells without executing them. Results are deterministic and
* deduplicated by normalized absolute path; missing known candidates are
* omitted so the panel lists only what exists.
*/
async function detectTerminalShells(options = {}) {
	const platform = options.platform ?? process.platform;
	const env = options.env ?? process.env;
	const home = options.home ?? homedir();
	const exists = options.exists ?? ((file) => defaultExists(file, platform));
	return platform === "win32" ? detectWindowsShells(env, home, exists) : detectPosixShells(env, exists);
}
/** Detect shells and inspect startup files in one pass. */
async function terminalInventory(options = {}) {
	const [shells, profiles] = await Promise.all([detectTerminalShells(options), inspectTerminalProfiles(options)]);
	return {
		shells,
		profiles
	};
}
/** Default sample shell candidates, mirroring the fixed sampler allowlist. */
function sampleShellCandidates(platform, env = process.env) {
	return platform === "win32" ? windowsShellSampleCandidates(env) : [...SHELL_SAMPLE_CANDIDATES];
}
/** True when the path separator-aware PATH string has at least one segment. */
function countPathSegments(value, windows) {
	return value.split(windows ? ";" : ":").map((part) => part.trim()).filter(Boolean).length;
}
// src/system-service-helpers.ts
function normalizeExtraUserDirs(configured, requested) {
	const roots = [];
	for (const source of [configured, requested]) {
		if (!Array.isArray(source)) continue;
		for (const value of source) {
			if (typeof value !== "string") continue;
			const trimmed = value.trim();
			if (!trimmed || trimmed.length > 4096) continue;
			if (!roots.includes(trimmed)) roots.push(trimmed);
			if (roots.length >= 32) return roots;
		}
	}
	return roots;
}
/**
* Invert a failed write against the pre-write snapshot. Keys that existed
* before are restored; keys introduced by the failed write are removed.
*/
function restoreChanges(changes, before, caseInsensitive = false) {
	const set = {};
	const unset = [];
	const find = (key) => {
		if (key in before) return key;
		if (!caseInsensitive) return void 0;
		return Object.keys(before).find((name) => name.toLowerCase() === key.toLowerCase());
	};
	for (const key of Object.keys(changes.set)) {
		const old = find(key);
		if (old !== void 0) set[old] = before[old];
		else unset.push(key);
	}
	for (const key of changes.unset) {
		const old = find(key);
		if (old !== void 0 && !(old in set)) set[old] = before[old];
	}
	return {
		set,
		unset
	};
}
function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}
// src/system-service-read.ts
var system_service_read_exports = /* @__PURE__ */ __exportAll({
	configureSampling: () => configureSampling,
	domains: () => domains,
	inventory: () => inventory,
	read: () => read,
	readDomains: () => readDomains,
	sampleTerminal: () => sampleTerminal,
	scanStatus: () => scanStatus,
	terminalInfo: () => terminalInfo
});
/** Read one OS scope. */
async function read(host, scope) {
	if (host.deps.platform === "win32") return host.deps.readWindows(scope);
	if (scope === "sys") throw new EnvError(ErrorCode.scopeNotWritable, "system scope is not supported on this platform");
	return host.deps.readPosix();
}
/**
* Read the surrounding environment domains without writing anything. Each
* row reports availability separately so one unreadable domain (an unelevated
* machine store, a missing profile) never hides the others. Public callers go
* through the inventory cache so a startup warm-up and a panel open share one
* scan; `readDomains` is the uncached primitive used by that cache.
*/
async function domains(host, ids) {
	return (await host.inventory(ids)).domains;
}
/** Cached inventory with a values-free status projection. */
async function inventory(host, ids, options = {}) {
	return host.inventoryCache.get(ids, options);
}
/** Last scan status, starting a background scan when none is in flight. */
async function scanStatus(host, ids) {
	const current = host.inventoryCache.status(ids);
	if (current.state === "idle" || current.stale) host.inventory(ids, { trigger: "request" }).catch(() => void 0);
	return host.inventoryCache.status(ids);
}
async function readDomains(host, ids) {
	let elevated = false;
	try {
		elevated = await host.isElevated();
	} catch {
		elevated = false;
	}
	return readOsDomains(ids, {
		platform: host.deps.platform,
		readRegistry: (scope) => host.deps.readWindows(scope),
		readProfile: () => host.deps.readPosix(),
		readShell: () => host.deps.readShell ? host.deps.readShell() : host.deps.platform === "win32" ? readWindowsShellProfiles() : readShellProfiles(),
		...host.config.sampleShell ? { sampleShell: async () => {
			const sampled = await sampleShellEnvironment({
				platform: host.deps.platform,
				mode: host.config.shellSampleMode
			});
			return {
				files: [sampled.shell],
				values: sampled.values,
				unresolved: []
			};
		} } : {},
		machineWritable: host.machineAllowed(),
		elevated
	});
}
/**
* Read-only terminal management view: detected shells, startup-file metadata
* and the current opt-in sampling configuration. Never returns profile
* variable values and never spawns a process.
*/
async function terminalInfo(host) {
	let inventory = {
		shells: [],
		profiles: []
	};
	let error;
	try {
		inventory = host.terminalReader ? await host.terminalReader() : await terminalInventory({ platform: host.deps.platform });
	} catch (reason) {
		error = messageOf(reason);
	}
	const shells = Array.isArray(inventory.shells) ? inventory.shells : [];
	const profiles = Array.isArray(inventory.profiles) ? inventory.profiles : [];
	const sampleShell = shells.find((row) => row.sampleCapable)?.path;
	return {
		platform: host.deps.platform,
		shells,
		profiles,
		sampling: {
			enabled: host.config.sampleShell === true,
			mode: host.config.shellSampleMode === "login" ? "login" : "clean",
			capable: sampleShell !== void 0,
			...sampleShell !== void 0 ? { shell: sampleShell } : {}
		},
		capabilities: host.capabilities(),
		profileWritable: host.deps.platform !== "win32",
		...error !== void 0 ? { error } : {}
	};
}
/**
* Run one explicit shell sample when the opt-in is enabled. Returns counts
* and PATH segment metadata only; raw sampled values stay in memory for the
* shell domain and never travel through this summary.
*/
async function sampleTerminal(host) {
	const mode = host.config.shellSampleMode === "login" ? "login" : "clean";
	if (host.config.sampleShell !== true) return {
		sampled: false,
		reason: "disabled",
		mode
	};
	const sampled = await (host.sampleRunner ?? sampleShellEnvironment)({
		platform: host.deps.platform,
		mode
	});
	const windows = host.deps.platform === "win32";
	const pathEntry = Object.entries(sampled.values).find(([key]) => key.toLowerCase() === "path");
	return {
		sampled: true,
		mode,
		shell: sampled.shell,
		count: Object.keys(sampled.values).length,
		truncated: sampled.truncated,
		pathSegments: countPathSegments(pathEntry?.[1] ?? "", windows)
	};
}
/** Persist this plugin's own sampling fields through the host settings page. */
async function configureSampling(host, patch) {
	const next = {};
	if (typeof patch.enabled === "boolean") next.sampleShell = patch.enabled;
	if (patch.mode === "clean" || patch.mode === "login") next.shellSampleMode = patch.mode;
	if (Object.keys(next).length === 0) return {
		updated: false,
		reason: "empty_patch"
	};
	const result = await updateOwnVolatileSettings(host.ownerContext, next);
	if (result.updated) host.invalidate();
	return result;
}
// src/scope-lock.ts
/**
* R3: scope-level cross-process lock for operating-system environment writes.
*
* The data-directory owner marker (`dsh-env-core/owner`) allows a single
* writer per data directory, but two hosts can still be configured with
* different data directories while writing the same OS scope (the user's
* registry or shell profiles). Without a scope lock, a read-modify-write in
* one process can overwrite a value the other just wrote.
*
* This lock lives next to the snapshots under `<dataDir>/os-locks/<scope>.lock`:
*
* - atomic `open("wx")` create, `0600` payload with pid and nonce;
* - in-process callers queue behind each other, so one process never trips
*   over its own lock file;
* - a lock is stale when its pid is gone (same machine) or when it is older
*   than `staleMs`, so a crashed writer cannot wedge the scope forever;
* - reclaiming a stale lock requires a short-lived exclusive `.reclaim` token
*   and a second observation, so two waiting writers cannot both delete a
*   fresh lock that a third writer created between observation and removal;
* - release removes the file only when the nonce still matches.
* @module dsh-env-system/scope-lock
*/
/** Directory under the plugin data directory that holds scope locks. */
const OS_LOCK_DIR = "os-locks";
const DEFAULT_SCOPE_LOCK_OPTIONS = {
	timeoutMs: 1e4,
	staleMs: 12e4,
	retryMs: 40
};
/** A malformed lock payload is not stolen until it is clearly not mid-write. */
const INVALID_LOCK_GRACE_MS = 5e3;
/** A crashed reclaimer's token is cleared after this long. */
const RECLAIM_STALE_MS = 3e4;
/** Path of the lock file for one scope. */
function scopeLockPath(dataDir, scope) {
	return join(resolve(dataDir), OS_LOCK_DIR, `${scope}.lock`);
}
/** Path of the short-lived token that serializes stale-lock reclaimers. */
function scopeReclaimPath(dataDir, scope) {
	return `${scopeLockPath(dataDir, scope)}.reclaim`;
}
function isAlive(pid) {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
}
async function observe(path) {
	let text;
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return { kind: "missing" };
		return {
			kind: "invalid",
			ageMs: Number.POSITIVE_INFINITY,
			raw: ""
		};
	}
	try {
		const parsed = JSON.parse(text);
		if (typeof parsed.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0 && typeof parsed.at === "number" && typeof parsed.nonce === "string" && parsed.nonce.length > 0) return {
			kind: "payload",
			payload: parsed,
			raw: text
		};
	} catch {}
	try {
		const info = await stat(path);
		return {
			kind: "invalid",
			ageMs: Math.max(0, Date.now() - info.mtimeMs),
			raw: text
		};
	} catch {
		return { kind: "missing" };
	}
}
function sameEntry(left, right) {
	if (left.kind === "payload" && right.kind === "payload") return left.payload.nonce === right.payload.nonce && left.payload.pid === right.payload.pid && left.payload.at === right.payload.at;
	if (left.kind === "invalid" && right.kind === "invalid") return left.raw === right.raw;
	return false;
}
/**
* Put a quarantined token back after a race was detected, without overwriting
* a token another process created in the meantime. Hard links are exclusive;
* a `wx` copy is the fallback for filesystems without hard links.
*/
async function restoreQuarantined(quarantine, path, raw) {
	try {
		await link(quarantine, path);
		return;
	} catch (error) {
		if (error.code === "EEXIST") return;
	}
	try {
		const handle = await open(path, "wx", 384);
		try {
			await handle.writeFile(raw, "utf8");
			await handle.sync();
		} finally {
			await handle.close();
		}
	} catch {}
}
/**
* Conditionally evict an abandoned lock-like entry.
*
* The entry is first observed, then atomically renamed to a unique quarantine
* path and re-read. Only when the moved bytes still describe the entry that
* the caller judged abandoned is it deleted; if a fresh token replaced it in
* between, the fresh token is restored (unless a newer token already took the
* path) and the call reports `busy`. Unlike a direct `unlink`, a fresh token is
* never destroyed by a stale observation.
*/
async function evictAbandonedFile(path, isAbandoned) {
	const observed = await observe(path);
	if (observed.kind === "missing") return "missing";
	try {
		if (!(await lstat(path)).isFile()) return "busy";
	} catch (error) {
		return error.code === "ENOENT" ? "missing" : "busy";
	}
	if (!await isAbandoned(observed)) return "busy";
	const quarantine = `${path}.${randomUUID()}.evict`;
	try {
		await rename(path, quarantine);
	} catch (error) {
		return error.code === "ENOENT" ? "missing" : "busy";
	}
	const moved = await observe(quarantine);
	if (sameEntry(observed, moved)) {
		try {
			await unlink(quarantine);
		} catch {}
		return "evicted";
	}
	await restoreQuarantined(quarantine, path, moved.kind === "missing" ? observed.raw : moved.raw);
	try {
		await unlink(quarantine);
	} catch {}
	return "busy";
}
/**
* Release a lock/token only when `path` still carries `nonce`.
*
* The entry is moved to a unique quarantine name and re-read before deletion,
* so a token another process created after our observation is restored instead
* of being unlinked.
*/
async function releaseOwnedFile(path, nonce) {
	const observed = await observe(path);
	if (observed.kind !== "payload" || observed.payload.nonce !== nonce) return false;
	const quarantine = `${path}.${randomUUID()}.release`;
	try {
		await rename(path, quarantine);
	} catch {
		return false;
	}
	const moved = await observe(quarantine);
	if (moved.kind === "payload" && moved.payload.nonce === nonce) {
		try {
			await unlink(quarantine);
		} catch {}
		return true;
	}
	await restoreQuarantined(quarantine, path, moved.kind === "missing" ? observed.raw : moved.raw);
	try {
		await unlink(quarantine);
	} catch {}
	return false;
}
function isStaleObservation(observation, staleMs) {
	if (observation.kind === "missing") return true;
	if (observation.kind === "invalid") return observation.ageMs > Math.min(staleMs, INVALID_LOCK_GRACE_MS);
	return observation.payload.pid !== process.pid && !isAlive(observation.payload.pid) || Date.now() - observation.payload.at > staleMs;
}
async function isStale(path, staleMs) {
	return isStaleObservation(await observe(path), staleMs);
}
function isAbandonedReclaim(observation) {
	if (observation.kind === "missing") return false;
	if (observation.kind === "invalid") return observation.ageMs > Math.min(RECLAIM_STALE_MS, INVALID_LOCK_GRACE_MS);
	return observation.payload.pid !== process.pid && !isAlive(observation.payload.pid) || Date.now() - observation.payload.at > RECLAIM_STALE_MS;
}
async function tryAcquireReclaim(path) {
	const reclaim = `${path}.reclaim`;
	const nonce = randomUUID();
	try {
		const handle = await open(reclaim, "wx", 384);
		try {
			const payload = {
				pid: process.pid,
				at: Date.now(),
				nonce
			};
			await handle.writeFile(`${JSON.stringify(payload)}\n`, "utf8");
			await handle.sync();
		} finally {
			await handle.close();
		}
		return nonce;
	} catch (error) {
		if (error.code !== "EEXIST") throw error;
	}
	const observation = await observe(reclaim);
	if (observation.kind !== "missing" && isAbandonedReclaim(observation)) await evictAbandonedFile(reclaim, isAbandonedReclaim);
}
async function reclaimHeld(path, nonce) {
	const observation = await observe(`${path}.reclaim`);
	return observation.kind === "payload" && observation.payload.nonce === nonce;
}
async function releaseReclaim(path, nonce) {
	await releaseOwnedFile(`${path}.reclaim`, nonce);
}
function delay(ms) {
	return new Promise((resolveDelay) => {
		setTimeout(resolveDelay, ms).unref?.();
	});
}
async function acquireFileLock(path, options) {
	await mkdir(dirname(path), {
		recursive: true,
		mode: 448
	});
	const deadline = Date.now() + options.timeoutMs;
	for (;;) {
		const nonce = randomUUID();
		try {
			const handle = await open(path, "wx", 384);
			try {
				const payload = {
					pid: process.pid,
					at: Date.now(),
					nonce
				};
				await handle.writeFile(`${JSON.stringify(payload)}\n`, "utf8");
				await handle.sync();
			} finally {
				await handle.close();
			}
			return nonce;
		} catch (error) {
			if (error.code !== "EEXIST") throw error;
		}
		if (await isStale(path, options.staleMs)) {
			const reclaimNonce = await tryAcquireReclaim(path);
			if (reclaimNonce !== void 0) {
				let removed = false;
				let missing = false;
				try {
					if (await reclaimHeld(path, reclaimNonce)) {
						const outcome = await evictAbandonedFile(path, (observation) => isStaleObservation(observation, options.staleMs));
						removed = outcome === "evicted";
						missing = outcome === "missing";
					}
				} finally {
					await releaseReclaim(path, reclaimNonce).catch(() => void 0);
				}
				if (removed || missing) continue;
			}
		}
		if (Date.now() >= deadline) {
			const observation = await observe(path);
			const owner = observation.kind === "payload" ? ` (pid ${observation.payload.pid})` : "";
			throw new EnvError(ErrorCode.stateLocked, `OS scope is busy: another process holds ${path}${owner}. Wait for it to finish or stop the other DSH window.`);
		}
		await delay(options.retryMs);
	}
}
async function releaseFileLock(path, nonce) {
	await releaseOwnedFile(path, nonce);
}
const queues = /* @__PURE__ */ new Map();
/**
* Run `task` while holding the per-scope lock for this process and any other
* host that shares `dataDir`. Same-process callers are serialized by a promise
* chain, so a slow registry write never races a second write in this process.
*/
async function withScopeLock(dataDir, scope, task, options = {}) {
	const tuning = {
		timeoutMs: options.timeoutMs ?? DEFAULT_SCOPE_LOCK_OPTIONS.timeoutMs,
		staleMs: options.staleMs ?? DEFAULT_SCOPE_LOCK_OPTIONS.staleMs,
		retryMs: options.retryMs ?? DEFAULT_SCOPE_LOCK_OPTIONS.retryMs
	};
	const path = scopeLockPath(dataDir, scope);
	const previous = queues.get(path) ?? Promise.resolve();
	let releaseQueue;
	const gate = new Promise((resolveGate) => {
		releaseQueue = resolveGate;
	});
	const tail = previous.then(() => gate);
	queues.set(path, tail);
	await previous.catch(() => void 0);
	try {
		const nonce = await acquireFileLock(path, tuning);
		try {
			return await task();
		} finally {
			await releaseFileLock(path, nonce).catch(() => void 0);
		}
	} finally {
		releaseQueue();
		if (queues.get(path) === tail) queues.delete(path);
	}
}
// src/host-env.ts
const MAX_EXPANSION_PASSES = 8;
const MAX_EXPANSION_CHARS = 65536;
const POSIX_CRITICAL_SEGMENTS = [
	"/bin",
	"/usr/bin",
	"/sbin",
	"/usr/sbin",
	"/usr/local/bin"
];
function findPathEntry(values, windows) {
	for (const key of Object.keys(values)) {
		if (!isPathKey(key, windows)) continue;
		const value = values[key];
		if (typeof value === "string") return [key, value];
	}
}
function lookupKey(key, windows) {
	return windows ? key.toLowerCase() : key;
}
function addExpansionValues(map, values, windows) {
	for (const [key, value] of Object.entries(values)) {
		if (typeof value !== "string" || isPathKey(key, windows)) continue;
		map.set(lookupKey(key, windows), value);
	}
}
function expansionMap(hostEnv, otherScope, target, unset, windows) {
	const map = /* @__PURE__ */ new Map();
	addExpansionValues(map, hostEnv, windows);
	for (const key of unset) if (!isPathKey(key, windows)) map.delete(lookupKey(key, windows));
	if (otherScope) addExpansionValues(map, otherScope, windows);
	addExpansionValues(map, target, windows);
	return map;
}
function afterScopeValues(before, set, unset, windows) {
	const unsetKeys = new Set(unset.map((key) => lookupKey(key, windows)));
	const after = {};
	for (const [key, value] of Object.entries(before)) if (!unsetKeys.has(lookupKey(key, windows))) after[key] = value;
	for (const [key, value] of Object.entries(set)) after[key] = value;
	return after;
}
function expandWindows(value, map) {
	let current = value;
	for (let pass = 0; pass < MAX_EXPANSION_PASSES; pass += 1) {
		let changed = false;
		const next = current.replace(/%([^%]+)%/g, (token, rawName) => {
			const replacement = map.get(rawName.trim().toLowerCase());
			if (replacement === void 0) return token;
			changed = true;
			return replacement;
		});
		if (!changed || next === current) return current;
		current = next;
		if (current.length > MAX_EXPANSION_CHARS) return current;
	}
	return current;
}
function expandPosix(value, map) {
	let current = value;
	const pattern = /\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g;
	for (let pass = 0; pass < MAX_EXPANSION_PASSES; pass += 1) {
		let changed = false;
		const next = current.replace(pattern, (token, braced, bare) => {
			const name = braced ?? bare;
			if (!name) return token;
			const replacement = map.get(name);
			if (replacement === void 0) return token;
			changed = true;
			return replacement;
		});
		if (!changed || next === current) return current;
		current = next;
		if (current.length > MAX_EXPANSION_CHARS) return current;
	}
	return current;
}
function isPathAnchor(segment, windows) {
	return windows ? segment.toLowerCase() === "%path%" : segment === "$PATH" || segment === "${PATH}";
}
function hasUnresolvedVariable(segment, windows) {
	return windows ? /%[A-Za-z_][A-Za-z0-9_]*%/.test(segment) : /\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)/.test(segment);
}
function countIds(segments, windows) {
	const counts = /* @__PURE__ */ new Map();
	for (const segment of segments) {
		const id = normalizeSegment(segment, windows);
		if (!id) continue;
		counts.set(id, (counts.get(id) ?? 0) + 1);
	}
	return counts;
}
function criticalPathIds(windows, map) {
	const ids = /* @__PURE__ */ new Set();
	if (windows) for (const template of [
		"%SystemRoot%\\system32",
		"%SystemRoot%",
		"%SystemRoot%\\System32\\Wbem",
		"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0",
		"C:\\Windows\\System32",
		"C:\\Windows"
	]) ids.add(normalizeSegment(expandWindows(template, map), true));
	else for (const segment of POSIX_CRITICAL_SEGMENTS) ids.add(normalizeSegment(segment, false));
	return ids;
}
/**
* Plan an incremental update of the running host process PATH after a
* successful OS PATH write. Never rebuilds the whole host PATH: launcher
* injected entries, the opposite scope and unknown segments are preserved.
*/
function planHostPathSync(input) {
	const windows = input.platform === "win32";
	const setEntry = findPathEntry(input.set, windows);
	const unsetPath = input.unset.some((key) => isPathKey(key, windows));
	if (!setEntry) {
		if (!unsetPath) return void 0;
		return {
			updated: false,
			addedSegments: [],
			removedSegments: [],
			reason: "path-removal-not-supported",
			warnings: []
		};
	}
	const nextRaw = setEntry[1];
	if (nextRaw.trim().length === 0) return {
		updated: false,
		addedSegments: [],
		removedSegments: [],
		reason: "empty-target",
		warnings: []
	};
	const beforeEntry = findPathEntry(input.before, windows);
	const afterScope = afterScopeValues(input.before, input.set, input.unset, windows);
	const priorMap = expansionMap(input.hostEnv, input.otherScope, input.before, [], windows);
	const nextMap = expansionMap(input.hostEnv, input.otherScope, afterScope, input.unset, windows);
	const hostEntry = findPathEntry(input.hostEnv, windows);
	const hostSegments = splitPath(hostEntry?.[1] ?? "", windows);
	const warnings = [];
	const expand = (segment, map) => windows ? expandWindows(segment, map) : expandPosix(segment, map);
	const priorList = splitPath(beforeEntry?.[1] ?? "", windows).filter((segment) => !isPathAnchor(segment, windows)).map((segment) => expand(segment, priorMap));
	const nextRawSegments = splitPath(nextRaw, windows);
	const anchorIndex = nextRawSegments.findIndex((segment) => isPathAnchor(segment, windows));
	const defaultPosition = windows && input.scope === "sys" ? "before" : "after";
	let unresolvedCount = 0;
	const nextItems = [];
	for (const [index, segment] of nextRawSegments.entries()) {
		if (isPathAnchor(segment, windows)) continue;
		const value = expand(segment, nextMap);
		const unresolved = hasUnresolvedVariable(value, windows);
		if (unresolved) unresolvedCount += 1;
		const position = anchorIndex === -1 ? defaultPosition : index < anchorIndex ? "before" : "after";
		nextItems.push({
			value,
			position,
			unresolved
		});
	}
	if (unresolvedCount > 0) warnings.push("PATH 段含未解析变量，已跳过这些段的当前进程同步");
	const priorCounts = countIds(priorList, windows);
	const nextCounts = countIds(nextItems.map((item) => item.value), windows);
	const removeNeed = /* @__PURE__ */ new Map();
	for (const [id, count] of priorCounts) {
		const diff = count - (nextCounts.get(id) ?? 0);
		if (diff > 0) removeNeed.set(id, diff);
	}
	let otherIds = /* @__PURE__ */ new Set();
	if (input.otherScope) {
		const otherEntry = findPathEntry(input.otherScope, windows);
		if (otherEntry) {
			const otherMap = expansionMap(input.hostEnv, input.otherScope, input.otherScope, [], windows);
			const otherSegments = splitPath(otherEntry[1], windows).filter((segment) => !isPathAnchor(segment, windows)).map((segment) => expand(segment, otherMap));
			otherIds = new Set(otherSegments.map((segment) => normalizeSegment(segment, windows)).filter(Boolean));
		}
	}
	const criticalIds = criticalPathIds(windows, nextMap);
	const removed = /* @__PURE__ */ new Set();
	const removedSegments = [];
	const scanOrder = Array.from({ length: hostSegments.length }, (_, index) => index);
	if (!(windows && input.scope === "sys")) scanOrder.reverse();
	for (const index of scanOrder) {
		const id = normalizeSegment(hostSegments[index], windows);
		const need = removeNeed.get(id) ?? 0;
		if (need <= 0) continue;
		if (otherIds.has(id) || criticalIds.has(id)) continue;
		removed.add(index);
		removedSegments.push(hostSegments[index]);
		removeNeed.set(id, need - 1);
	}
	const kept = hostSegments.filter((_, index) => !removed.has(index));
	const presentIds = new Set(kept.map((segment) => normalizeSegment(segment, windows)).filter(Boolean));
	const prepend = [];
	const append = [];
	const seenNext = /* @__PURE__ */ new Set();
	for (const item of nextItems) {
		const id = normalizeSegment(item.value, windows);
		if (!id || seenNext.has(id)) continue;
		seenNext.add(id);
		if (presentIds.has(id)) continue;
		if (item.unresolved) continue;
		presentIds.add(id);
		if (item.position === "before") prepend.push(item.value);
		else append.push(item.value);
	}
	const finalSegments = [
		...prepend,
		...kept,
		...append
	];
	const nextPath = joinPath(finalSegments, windows);
	const hostPathKey = hostEntry?.[0] ?? (windows ? "Path" : "PATH");
	if (hostEntry?.[1] === nextPath) return {
		updated: false,
		addedSegments: [],
		removedSegments: [],
		reason: "already-current",
		warnings
	};
	if (finalSegments.length === 0) return {
		updated: false,
		addedSegments: [],
		removedSegments,
		reason: "empty-target",
		warnings
	};
	return {
		updated: true,
		pathKey: hostPathKey,
		nextPath,
		addedSegments: [...prepend, ...append],
		removedSegments,
		warnings
	};
}
/** Apply a planned PATH update to a host process environment object. */
function applyHostPathPlan(plan, env) {
	if (!plan) return void 0;
	if (plan.updated && plan.pathKey !== void 0 && plan.nextPath !== void 0) env[plan.pathKey] = plan.nextPath;
	const planWarnings = plan.warnings ?? [];
	return {
		updated: plan.updated,
		added: plan.addedSegments.length,
		removed: plan.removedSegments.length,
		...plan.reason !== void 0 ? { reason: plan.reason } : {},
		...planWarnings.length > 0 ? { warnings: planWarnings } : {}
	};
}
/** Plan and apply one host-process PATH sync. */
function syncHostPath(input) {
	return applyHostPathPlan(planHostPathSync(input), input.hostEnv);
}
// src/system-service-write.ts
var system_service_write_exports = /* @__PURE__ */ __exportAll({
	commitWithRollback: () => commitWithRollback,
	otherScopeValues: () => otherScopeValues,
	reconcileHostPath: () => reconcileHostPath,
	restoreOsSnapshot: () => restoreOsSnapshot,
	syncLivePathAfterWrite: () => syncLivePathAfterWrite,
	write: () => write,
	writeRaw: () => writeRaw,
	writeReport: () => writeReport
});
/** Apply changes to one OS scope and verify them. */
async function write(host, scope, changes) {
	await host.writeReport(scope, changes);
}
/**
* Apply changes to one OS scope with the full defence-in-depth chain and
* return non-fatal details (snapshot revision, guard warnings).
*
* Order: scope policy → first guard pass (fail fast before waiting) →
* scope lock (R3) → re-read inside the lock → second guard pass against the
* locked read → persisted pre-write snapshot (R1) → provider write with
* read-back → in-memory restore on failure.
*/
async function writeReport(host, scope, changes) {
	if (scope === "sys" && !host.machineAllowed()) throw new EnvError(ErrorCode.scopeNotWritable, "system scope is disabled; enable machine writes from the panel in an elevated DSH process (or use the user scope to edit the current-user environment without administrator rights)");
	if (host.deps.platform !== "win32" && scope === "sys") throw new EnvError(ErrorCode.scopeNotWritable, "system scope is not supported on this platform");
	const guardOptions = {
		protectCriticalKeys: host.config.protectCriticalKeys,
		allowPathShrink: changes.allowPathShrink === true
	};
	const before = await host.read(scope);
	guardSystemWrite(host.deps.platform, changes, before, guardOptions);
	const dataDir = host.dataDir();
	const perform = async () => {
		const base = dataDir !== void 0 ? await host.read(scope) : before;
		const warnings = dataDir !== void 0 ? guardSystemWrite(host.deps.platform, changes, base, guardOptions) : [];
		let snapshot;
		if (dataDir !== void 0) try {
			const record = await writeOsSnapshot(dataDir, {
				scope,
				platform: host.deps.platform,
				before: base,
				changes: {
					set: Object.keys(changes.set),
					unset: [...changes.unset]
				},
				reason: "write"
			}, { keep: host.config.snapshotKeep ?? 5 });
			snapshot = {
				revision: record.revision,
				createdAt: record.createdAt
			};
		} catch (error) {
			warnings.push(`pre-write snapshot failed: ${messageOf(error)}`);
		}
		await host.commitWithRollback(scope, base, changes);
		const livePath = await host.syncLivePathAfterWrite(scope, base, changes);
		return {
			scope,
			...snapshot !== void 0 ? { snapshot } : {},
			warnings,
			...livePath !== void 0 ? { livePath } : {}
		};
	};
	if (dataDir === void 0) return perform();
	return withScopeLock(dataDir, scope, perform, host.lockOptions ?? {});
}
/**
* Restore one retained snapshot over the current scope (R9/R15).
*
* The restore is a normal guarded write: the plan is computed from the
* decrypted snapshot and the locked current read, then passed through
* `guardSystemWrite`, preceded by a `restore:<rev>` snapshot, and rolled back
* on failure. Redacted credential values cannot be reconstructed and are
* skipped; protected variables that drifted are skipped with a warning.
* Snapshots recorded on another platform are refused. With `dryRun: true`
* the same validation and guard run, but no OS value or snapshot is written.
*/
async function restoreOsSnapshot(host, scope, revision, options = {}) {
	const dryRun = options.dryRun === true;
	if (scope === "sys" && !host.machineAllowed()) throw new EnvError(ErrorCode.scopeNotWritable, "system scope is disabled; enable machine writes from the panel in an elevated DSH process (or use the user scope to edit the current-user environment without administrator rights)");
	if (host.deps.platform !== "win32" && scope === "sys") throw new EnvError(ErrorCode.scopeNotWritable, "system scope is not supported on this platform");
	if (revision !== void 0 && (!Number.isInteger(revision) || revision <= 0)) throw new EnvError(ErrorCode.valueInvalid, "snapshot revision must be a positive integer", { details: {
		reason: "invalid-revision",
		revision: String(revision)
	} });
	const dataDir = host.dataDir();
	if (dataDir === void 0) throw new EnvError(ErrorCode.providerFailed, "OS snapshot storage is unavailable on this host");
	const guardOptions = {
		protectCriticalKeys: host.config.protectCriticalKeys,
		allowPathShrink: true
	};
	const perform = async () => {
		const record = revision === void 0 ? await readLatestOsSnapshot(dataDir, scope) : await readOsSnapshot(dataDir, scope, revision);
		if (record === void 0) throw new EnvError(ErrorCode.snapshotMissing, revision === void 0 ? `no OS snapshot is available for ${scope}` : `OS snapshot #${revision} for ${scope} was not found or could not be decrypted`);
		if (record.platform !== host.deps.platform) throw new EnvError(ErrorCode.valueInvalid, `OS snapshot #${record.revision} was recorded on ${record.platform} and cannot be restored on ${host.deps.platform}`, { details: {
			reason: "snapshot-platform",
			snapshot: record.platform,
			platform: host.deps.platform
		} });
		const base = await host.read(scope);
		const plan = planOsRestore(record, base, host.deps.platform);
		const warnings = [...plan.warnings];
		const changes = {
			set: plan.set,
			unset: plan.unset,
			allowPathShrink: true
		};
		const planned = {
			set: Object.keys(changes.set).sort(),
			unset: [...changes.unset].sort()
		};
		if (planned.set.length === 0 && planned.unset.length === 0) return {
			scope,
			restored: false,
			restoredFrom: record.revision,
			...dryRun ? { dryRun: true } : {},
			changes: planned,
			warnings,
			skippedRedacted: plan.skippedRedacted
		};
		warnings.push(...guardSystemWrite(host.deps.platform, changes, base, guardOptions));
		if (dryRun) return {
			scope,
			restored: false,
			restoredFrom: record.revision,
			dryRun: true,
			changes: planned,
			warnings,
			skippedRedacted: plan.skippedRedacted
		};
		let snapshot;
		try {
			const pre = await writeOsSnapshot(dataDir, {
				scope,
				platform: host.deps.platform,
				before: base,
				changes: {
					set: Object.keys(changes.set),
					unset: [...changes.unset]
				},
				reason: `restore:${record.revision}`
			}, { keep: host.config.snapshotKeep ?? 5 });
			snapshot = {
				revision: pre.revision,
				createdAt: pre.createdAt
			};
		} catch (error) {
			warnings.push(`pre-restore snapshot failed: ${messageOf(error)}`);
		}
		await host.commitWithRollback(scope, base, changes);
		const livePath = await host.syncLivePathAfterWrite(scope, base, changes);
		return {
			scope,
			restored: true,
			restoredFrom: record.revision,
			...snapshot !== void 0 ? { snapshot } : {},
			changes: planned,
			warnings,
			skippedRedacted: plan.skippedRedacted,
			...livePath !== void 0 ? { livePath } : {}
		};
	};
	return withScopeLock(dataDir, scope, perform, host.lockOptions ?? {});
}
/**
* R36: add any OS PATH segments missing from the running DSH process without
* writing the OS. Called by `syncSystemScope` when a requested PATH change
* already matches the registry/profile (so no OS write occurs) but the host
* process still carries a stale launch-time PATH.
*/
async function reconcileHostPath(host, scope) {
	if (!host.hostEnv) return void 0;
	const windows = host.deps.platform === "win32";
	try {
		const current = await host.read(scope);
		const entry = Object.entries(current).find(([key]) => isPathKey(key, windows));
		if (!entry) return {
			updated: false,
			added: 0,
			removed: 0,
			reason: "empty-target"
		};
		const other = await host.otherScopeValues(scope);
		return syncHostPath({
			platform: host.deps.platform,
			scope,
			before: {},
			set: { [entry[0]]: entry[1] },
			unset: [],
			hostEnv: host.hostEnv,
			...other !== void 0 ? { otherScope: other } : {}
		});
	} catch (error) {
		return {
			updated: false,
			added: 0,
			removed: 0,
			reason: "apply-failed",
			warnings: [`当前 DSH 进程 PATH 同步失败：${messageOf(error)}`]
		};
	}
}
async function otherScopeValues(host, scope) {
	if (!host.readOtherScope || host.deps.platform !== "win32") return void 0;
	try {
		return await host.readOtherScope(scope === "user" ? "sys" : "user");
	} catch {
		return;
	}
}
async function syncLivePathAfterWrite(host, scope, base, changes) {
	if (!host.hostEnv) return void 0;
	const windows = host.deps.platform === "win32";
	if (!(Object.keys(changes.set).some((key) => isPathKey(key, windows)) || changes.unset.some((key) => isPathKey(key, windows)))) return void 0;
	try {
		const other = Object.keys(changes.set).some((key) => isPathKey(key, windows)) ? await host.otherScopeValues(scope) : void 0;
		return syncHostPath({
			platform: host.deps.platform,
			scope,
			before: base,
			set: changes.set,
			unset: changes.unset,
			hostEnv: host.hostEnv,
			...other !== void 0 ? { otherScope: other } : {}
		});
	} catch (error) {
		return {
			updated: false,
			added: 0,
			removed: 0,
			reason: "apply-failed",
			warnings: [`当前 DSH 进程 PATH 同步失败：${messageOf(error)}`]
		};
	}
}
/** Provider write with read-back verification and in-memory rollback. */
async function commitWithRollback(host, scope, base, changes) {
	try {
		await host.writeRaw(scope, changes);
	} catch (error) {
		const restore = restoreChanges(changes, base, host.deps.platform === "win32");
		try {
			await host.writeRaw(scope, restore);
		} catch (rollbackError) {
			const first = messageOf(error);
			const second = messageOf(rollbackError);
			throw new EnvError(ErrorCode.providerFailed, `OS write failed (${first}); automatic restore also failed (${second}). Inspect the scope before retrying.`, { cause: error });
		}
		const code = error instanceof EnvError ? error.code : ErrorCode.providerFailed;
		throw new EnvError(code, `${messageOf(error)}; previous values were restored`, { cause: error });
	} finally {
		host.inventoryCache.invalidate();
	}
}
async function writeRaw(host, scope, changes) {
	if (host.deps.platform === "win32") {
		await host.deps.writeWindows(scope, changes);
		return;
	}
	await host.deps.writePosix(changes);
}
// src/system-service-safety.ts
var system_service_safety_exports = /* @__PURE__ */ __exportAll({ safetyReport: () => safetyReport });
/**
* Read-only safety posture: which keys the guard protects, the limits it
* enforces, and a values-free risk inspection of every writable PATH.
*
* The report never returns a full PATH value; findings name the segment that
* triggered them, which is enough to act on in the panel.
*/
async function safetyReport(host, options = {}) {
	const platform = host.deps.platform;
	const windows = platform === "win32";
	const extraUserDirs = normalizeExtraUserDirs(host.config.pathUserDirs, options.extraUserDirs);
	const scopes = windows ? ["user", "sys"] : ["user"];
	const paths = [];
	for (const scope of scopes) try {
		const values = await host.read(scope);
		const key = Object.keys(values).find((name) => isPathKey(name, windows));
		if (key === void 0) {
			paths.push({
				scope,
				present: false,
				segments: 0,
				bytes: 0,
				risk: "ok",
				findings: []
			});
			continue;
		}
		const inspection = await inspectPathValue(platform, values[key], {
			limits: DEFAULT_SAFETY_LIMITS,
			...host.statPath ? { statPath: host.statPath } : {},
			...extraUserDirs.length > 0 ? { extraUserDirs } : {}
		});
		paths.push({
			scope,
			present: true,
			...inspection
		});
	} catch {
		paths.push({
			scope,
			present: false,
			segments: 0,
			bytes: 0,
			risk: "ok",
			findings: []
		});
	}
	let elevated = false;
	try {
		elevated = await host.isElevated();
	} catch {
		elevated = false;
	}
	const order = {
		ok: 0,
		warn: 1,
		high: 2
	};
	const risk = paths.reduce((worst, item) => order[item.risk] > order[worst] ? item.risk : worst, "ok");
	const dataDir = host.dataDir();
	const snapshots = [];
	if (dataDir !== void 0) for (const scope of scopes) try {
		const metas = await listOsSnapshots(dataDir, scope);
		const latest = metas[0];
		snapshots.push({
			scope,
			count: metas.length,
			...latest !== void 0 ? {
				latestAt: latest.createdAt,
				latestRevision: latest.revision
			} : {}
		});
	} catch {
		snapshots.push({
			scope,
			count: 0
		});
	}
	const hardening = {
		snapshots: dataDir !== void 0,
		snapshotEncryption: dataDir !== void 0,
		snapshotRestore: dataDir !== void 0,
		scopeLock: dataDir !== void 0,
		linkDetection: true,
		valueTypeWhitelist: true,
		hijackOrder: true
	};
	return {
		platform,
		guard: "strict",
		protectedKeys: protectedKeys(platform),
		limits: DEFAULT_SAFETY_LIMITS,
		machineWritable: host.machineAllowed(),
		elevated,
		risk,
		paths,
		hardening,
		snapshots
	};
}
// src/service.ts
/** System provider API exposed as `ctx.envSystem`. */
var EnvSystemService = class extends SystemServiceBase {};
const DOMAINS = {
	lifecycle: system_service_lifecycle_exports,
	read: system_service_read_exports,
	write: system_service_write_exports,
	safety: system_service_safety_exports
};
for (const [moduleAlias, entries] of Object.entries(SYSTEM_SERVICE_DELEGATES)) {
	const domain = DOMAINS[moduleAlias];
	for (const [name, fnName] of entries) {
		const fn = domain[fnName];
		if (typeof fn !== "function") throw new TypeError(`system service delegate missing: ${moduleAlias}.${fnName} (for ${name})`);
		Object.defineProperty(EnvSystemService.prototype, name, {
			configurable: true,
			writable: true,
			value: function(...args) {
				return fn(this, ...args);
			}
		});
	}
}
// src/sync.ts
function scopeKind(scope) {
	const kind = scope.split(":", 1)[0];
	return kind === "user" || kind === "sys" ? kind : void 0;
}
/**
* Compute the complete OS PATH value for a scoped change (R23).
*
* - `replace` returns the value verbatim; an explicit whole-value write.
* - `prepend`/`append` keep every current OS segment and add the incoming
*   segments in the requested position, moving a segment instead of duplicating
*   it. This removes the historical failure mode where a raw one-segment
*   `PATH` entry overwrote the entire HKCU/HKLM PATH.
* - `mask` never writes PATH; the caller receives a warning instead.
*/
function mergeScopePath(input) {
	const { windows, value } = input;
	if (input.strategy === "mask") return { warning: "PATH mask is not mirrored to the OS; the existing PATH is kept" };
	if (input.strategy === "replace") return value.trim().length > 0 ? { value } : { warning: "empty PATH replacement was skipped; the existing PATH is kept" };
	const incoming = splitPath(value, windows);
	if (incoming.length === 0) return { warning: "empty PATH addition was skipped; the existing PATH is kept" };
	const base = splitPath(input.current ?? "", windows);
	const incomingIds = new Set(incoming.map((segment) => normalizeSegment(segment, windows)));
	const merged = input.strategy === "prepend" ? [...incoming.filter((segment, index) => incoming.findIndex((item) => normalizeSegment(item, windows) === normalizeSegment(segment, windows)) === index), ...base.filter((segment) => !incomingIds.has(normalizeSegment(segment, windows)))] : [...base, ...incoming.filter((segment) => {
		const id = normalizeSegment(segment, windows);
		if (base.some((item) => normalizeSegment(item, windows) === id)) return false;
		if (incoming.findIndex((item) => normalizeSegment(item, windows) === id) !== incoming.indexOf(segment)) return false;
		return true;
	})];
	if (merged.length === 0) return { warning: "PATH merge produced no segments; the existing PATH is kept" };
	return { value: joinPath(merged, windows) };
}
/**
* Push changed keys of a user or system scope into the OS environment.
* Project, session and profile scopes stay inside the plugin state.
*
* R23: PATH changes are reconciled against the live OS value, never written
* from a raw one-segment append/prepend entry. Removing a plugin PATH entry
* only detaches it from the plugin; the OS PATH is left intact because the
* guard forbids deleting PATH.
*/
async function syncSystemScope(system, scope, changes) {
	const kind = scopeKind(scope);
	if (!kind) return void 0;
	const capabilities = system.capabilities?.();
	const windows = (capabilities?.platform ?? process.platform) === "win32";
	if (capabilities && !capabilities.writes.includes(kind)) return {
		scope: kind,
		written: false,
		set: [],
		unset: [],
		reason: kind === "sys" ? "sys writes disabled or need elevation; use user scope for current-user env without admin" : "user writes disabled"
	};
	const current = await system.read(kind);
	const actual = /* @__PURE__ */ new Map();
	for (const key of Object.keys(current)) actual.set(keyId(key, windows), key);
	const set = {};
	const unset = /* @__PURE__ */ new Set();
	const warnings = [];
	let allowPathShrink = false;
	let requestedPath = false;
	for (const change of changes) {
		const existing = actual.get(keyId(change.key, windows));
		const pathChange = isPathKey(change.key, windows);
		if (change.value === void 0) {
			if (pathChange) {
				warnings.push(`PATH 条目已从插件作用域移除，但未清空操作系统 ${kind} PATH（保留现有项）`);
				continue;
			}
			if (existing) unset.add(existing);
			delete set[existing ?? change.key];
			continue;
		}
		unset.delete(existing ?? change.key);
		const target = existing ?? change.key;
		let nextValue = change.value;
		if (pathChange) {
			const merged = mergeScopePath({
				current: existing ? current[existing] : void 0,
				value: change.value,
				strategy: change.strategy ?? "replace",
				windows
			});
			if (merged.warning) warnings.push(merged.warning);
			if (merged.value === void 0) continue;
			nextValue = merged.value;
			requestedPath = true;
			if (merged.value === change.value && change.strategy === "replace" && change.allowPathShrink === true) allowPathShrink = true;
		}
		if (current[target] !== nextValue) set[target] = nextValue;
	}
	const keys = Object.keys(set);
	if (keys.length === 0 && unset.size === 0) {
		let livePath;
		if (requestedPath && system.reconcileHostPath) {
			try {
				livePath = await system.reconcileHostPath(kind);
			} catch (error) {
				livePath = {
					updated: false,
					added: 0,
					removed: 0,
					reason: "apply-failed",
					warnings: [`当前 DSH 进程 PATH 同步失败：${error instanceof Error ? error.message : String(error)}`]
				};
			}
			if (livePath?.warnings) warnings.push(...livePath.warnings);
		}
		return {
			scope: kind,
			written: false,
			set: [],
			unset: [],
			...warnings.length > 0 ? { warnings } : {},
			...livePath !== void 0 ? { livePath } : {}
		};
	}
	let livePath;
	if (system.writeReport) {
		const report = await system.writeReport(kind, {
			set,
			unset: [...unset],
			...allowPathShrink ? { allowPathShrink: true } : {}
		});
		warnings.push(...report.warnings);
		livePath = report.livePath;
		if (livePath?.warnings && livePath.warnings.length > 0) warnings.push(...livePath.warnings);
	} else await system.write(kind, {
		set,
		unset: [...unset],
		...allowPathShrink ? { allowPathShrink: true } : {}
	});
	return {
		scope: kind,
		written: true,
		set: keys,
		unset: [...unset],
		...warnings.length > 0 ? { warnings } : {},
		...livePath !== void 0 ? { livePath } : {}
	};
}
/** Push changed keys of a user scope into the OS user environment. */
async function syncUserScope(system, scope, changes) {
	if (scope.split(":", 1)[0] !== "user") return void 0;
	return syncSystemScope(system, scope, changes);
}
// src/index.ts
/** Plugin name used in logs. */
const name = "dsh-env-system";
/**
* Write adapter used by the mounted plugin. Kept as a named export so the
* wiring can be exercised without constructing a full host context; the
* library default stays silent for embedders and unit tests.
*/
function writeWindowsWithBroadcast(scope, changes) {
	return writeWindows(scope, changes, void 0, broadcastWindowsEnvironment);
}
/** Mount the system provider service. */
function apply(ctx, config) {
	configureSettings(ctx, "dsh-env-system: settings page");
	const service = new EnvSystemService(ctx, config, {
		writeWindows: writeWindowsWithBroadcast,
		hostEnv: process.env
	});
	ctx.effect(() => service.start(), "dsh-env-system: inventory warmup");
}
export { Config, DEFAULT_SAFETY_LIMITS, DEFAULT_SCOPE_LOCK_OPTIONS, DEFAULT_SNAPSHOT_KEEP, ENVIRONMENT_BROADCAST_CHANNEL, EnvSystemService, LEGACY_OS_SNAPSHOT_VERSION, MAX_OS_VALUE_BYTES, MAX_PATH_BYTES, MAX_SNAPSHOT_BYTES, MAX_SNAPSHOT_KEEP, MAX_SNAPSHOT_KEY_BYTES, OS_DOMAINS, OS_LOCK_DIR, OS_MERGE_ORDER, OS_SNAPSHOT_DIR, OS_SNAPSHOT_KEY_FILE, OS_SNAPSHOT_VERSION, OsInventoryCache, POSIX_PROFILE_CANDIDATES, POWERSHELL_SAMPLE_COMMAND, REGISTRY_PATHS, SHELL_SAMPLE_CANDIDATES, SHELL_SAMPLE_COMMAND, SHELL_SAMPLE_DEFAULTS, WARN_PATH_BYTES, WINDOWS_EXPANDABLE_KEYS, apply, applyHostPathPlan, broadcastWindowsEnvironment, classifyRegistryError, countPathSegments, decodeRegistryOutput, describeElevation, detectTerminalShells, evictAbandonedFile, guardSystemWrite, inspectManagedBlock, inspectPathValue, inspectTerminalProfiles, isElevatedWindows, isExpandableWindowsKey, isProtectedKey, isSecretName, listOsSnapshots, loadOrCreateSnapshotKey, mergeDomains, mergeScopePath, migrateLegacySnapshots, name, parseOsSnapshot, parsePowerShellProfile, parseRegQuery, parseRegQueryEntries, parseShellProfile, parseShellSample, planHostPathSync, planOsRestore, posixProfilePath, posixProfileTargets, powershellProfileFiles, protectedKeys, pruneOsSnapshots, readLatestOsSnapshot, readOsDomains, readOsSnapshot, readPosix, readPosixProfiles, readShellProfiles, readWindows, readWindowsShellProfiles, redactSnapshotBefore, registryValueType, releaseOwnedFile, runShellCommand, sampleShellCandidates, sampleShellEnvironment, sanitizeEnv, scopeLockPath, scopeReclaimPath, shellProfileFiles, shellSampleArgs, shellSampleChildEnv, snapshotDir, snapshotFileName, snapshotKeyPath, syncHostPath, syncSystemScope, syncUserScope, terminalInventory, windowsShellSampleCandidates, withScopeLock, writeOsSnapshot, writePosix, writePosixProfiles, writeWindows, writeWindowsWithBroadcast };
