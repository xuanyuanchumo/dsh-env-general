import { EnvError, ErrorCode, configureSettings, defaultDataDir, joinPath, keyId, liveConfig, normalizeSegment, sanitizeDiagnosticText, splitPath } from "dsh-env-core";
import { chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, readlink, rename, rm, stat, statfs, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { Service } from "@deepseek-ai/cordis";
import { sanitizeEnv, syncSystemScope } from "dsh-env-system";
import { createReadStream, createWriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { promisify } from "node:util";
import Schema from "@deepseek-ai/schemastery";
// src/metrics.ts
const counters = {
	signatureAttempts: 0,
	signatureAccepted: 0,
	signatureRejected: 0,
	signatureNoActiveKey: 0,
	signatureThresholdFailed: 0,
	keysRevoked: 0,
	keysExpired: 0,
	gpgAttempts: 0,
	gpgFailed: 0,
	indexCacheHits: 0,
	indexCacheMisses: 0,
	indexReplayRejected: 0
};
/** Names of the counters, for stable iteration in exports. */
const METRIC_NAMES = Object.keys(counters);
/**
* Increment one counter by a positive integer `delta` (default 1). Unknown
* names and non-positive or fractional deltas are ignored so the hot path never
* throws and the counters stay integral.
*/
function recordMetric(name, delta = 1) {
	if (!Number.isInteger(delta) || delta <= 0) return;
	if (!Object.hasOwn(counters, name)) return;
	counters[name] += delta;
}
/** Immutable snapshot of every counter. */
function metricsSnapshot() {
	return { ...counters };
}
/** Reset every counter; used by tests and an explicit operator action. */
function resetMetrics() {
	for (const name of METRIC_NAMES) counters[name] = 0;
}
/**
* Canonical audit export rows, sorted by metric name. The export carries only
* aggregate counters and a generation timestamp — never request payloads.
*/
function metricsAuditRows(now = Date.now()) {
	const rows = METRIC_NAMES.map((metric) => ({
		metric,
		value: counters[metric]
	})).sort((a, b) => a.metric < b.metric ? -1 : a.metric > b.metric ? 1 : 0);
	return {
		generatedAt: new Date(now).toISOString(),
		rows
	};
}
// src/fsx.ts
/**
* File-system removals with Windows-friendly retry semantics.
*
* `fs.rm` exposes `maxRetries`/`retryDelay` for exactly the transient Windows
* failures that writers hit in practice: EBUSY, EPERM, ENOTEMPTY, EMFILE and
* ENFILE, produced by antivirus scanners, the search indexer, or a child
* process whose handle is released a few milliseconds after exit. Product
* removals used a single attempt, so an uninstall or a staging cleanup could
* fail while the operating system still held a handle that was about to clear.
*
* POSIX ignores the retry budget unless one of those codes appears, so the
* same helper is safe on every platform.
*
* A permanent lock (an ACL, a scanner quarantine, or a process that never
* exits) still fails after the budget. Those failures are wrapped in
* `E_FS_REMOVE_FAILED` with the target, retry budget and a concrete
* remediation, so a caller can show an actionable message instead of a raw
* `EPERM`.
*
* @module dsh-env-runtime/fsx
*/
/** Attempts per removal; five covers a scanner's first pass without stalling. */
const REMOVE_RETRIES = 5;
/** Delay between attempts; Node applies this linearly per retry. */
const REMOVE_RETRY_DELAY_MS = 100;
/** Codes that usually mean a transient share violation on Windows. */
const TRANSIENT_CODES = /* @__PURE__ */ new Set([
	"EBUSY",
	"EPERM",
	"EACCES",
	"ENOTEMPTY",
	"EMFILE",
	"ENFILE"
]);
function removalError(target, error) {
	const code = error.code;
	const transient = code !== void 0 && TRANSIENT_CODES.has(code);
	return new EnvError(ErrorCode.fsRemoveFailed, `cannot remove ${target} after 5 attempts` + (code ? ` (${code})` : "") + (transient ? "; a process, antivirus scanner or ACL still holds it" : ""), {
		cause: error instanceof Error ? error : void 0,
		details: {
			target,
			code,
			retries: 5,
			retryDelayMs: 100,
			transient,
			remediation: transient ? "Close programs using the target, exclude the data directory from antivirus real-time scanning, then retry. A reboot clears a leaked handle." : "Check the path, permissions and free space, then retry."
		}
	});
}
/** Remove one path, retrying transient share violations. */
async function removeTree(target, remover = rm) {
	try {
		await remover(target, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 100
		});
	} catch (error) {
		if (error instanceof EnvError) throw error;
		throw removalError(target, error);
	}
}
/** Remove one file with the same transient-failure policy. */
async function removeFile(target, remover = rm) {
	try {
		await remover(target, {
			force: true,
			maxRetries: 5,
			retryDelay: 100
		});
	} catch (error) {
		if (error instanceof EnvError) throw error;
		throw removalError(target, error);
	}
}
// src/signature.ts
const execFileAsync$2 = promisify(execFile);
/** Size cap for a detached signature file or base64 payload. */
const MAX_SOURCE_SIGNATURE_BYTES = 65536;
/** Hard cap for one signature keyring; bounds per-archive verify attempts. */
const MAX_SIGNATURE_KEYS = 8;
/** Schema name and version of a signed index manifest. */
const INDEX_MANIFEST_SCHEMA = "dsh-env-index-manifest";
const INDEX_MANIFEST_VERSION = 1;
/** Allowed clock skew for a manifest issued slightly in the future. */
const MANIFEST_CLOCK_SKEW_MS = 3e5;
/**
* Default cap for the signed `expiresAt - issuedAt` window. A publisher cannot
* silently sign a decade-long manifest; a longer window needs an explicit
* `maxValidityMs` in the source configuration.
*/
const MANIFEST_MAX_VALIDITY_MS = 2592e6;
/**
* Canonical bytes signed by an index manifest. Publishers and verifiers must
* use this exact line-delimited form; JSON whitespace is not signed.
*/
function indexManifestMessage(fields) {
	return Buffer.from([
		INDEX_MANIFEST_SCHEMA,
		String(1),
		"ed25519-sha256",
		fields.sha256.toLowerCase(),
		fields.issuedAt,
		fields.expiresAt,
		String(fields.sequence),
		fields.url,
		""
	].join("\n"), "utf8");
}
/**
* Parse a PEM SPKI public key or a base64 raw 32-byte Ed25519 key.
* A malformed key is a configuration error, not a transient download error.
*/
function parseSignaturePublicKey(value) {
	const text = value.trim();
	if (!text) throw new EnvError(ErrorCode.signatureInvalid, "signature public key is empty");
	try {
		let key;
		if (text.includes("BEGIN PUBLIC KEY")) key = createPublicKey(text);
		else {
			const raw = Buffer.from(text, "base64");
			if (raw.length !== 32) throw new Error("raw Ed25519 public key must be 32 bytes");
			key = createPublicKey({
				key: {
					kty: "OKP",
					crv: "Ed25519",
					x: raw.toString("base64url")
				},
				format: "jwk"
			});
		}
		if (key.asymmetricKeyType !== "ed25519") throw new Error(`expected an Ed25519 key, got ${key.asymmetricKeyType ?? "unknown"}`);
		return key;
	} catch (error) {
		throw new EnvError(ErrorCode.signatureInvalid, `invalid Ed25519 public key: ${error.message}`);
	}
}
/**
* Keys still trusted at `now`: not revoked and before their `notAfter`. A key
* expires exactly at `notAfter`, matching the manifest `expiresAt` boundary.
*/
function activeSignatureKeys(keys, now = Date.now()) {
	return keys.filter((entry) => !entry.revoked && (entry.notAfter === void 0 || now < entry.notAfter));
}
/**
* Merge `publicKey` and `publicKeys` into one parsed keyring. Any one trusted
* key may verify, which lets a publisher overlap an old and a new key during
* rotation. Structural problems (no key, too many keys, duplicate or malformed
* ids, non-Ed25519 material) fail closed here, both at configuration time and
* before any verification.
*/
function signatureKeyList(spec) {
	const entries = [...spec.publicKey !== void 0 && spec.publicKey.trim() !== "" ? [{ publicKey: spec.publicKey }] : [], ...spec.publicKeys ?? []];
	if (entries.length === 0) throw new EnvError(ErrorCode.signatureInvalid, "signature has no public key");
	if (entries.length > 8) throw new EnvError(ErrorCode.signatureInvalid, `signature trusts more than 8 keys`);
	const seen = /* @__PURE__ */ new Set();
	const seenKeys = /* @__PURE__ */ new Set();
	const revokedIds = /* @__PURE__ */ new Set();
	for (const id of spec.revokedKeyIds ?? []) {
		if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(id)) throw new EnvError(ErrorCode.signatureInvalid, `invalid revoked key id: ${id}`);
		revokedIds.add(id);
	}
	return entries.map((entry) => {
		let id;
		if (entry.id !== void 0) {
			if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(entry.id)) throw new EnvError(ErrorCode.signatureInvalid, `invalid signature key id: ${entry.id}`);
			if (seen.has(entry.id)) throw new EnvError(ErrorCode.signatureInvalid, `duplicate signature key id: ${entry.id}`);
			seen.add(entry.id);
			id = entry.id;
		}
		let notAfter;
		if (entry.notAfter !== void 0) {
			const date = new Date(entry.notAfter);
			if (!Number.isFinite(date.getTime()) || date.toISOString() !== entry.notAfter) throw new EnvError(ErrorCode.signatureInvalid, `signature key notAfter must be a canonical UTC ISO timestamp: ${entry.notAfter}`);
			notAfter = date.getTime();
		}
		const key = parseSignaturePublicKey(entry.publicKey);
		const fingerprint = keyFingerprint(key);
		if (seenKeys.has(fingerprint)) throw new EnvError(ErrorCode.signatureInvalid, "duplicate signature public key");
		seenKeys.add(fingerprint);
		return {
			...id !== void 0 ? { id } : {},
			key,
			revoked: entry.revoked === true || id !== void 0 && revokedIds.has(id),
			...notAfter !== void 0 ? { notAfter } : {}
		};
	});
}
/** Expand the signature URL template; only HTTP(S) is accepted. */
function signatureUrlFor(spec, archiveUrl) {
	const expanded = spec.url.includes("{url}") ? spec.url.replaceAll("{url}", archiveUrl) : spec.url;
	let parsed;
	try {
		parsed = new URL(expanded);
	} catch {
		throw new EnvError(ErrorCode.signatureInvalid, `invalid signature URL template: ${spec.url}`);
	}
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new EnvError(ErrorCode.signatureInvalid, `signature URL must use http or https: ${spec.url}`);
	return parsed.toString();
}
/** Read a response body without ever buffering more than the signature cap. */
async function readSignatureBytes(body) {
	if (!body) return Buffer.alloc(0);
	const reader = body.getReader();
	const chunks = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > 65536) {
				await reader.cancel().catch(() => void 0);
				throw new EnvError(ErrorCode.signatureInvalid, `signature is larger than ${MAX_SOURCE_SIGNATURE_BYTES} bytes`);
			}
			chunks.push(Buffer.from(value));
		}
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat(chunks, total);
}
/** Fetch a detached signature payload with a hard size cap and abort support. */
async function fetchSignaturePayload(url, timeoutMs, signal) {
	const timeout = AbortSignal.timeout(timeoutMs);
	const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
	let response;
	try {
		response = await fetch(url, {
			signal: combined,
			redirect: "follow"
		});
	} catch (error) {
		throw new EnvError(ErrorCode.signatureInvalid, `signature download failed: ${error.message}`);
	}
	if (!response.ok) throw new EnvError(ErrorCode.signatureInvalid, `signature download failed: HTTP ${response.status}`);
	const rawLength = response.headers.get("content-length")?.trim() ?? "";
	const length = /^\d+$/u.test(rawLength) ? Number(rawLength) : void 0;
	if (length !== void 0 && (!Number.isSafeInteger(length) || length > 65536)) throw new EnvError(ErrorCode.signatureInvalid, `signature is larger than ${MAX_SOURCE_SIGNATURE_BYTES} bytes`);
	try {
		return await readSignatureBytes(response.body);
	} catch (error) {
		if (error instanceof EnvError) throw error;
		throw new EnvError(ErrorCode.signatureInvalid, `signature read failed: ${error.message}`);
	}
}
/** Decode a 64-byte raw or base64 detached Ed25519 signature. */
function decodeDetachedSignature(bytes) {
	if (bytes.length === 64) return bytes;
	const text = bytes.toString("utf8").trim();
	if (!text) throw new EnvError(ErrorCode.signatureInvalid, "signature payload is empty");
	const decoded = Buffer.from(text.replace(/\s+/gu, ""), "base64");
	if (decoded.length !== 64) throw new EnvError(ErrorCode.signatureInvalid, "Ed25519 signature must be 64 bytes");
	return decoded;
}
/** Require the canonical UTC ISO form used in a signed manifest. */
function manifestTime(value, field) {
	if (typeof value !== "string") throw new EnvError(ErrorCode.signatureInvalid, `index manifest ${field} must be a string`);
	const date = new Date(value);
	if (!Number.isFinite(date.getTime()) || date.toISOString() !== value) throw new EnvError(ErrorCode.signatureInvalid, `index manifest ${field} must be a canonical UTC ISO timestamp`);
	return value;
}
/** Verify a JSON index manifest and return its freshness metadata. */
function verifyManifestPayload(payload, digest, keys, targetUrl, maxValidityMs) {
	let parsed;
	try {
		parsed = JSON.parse(payload.toString("utf8"));
	} catch (error) {
		throw new EnvError(ErrorCode.signatureInvalid, `index manifest is not valid JSON: ${error.message}`);
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new EnvError(ErrorCode.signatureInvalid, "index manifest must be a JSON object");
	const manifest = parsed;
	if (manifest.schema !== "dsh-env-index-manifest") throw new EnvError(ErrorCode.signatureInvalid, `index manifest schema must be ${INDEX_MANIFEST_SCHEMA}`);
	if (manifest.version !== 1) throw new EnvError(ErrorCode.signatureInvalid, `index manifest version must be 1`);
	if (manifest.algorithm !== "ed25519-sha256") throw new EnvError(ErrorCode.signatureInvalid, `index manifest algorithm must be ed25519-sha256`);
	if (typeof manifest.sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(manifest.sha256)) throw new EnvError(ErrorCode.signatureInvalid, "index manifest sha256 must be 64 lower-case hex characters");
	if (manifest.sha256 !== digest.toString("hex")) throw new EnvError(ErrorCode.signatureInvalid, `index manifest digest does not match ${targetUrl}`);
	if (typeof manifest.sequence !== "number" || !Number.isSafeInteger(manifest.sequence) || manifest.sequence < 0) throw new EnvError(ErrorCode.signatureInvalid, "index manifest sequence must be a non-negative safe integer");
	const issuedAt = manifestTime(manifest.issuedAt, "issuedAt");
	const expiresAt = manifestTime(manifest.expiresAt, "expiresAt");
	const issued = Date.parse(issuedAt);
	const expires = Date.parse(expiresAt);
	if (expires <= issued) throw new EnvError(ErrorCode.signatureInvalid, "index manifest expiresAt must be after issuedAt");
	const maxValidity = maxValidityMs ?? 2592e6;
	if (maxValidity > 0 && expires - issued > maxValidity) throw new EnvError(ErrorCode.signatureInvalid, `index manifest validity window exceeds the ${maxValidity} ms cap; shorten expiresAt or raise maxValidityMs explicitly`);
	if (typeof manifest.signature !== "string") throw new EnvError(ErrorCode.signatureInvalid, "index manifest signature must be a string");
	const detached = Buffer.from(manifest.signature.replace(/\s+/gu, ""), "base64");
	if (detached.length !== 64) throw new EnvError(ErrorCode.signatureInvalid, "Ed25519 signature must be 64 bytes");
	const message = indexManifestMessage({
		sha256: manifest.sha256,
		issuedAt,
		expiresAt,
		sequence: manifest.sequence,
		url: targetUrl
	});
	let matched;
	for (const candidate of keys) {
		let valid = false;
		try {
			valid = verify(null, message, candidate.key, detached);
		} catch (error) {
			throw new EnvError(ErrorCode.signatureInvalid, `signature verification failed: ${error.message}`);
		}
		if (valid) {
			matched = candidate;
			break;
		}
	}
	if (!matched) throw new EnvError(ErrorCode.signatureInvalid, `signature does not match ${targetUrl} (tried ${keys.length} key${keys.length === 1 ? "" : "s"})`);
	const now = Date.now();
	if (expires <= now) throw new EnvError(ErrorCode.signatureInvalid, `index manifest expired at ${expiresAt}`);
	if (issued > now + MANIFEST_CLOCK_SKEW_MS) throw new EnvError(ErrorCode.signatureInvalid, `index manifest issuedAt is in the future: ${issuedAt}`);
	return {
		sequence: manifest.sequence,
		digest: manifest.sha256,
		issuedAt,
		expiresAt,
		...matched.id !== void 0 ? { keyId: matched.id } : {}
	};
}
/** SHA-256 digest of one file as raw bytes, used as the signed message. */
async function sha256Digest(file) {
	const hash = createHash("sha256");
	await pipeline(createReadStream(file), hash);
	return hash.digest();
}
/** SHA-256 fingerprint of a public key's canonical SPKI DER encoding. */
function keyFingerprint(key) {
	const der = key.export({
		type: "spki",
		format: "der"
	});
	return createHash("sha256").update(der).digest("hex");
}
/**
* Stable identity of one parsed key for threshold distinctness. Identity is
* always derived from key material, never from the optional rotation label:
* two labels pointing at the same physical key must count as one signer.
*/
function keyIdentity(entry) {
	return `fp:${keyFingerprint(entry.key)}`;
}
/** Validate the M-of-N threshold policy shared by config and verification. */
function thresholdOf(signature, format) {
	const threshold = signature.threshold ?? 1;
	if (!Number.isInteger(threshold) || threshold < 1 || threshold > 8) throw new EnvError(ErrorCode.signatureInvalid, `threshold must be an integer between 1 and 8`);
	if (threshold > 1 && format !== "raw") throw new EnvError(ErrorCode.signatureInvalid, "threshold above 1 is only valid for raw Ed25519 signatures");
	return threshold;
}
/** Verify a detached Ed25519 signature over a raw SHA-256 digest. */
async function verifyDigestSignature(digest, signature, targetUrl, options) {
	recordMetric("signatureAttempts");
	if (signature.algorithm !== "ed25519-sha256") {
		recordMetric("signatureRejected");
		throw new EnvError(ErrorCode.signatureInvalid, `unsupported signature algorithm: ${String(signature.algorithm)}`);
	}
	const format = signature.format ?? "raw";
	if (format !== "raw" && format !== "manifest") {
		recordMetric("signatureRejected");
		throw new EnvError(ErrorCode.signatureInvalid, `unsupported signature format: ${String(format)}`);
	}
	if (signature.maxValidityMs !== void 0 && format !== "manifest") {
		recordMetric("signatureRejected");
		throw new EnvError(ErrorCode.signatureInvalid, "maxValidityMs is only valid for a manifest index signature");
	}
	const threshold = thresholdOf(signature, format);
	const all = signatureKeyList(signature);
	const now = Date.now();
	recordMetric("keysRevoked", all.filter((entry) => entry.revoked).length);
	recordMetric("keysExpired", all.filter((entry) => !entry.revoked && entry.notAfter !== void 0 && now >= entry.notAfter).length);
	const keys = activeSignatureKeys(all, now);
	if (keys.length === 0) {
		recordMetric("signatureNoActiveKey");
		recordMetric("signatureRejected");
		throw new EnvError(ErrorCode.signatureInvalid, `no active trusted key for ${targetUrl} (all keys revoked or expired)`);
	}
	const payload = await fetchSignaturePayload(signatureUrlFor(signature, targetUrl), options.timeoutMs, options.signal);
	if (format === "manifest") {
		const meta = verifyManifestPayload(payload, digest, keys, targetUrl, signature.maxValidityMs);
		recordMetric("signatureAccepted");
		return meta;
	}
	if (threshold > 1) {
		verifyThresholdBundle(payload, digest, keys, targetUrl, threshold);
		recordMetric("signatureAccepted");
		return;
	}
	const detached = decodeDetachedSignature(payload);
	for (const candidate of keys) {
		let valid = false;
		try {
			valid = verify(null, digest, candidate.key, detached);
		} catch (error) {
			recordMetric("signatureRejected");
			throw new EnvError(ErrorCode.signatureInvalid, `signature verification failed: ${error.message}`);
		}
		if (valid) {
			recordMetric("signatureAccepted");
			return;
		}
	}
	recordMetric("signatureRejected");
	throw new EnvError(ErrorCode.signatureInvalid, `signature does not match ${targetUrl} (tried ${keys.length} key${keys.length === 1 ? "" : "s"})`);
}
/**
* Verify an M-of-N raw signature bundle: a JSON `{ signatures: [{ keyId?,
* signature }] }` payload where at least `threshold` entries must verify with
* distinct active keys. An entry that names a `keyId` only counts when that
* exact active key verifies it.
*/
function verifyThresholdBundle(payload, digest, keys, targetUrl, threshold) {
	let parsed;
	try {
		parsed = JSON.parse(payload.toString("utf8"));
	} catch {
		recordMetric("signatureRejected");
		throw new EnvError(ErrorCode.signatureInvalid, "threshold signature payload is not valid JSON");
	}
	const entries = parsed.signatures;
	if (!Array.isArray(entries) || entries.length === 0) {
		recordMetric("signatureRejected");
		throw new EnvError(ErrorCode.signatureInvalid, "threshold signature payload must carry a non-empty signatures array");
	}
	const verified = /* @__PURE__ */ new Set();
	for (const entry of entries) {
		const record = entry;
		if (typeof record.signature !== "string" || !record.signature.trim()) continue;
		let detached;
		try {
			detached = decodeDetachedSignature(Buffer.from(record.signature, "utf8"));
		} catch {
			continue;
		}
		const namedId = typeof record.keyId === "string" ? record.keyId : void 0;
		for (const candidate of keys) {
			const identity = keyIdentity(candidate);
			if (verified.has(identity)) continue;
			if (namedId !== void 0 && candidate.id !== namedId) continue;
			let valid = false;
			try {
				valid = verify(null, digest, candidate.key, detached);
			} catch {
				valid = false;
			}
			if (valid) {
				verified.add(identity);
				break;
			}
		}
		if (verified.size >= threshold) break;
	}
	if (verified.size < threshold) {
		recordMetric("signatureThresholdFailed");
		recordMetric("signatureRejected");
		throw new EnvError(ErrorCode.signatureInvalid, `signature threshold not met for ${targetUrl} (${verified.size}/${threshold} distinct keys)`);
	}
}
/** Default GPG runner: system `gpg` with a sanitized environment. */
const defaultGpgRunner = async (args, timeoutMs, signal) => {
	try {
		const { stdout, stderr } = await execFileAsync$2("gpg", [...args], {
			timeout: timeoutMs,
			signal,
			windowsHide: true,
			maxBuffer: 4194304,
			env: sanitizeEnv(process.env)
		});
		return {
			code: 0,
			stdout,
			stderr
		};
	} catch (error) {
		const value = error;
		return {
			code: typeof value.code === "number" ? value.code : 1,
			stdout: value.stdout ?? "",
			stderr: value.stderr ?? value.message ?? String(error)
		};
	}
};
/**
* Verify a GPG detached signature over an archive file against a configured
* trusted keyring. Fails closed when `gpg`, the keyring or the signature is
* unavailable or invalid. Only the raw archive format is supported.
*/
async function verifyGpgSignature(file, signature, archiveUrl, options) {
	recordMetric("signatureAttempts");
	recordMetric("gpgAttempts");
	const fail = (message) => {
		recordMetric("gpgFailed");
		recordMetric("signatureRejected");
		throw new EnvError(ErrorCode.signatureInvalid, message);
	};
	if ((signature.format ?? "raw") !== "raw") fail("gpg signatures must use the raw format");
	if (signature.threshold !== void 0 && signature.threshold > 1) fail("gpg signatures do not support a threshold above 1");
	const keyring = signature.gpgKeyring?.trim();
	if (!keyring) fail("gpg signature requires a gpgKeyring trust root");
	const runner = options.gpgRunner ?? defaultGpgRunner;
	const payload = await fetchSignaturePayload(signatureUrlFor(signature, archiveUrl), options.timeoutMs, options.signal);
	const dir = await mkdtemp(join(tmpdir(), "dsh-env-gpg-"));
	try {
		const sigPath = join(dir, "payload.sig");
		await writeFile(sigPath, payload);
		const home = signature.gpgHome?.trim() || join(dir, "home");
		await mkdir(home, { recursive: true });
		const result = await runner([
			"--homedir",
			home,
			"--no-default-keyring",
			"--keyring",
			keyring,
			"--trust-model",
			"always",
			"--batch",
			"--verify",
			sigPath,
			file
		], options.timeoutMs, options.signal);
		if (result.code !== 0) fail(`gpg verification failed for ${archiveUrl}: ${result.stderr.slice(0, 200)}`);
		recordMetric("signatureAccepted");
	} finally {
		await removeTree(dir);
	}
}
/**
* Verify a detached signature over an archive file. `ed25519-sha256` signs the
* SHA-256 digest; `gpg` verifies the file against a trusted keyring. Any failure
* removes the partial archive and fails closed.
*/
async function verifySourceSignature(file, signature, archiveUrl, options) {
	if (signature.algorithm === "gpg") {
		await verifyGpgSignature(file, signature, archiveUrl, options);
		return;
	}
	if ((signature.format ?? "raw") === "manifest") throw new EnvError(ErrorCode.signatureInvalid, "manifest signatures are only supported for version indexes");
	await verifyDigestSignature(await sha256Digest(file), signature, archiveUrl, options);
}
/**
* Verify a detached signature over an in-memory body (for example a version
* index) before the bytes are parsed or cached. A `manifest` signature returns
* its freshness metadata; a `raw` signature returns `undefined`. GPG needs a
* file and is rejected here.
*/
async function verifySourceSignatureBytes(content, signature, targetUrl, options) {
	if (signature.algorithm === "gpg") {
		recordMetric("signatureAttempts");
		recordMetric("signatureRejected");
		throw new EnvError(ErrorCode.signatureInvalid, "gpg signatures are only supported for archive files, not in-memory indexes");
	}
	return verifyDigestSignature(createHash("sha256").update(content).digest(), signature, targetUrl, options);
}
// src/idle-timeout.ts
/** Create an inactivity watchdog; external aborts propagate immediately. */
function idleTimeout(timeoutMs, external) {
	const controller = new AbortController();
	let timedOut = false;
	let timer;
	const onAbort = () => controller.abort(external?.reason);
	if (external) {
		if (external.aborted) controller.abort(external.reason);
		else external.addEventListener("abort", onAbort, { once: true });
	}
	const arm = () => {
		if (controller.signal.aborted) return;
		timer = setTimeout(() => {
			timedOut = true;
			controller.abort(/* @__PURE__ */ new Error(`no data received for ${timeoutMs} ms`));
		}, timeoutMs);
		timer.unref?.();
	};
	arm();
	return {
		signal: controller.signal,
		timedOut: () => timedOut,
		reset: () => {
			if (controller.signal.aborted) return;
			if (timer) clearTimeout(timer);
			arm();
		},
		dispose: () => {
			if (timer) {
				clearTimeout(timer);
				timer = void 0;
			}
			external?.removeEventListener("abort", onAbort);
		}
	};
}
// src/url-safety.ts
/**
* Return true when a string contains a C0 control character or DEL (U+0000 to
* U+001F, U+007F). Shared by URL validators and archive entry guards so the
* forbidden byte set stays identical across runtime inputs without a control
* character regular expression.
*/
function hasControlCharacters(value) {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code <= 31 || code === 127) return true;
	}
	return false;
}
// src/download-errors.ts
/** Thrown when a response body exceeds the caller's byte cap. */
var DownloadTooLarge = class extends Error {
	cap;
	constructor(cap) {
		super(`download exceeded ${cap} bytes`);
		this.cap = cap;
		this.name = "DownloadTooLarge";
	}
};
/** Retryable network failures; a checksum or size failure is decided, not flaky. */
function retryable(error) {
	if (!(error instanceof EnvError)) return false;
	if (error.code === ErrorCode.aborted) return false;
	if (error.code !== ErrorCode.network) return false;
	const details = error.details;
	if (details?.retryable === false) return false;
	const status = details?.status;
	if (typeof status === "number" && status !== 429 && status < 500) return false;
	return true;
}
/** Wait between attempts without ignoring a cancelled caller. */
function pause(ms, signal) {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new EnvError(ErrorCode.aborted, "download aborted"));
			return;
		}
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(new EnvError(ErrorCode.aborted, "download aborted"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}
/** Message used when the destination stream closes before it finished flushing. */
const WRITE_CLOSED_MESSAGE = "write stream closed before finish";
/**
* Errno codes produced by local file operations while a transfer is written.
* Socket/DNS codes (ECONNRESET, ETIMEDOUT, ...) stay network failures; only
* codes a write stream or rename can raise appear here.
*/
const LOCAL_WRITE_CODES = /* @__PURE__ */ new Set([
	"ENOSPC",
	"EDQUOT",
	"EACCES",
	"EPERM",
	"EISDIR",
	"EROFS",
	"ENOENT",
	"ENOTDIR",
	"EEXIST",
	"EIO",
	"EMFILE",
	"ENFILE",
	"EFBIG",
	"ENAMETOOLONG",
	"ELOOP",
	"EBADF",
	"EINVAL",
	"EXDEV",
	"EBUSY"
]);
const DISK_FULL_PATTERN = /no space left on device|not enough space on the disk|enospc|disk full|磁盘空间不足/iu;
/**
* Whether an error reports exhausted storage, either as an errno code or as
* text printed by `tar` on stderr.
*/
function isDiskFullError(error) {
	const code = error?.code;
	if (code === "ENOSPC" || code === "EDQUOT") return true;
	const stderr = error?.stderr;
	const message = error instanceof Error ? error.message : "";
	return DISK_FULL_PATTERN.test(`${message}\n${typeof stderr === "string" ? stderr : ""}`);
}
/**
* Classify a failure raised while writing or publishing the local target file.
*
* Returns `E_DISK_FULL` for exhausted storage, `E_FS_WRITE_FAILED` for other
* local write errors (permissions, a directory in the way, a writer closed
* before finish), and `undefined` for network/stream errors that must keep the
* retryable `E_NETWORK` meaning.
*/
function localWriteError(error) {
	if (error instanceof Error && error.message === "write stream closed before finish") return new EnvError(ErrorCode.fsWrite, `download could not write the local file: ${error.message}`);
	const code = error?.code;
	if (typeof code !== "string" || !LOCAL_WRITE_CODES.has(code)) return void 0;
	if (isDiskFullError(error)) return new EnvError(ErrorCode.diskFull, `download failed: no space left on device (${code})`, { cause: error });
	return new EnvError(ErrorCode.fsWrite, `download could not write the local file (${code}): ${error.message}`, { cause: error });
}
/**
* Whether a failed source attempt ends the whole install instead of falling
* through to the next mirror: a cancelled caller, a full disk, or an unwritable
* local destination would fail identically for every remaining source.
*/
function isFatalTransferError(error, aborted) {
	if (aborted) return true;
	if (!(error instanceof EnvError)) return false;
	return error.code === ErrorCode.aborted || error.code === ErrorCode.diskFull || error.code === ErrorCode.fsWrite;
}
// src/versions.ts
const SEMVER = /v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\+[0-9A-Za-z.-]+)?/;
/** Extract the first semantic version from text. */
function parseVersion(text) {
	return text.match(SEMVER)?.[1];
}
const NAME_PATTERNS = {
	java: /(?:jdk|java)[-_\s]?v?(\d+(?:\.\d+){0,2})(?:$|[-_\s])/iu,
	python: /^python[-_\s]?v?((?:\d+\.\d+(?:\.\d+)?)|\d{2,3})(?:$|[-_\s])/iu,
	go: /^go[-_\s]?v?(\d+(?:\.\d+){0,2})(?:$|[-_\s])/iu,
	gradle: /^gradle[-_\s]?v?(\d+(?:\.\d+){1,2})(?:$|[-_\s])/iu,
	maven: /^(?:apache-)?maven[-_\s]?v?(\d+(?:\.\d+){1,2})(?:$|[-_\s])/iu
};
/**
* Read a version from a vendor directory name that is not full semver.
* Java `jdk-17`, Python `python310`/`python27` and Go `go1.22` are common
* layouts; the family is explicit so arbitrary numeric folder names are never
* guessed as versions. Full semver always wins and is handled by
* {@link parseVersion}.
*/
function parseVersionName(name, runtimeId) {
	const exact = parseVersion(name);
	if (exact) return exact;
	if (!runtimeId) return void 0;
	const match = NAME_PATTERNS[runtimeId.toLowerCase()]?.exec(name.trim());
	if (!match?.[1]) return void 0;
	const raw = match[1];
	const parts = raw.split(".");
	if (parts.length === 3) return raw;
	if (parts.length === 2) return `${raw}.0`;
	if (runtimeId.toLowerCase() === "python") {
		if (raw.length === 2) return `${raw[0]}.${raw[1]}.0`;
		if (raw.length === 3) return `${raw[0]}.${raw.slice(1)}.0`;
	}
	return `${raw}.0.0`;
}
/** Compare two semantic versions; returns -1, 0 or 1. */
function compareVersions(a, b) {
	const split = (value) => {
		let text = value.trim().replace(/^v/iu, "");
		const plus = text.indexOf("+");
		if (plus >= 0) text = text.slice(0, plus);
		const dash = text.indexOf("-");
		const coreText = dash >= 0 ? text.slice(0, dash) : text;
		const preText = dash >= 0 ? text.slice(dash + 1) : "";
		return {
			core: coreText.split(".").map((part) => Number.parseInt(part, 10) || 0),
			pre: preText ? preText.split(".") : []
		};
	};
	const compareIdentifier = (left, right) => {
		const leftNumeric = /^\d+$/u.test(left);
		const rightNumeric = /^\d+$/u.test(right);
		if (leftNumeric && rightNumeric) {
			const diff = Number(left) - Number(right);
			return diff === 0 ? 0 : diff > 0 ? 1 : -1;
		}
		if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
		if (left === right) return 0;
		return left > right ? 1 : -1;
	};
	const left = split(a);
	const right = split(b);
	for (let index = 0; index < 3; index += 1) {
		const diff = (left.core[index] ?? 0) - (right.core[index] ?? 0);
		if (diff !== 0) return diff > 0 ? 1 : -1;
	}
	if (left.pre.length === 0 && right.pre.length === 0) return 0;
	if (left.pre.length === 0) return 1;
	if (right.pre.length === 0) return -1;
	for (let index = 0; index < Math.max(left.pre.length, right.pre.length); index += 1) {
		const leftPart = left.pre[index];
		const rightPart = right.pre[index];
		if (leftPart === void 0) return -1;
		if (rightPart === void 0) return 1;
		const diff = compareIdentifier(leftPart, rightPart);
		if (diff !== 0) return diff;
	}
	return 0;
}
/** Sort versions from newest to oldest. */
function sortVersions(rows) {
	return [...rows].sort((a, b) => compareVersions(b.version, a.version));
}
function padVersion(value) {
	const parts = value.replace(/^v/iu, "").split(".");
	if (parts.length > 3 || parts.some((part) => !/^\d+$/u.test(part))) return void 0;
	while (parts.length < 3) parts.push("0");
	return parts.join(".");
}
/** Parse one npm-style range token; `undefined` means the token is not a range. */
function rangeToken(token) {
	const wildcard = /^(\d+)(?:\.(\d+))?\.[x*]$/iu.exec(token);
	if (wildcard) {
		const major = Number(wildcard[1]);
		const minor = wildcard[2];
		const low = `${major}.${minor ?? "0"}.0`;
		const high = minor === void 0 ? `${major + 1}.0.0` : `${major}.${Number(minor) + 1}.0`;
		return [{
			op: ">=",
			version: low
		}, {
			op: "<",
			version: high
		}];
	}
	if (token === "*" || token === "x") return [];
	const caret = /^(\^|~)(\d+(?:\.\d+){0,2})$/u.exec(token);
	if (caret) {
		const low = padVersion(caret[2]);
		if (!low) return void 0;
		const [major, minor, patch] = low.split(".").map(Number);
		const specified = caret[2].split(".").length;
		let high;
		if (caret[1] === "~") high = specified >= 2 ? `${major}.${minor + 1}.0` : `${major + 1}.0.0`;
		else if (major > 0) high = `${major + 1}.0.0`;
		else if (minor > 0) high = `0.${minor + 1}.0`;
		else if (specified >= 3) high = `0.0.${patch + 1}`;
		else if (specified === 2) high = "0.1.0";
		else high = "1.0.0";
		return [{
			op: ">=",
			version: low
		}, {
			op: "<",
			version: high
		}];
	}
	const comparator = /^(>=|<=|>|<|=)?v?(\d+(?:\.\d+){0,2})$/u.exec(token);
	if (!comparator) return void 0;
	const version = padVersion(comparator[2]);
	if (!version) return void 0;
	return [{
		op: comparator[1] ?? "=",
		version
	}];
}
/** compile a whitespace/comma separated range, or `undefined` when malformed. */
function compileRange(request) {
	const hyphen = /^(\d+(?:\.\d+){0,2})\s+-\s+(\d+(?:\.\d+){0,2})$/u.exec(request);
	let tokens;
	if (hyphen) {
		const upper = hyphen[2].split(".").map(Number);
		const major = upper[0];
		const minor = upper[1];
		const upperComparator = upper.length === 3 ? `<=${hyphen[2]}` : upper.length === 2 ? `<${major}.${(minor ?? 0) + 1}.0` : `<${major + 1}.0.0`;
		tokens = [`>=${hyphen[1]}`, upperComparator];
	} else tokens = request.split(/[\s,]+/u).filter(Boolean);
	if (tokens.length === 0) return void 0;
	const comparators = [];
	for (const token of tokens) {
		const parsed = rangeToken(token);
		if (!parsed) return void 0;
		comparators.push(...parsed);
	}
	return (version) => comparators.every(({ op, version: target }) => {
		const diff = compareVersions(version, target);
		if (op === ">=") return diff >= 0;
		if (op === ">") return diff > 0;
		if (op === "<=") return diff <= 0;
		if (op === "<") return diff < 0;
		return diff === 0;
	});
}
/** Resolve `20.11.0`, `20.x`, `lts`, `latest` or a channel against candidate rows. */
function selectVersion(rows, request, options = {}) {
	const wanted = request.trim().toLowerCase();
	if (!wanted) return void 0;
	const sorted = sortVersions([...rows]);
	const stable = (row) => options.prerelease === true || !row.version.includes("-");
	const exact = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(wanted);
	if (exact) {
		const version = exact[1];
		const row = sorted.find((item) => item.version === version);
		return row ? {
			row,
			matchedBy: "exact"
		} : void 0;
	}
	if (wanted === "latest") {
		const row = sorted.find((item) => stable(item) && (!item.channel || item.channel === "latest"));
		return row ? {
			row,
			matchedBy: "latest"
		} : void 0;
	}
	if (wanted === "lts" || wanted === "lts/*") {
		const row = sorted.find((item) => stable(item) && item.lts !== void 0 && item.lts !== false);
		return row ? {
			row,
			matchedBy: "lts"
		} : void 0;
	}
	if (wanted === "stable") {
		const row = sorted.find((item) => stable(item));
		return row ? {
			row,
			matchedBy: "stable"
		} : void 0;
	}
	if (/^[a-z][a-z0-9-]*$/.test(wanted) && wanted !== "x") {
		const row = sorted.find((item) => (item.channel ?? "").toLowerCase() === wanted);
		return row ? {
			row,
			matchedBy: "channel"
		} : void 0;
	}
	const prefix = wanted.replace(/^v/, "").replace(/[.*x]$/, "").replace(/\.$/, "");
	if (/^\d+(?:\.\d+)?$/.test(prefix)) {
		const row = sorted.find((item) => stable(item) && item.version.startsWith(`${prefix}.`));
		if (row) return {
			row,
			matchedBy: "prefix"
		};
		return;
	}
	const range = compileRange(wanted);
	if (range) {
		const row = sorted.find((item) => stable(item) && range(item.version));
		if (row) return {
			row,
			matchedBy: "range"
		};
	}
}
// src/platform.ts
const execFileAsync$1 = promisify(execFile);
const WINDOWS = process.platform === "win32";
const EXE = WINDOWS ? ".exe" : "";
/** Numeric major component of a semantic version, if one can be parsed. */
function majorOf(version) {
	if (!version) return void 0;
	const parsed = parseVersion(version);
	if (!parsed) return void 0;
	const major = Number.parseInt(parsed.split(".")[0] ?? "", 10);
	return Number.isFinite(major) ? major : void 0;
}
// src/archive.ts
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu;
/**
* Reject archive member names that could escape the staging directory or, on
* Windows, resolve to a device/alternate-data-stream path. The `windows` flag
* is injectable so POSIX tests can exercise the Windows rules deterministically.
*/
function assertSafeEntryName(name, windows = process.platform === "win32") {
	const normalized = name.replace(/\\/g, "/");
	if (!normalized || normalized.includes("\0")) throw new EnvError(ErrorCode.archiveUnsafe, `unsafe archive entry: ${JSON.stringify(name)}`);
	if (hasControlCharacters(normalized)) throw new EnvError(ErrorCode.archiveUnsafe, `unsafe archive entry with control characters: ${JSON.stringify(name)}`);
	if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) throw new EnvError(ErrorCode.archiveUnsafe, `absolute archive entry: ${name}`);
	const parts = normalized.split("/");
	if (parts.some((part) => part === "..")) throw new EnvError(ErrorCode.archiveUnsafe, `parent-directory entry: ${name}`);
	if (!windows) return;
	for (const part of parts) {
		if (!part || part === ".") continue;
		if (part.endsWith(".") || part.endsWith(" ")) throw new EnvError(ErrorCode.archiveUnsafe, `unsafe archive entry (Windows trailing dot or space): ${JSON.stringify(name)}`);
		if (part.includes(":")) throw new EnvError(ErrorCode.archiveUnsafe, `unsafe archive entry (Windows drive or alternate data stream): ${JSON.stringify(name)}`);
		const dot = part.indexOf(".");
		const base = (dot < 0 ? part : part.slice(0, dot)).trimEnd();
		if (WINDOWS_RESERVED_NAME.test(base)) throw new EnvError(ErrorCode.archiveUnsafe, `unsafe archive entry (Windows reserved device name): ${JSON.stringify(name)}`);
	}
}
async function listArchiveEntries(archive, run = execFileAsync$1) {
	const args = archive.endsWith(".zip") ? ["-tf", archive] : ["-tzf", archive];
	try {
		const { stdout } = await run("tar", args, {
			windowsHide: true,
			timeout: 3e5,
			maxBuffer: 16777216,
			env: sanitizeEnv(process.env)
		});
		return stdout.split(/\r?\n/).filter((line) => line.length > 0);
	} catch (error) {
		if (error instanceof EnvError) throw error;
		throw new EnvError(ErrorCode.providerFailed, `cannot list archive ${basename(archive)}: ${error.message}`, { cause: error });
	}
}
async function assertSafeArchive(archive, run = execFileAsync$1) {
	for (const name of await listArchiveEntries(archive, run)) assertSafeEntryName(name);
}
/** Whether a link at `linkPath` whose raw target is `link` leaves `root`. */
function symlinkEscapes(root, linkPath, link) {
	if (isAbsolute(link)) return true;
	const base = resolve(root);
	const target = resolve(dirname(linkPath), link);
	return target === base || !target.startsWith(`${base}${sep}`);
}
/** Reject symlinks whose resolved target lies outside the staging directory. */
async function assertContainedSymlinks(root) {
	const base = resolve(root);
	const walk = async (dir) => {
		for (const name of await readdir(dir)) {
			const full = join(dir, name);
			const info = await lstat(full);
			if (info.isSymbolicLink()) {
				const link = await readlink(full);
				if (symlinkEscapes(base, full, link)) throw new EnvError(ErrorCode.archiveUnsafe, `symlink escapes staging directory: ${name} -> ${link}`);
				continue;
			}
			if (info.isDirectory()) await walk(full);
		}
	};
	await walk(base);
}
/** Extract an archive into `target` and strip a single top-level directory. */
async function extractArchive(archive, target, options = {}) {
	const run = options.run ?? execFileAsync$1;
	const remove = options.remove ?? removeTree;
	await assertSafeArchive(archive, run);
	await mkdir(dirname(target), { recursive: true });
	const staging = await mkdtemp(join(dirname(target), `.${basename(target)}.staging-`));
	try {
		await run("tar", archive.endsWith(".zip") ? [
			"-xf",
			archive,
			"-C",
			staging
		] : [
			"-xzf",
			archive,
			"-C",
			staging
		], {
			windowsHide: true,
			timeout: 3e5,
			env: sanitizeEnv(process.env)
		});
		await assertContainedSymlinks(staging);
		const entries = await readdir(staging);
		if (entries.length === 1 && entries[0]) {
			const inner = join(staging, entries[0]);
			if ((await stat(inner)).isDirectory()) {
				await rename(inner, target);
				await remove(staging).catch(() => void 0);
				return;
			}
		}
		await rename(staging, target);
	} catch (error) {
		let cleanupError;
		try {
			await remove(staging);
		} catch (cleanup) {
			cleanupError = cleanup;
		}
		const cleanupNote = cleanupError === void 0 ? "" : `; staging cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`;
		if (error instanceof EnvError) {
			if (cleanupNote === "") throw error;
			throw new EnvError(error.code, `${error.message}${cleanupNote}`, {
				...error.details === void 0 ? {} : { details: error.details },
				cause: error
			});
		}
		if (isDiskFullError(error)) throw new EnvError(ErrorCode.diskFull, `extract failed: no space left on device (${basename(archive)})${cleanupNote}`, { cause: error instanceof Error ? error : void 0 });
		throw new EnvError(ErrorCode.providerFailed, `extract failed: ${error.message}${cleanupNote}`);
	}
}
// src/download.ts
/**
* Free-space reserve for chunked responses whose total size is unknown.
* Known-length downloads compare against the announced length; unknown ones
* keep this safety margin so a response without Content-Length cannot consume
* the last bytes of the destination volume before failing.
*/
const UNKNOWN_LENGTH_FREE_RESERVE_BYTES = 16777216;
/** Bytes written between free-space probes during an unknown-length transfer. */
const DISK_MONITOR_INTERVAL_BYTES = 4194304;
/** Hash one file with SHA-256. */
async function sha256File(file) {
	const hash = createHash("sha256");
	await pipeline(createReadStream(file), hash);
	return hash.digest("hex");
}
/** Hash one file with SHA-512, used by npm registry integrity metadata. */
async function sha512File(file) {
	const hash = createHash("sha512");
	await pipeline(createReadStream(file), hash);
	return hash.digest("hex");
}
/** Stable `.part` path for one URL and target, so different sources never mix bytes. */
function partialPath(url, target) {
	return `${target}.${createHash("sha1").update(url).digest("hex").slice(0, 12)}.part`;
}
/** Derive a safe cache filename from a URL, ignoring query and fragment. */
function archiveNameFor(url, fallback) {
	let name = "";
	try {
		name = new URL(url).pathname.split("/").pop() ?? "";
	} catch {
		name = url.split(/[?#]/u)[0]?.split("/").pop() ?? "";
	}
	const safe = name.trim();
	if (!safe || safe === "." || safe === ".." || safe.includes("/") || safe.includes("\\")) return fallback;
	return safe;
}
/** Parse a non-negative safe-integer Content-Length; malformed values mean "unknown". */
function parseContentLength(header) {
	const text = header?.trim();
	if (!text || !/^\d+$/u.test(text)) return void 0;
	const value = Number(text);
	return Number.isSafeInteger(value) ? value : void 0;
}
/** Strictly parse a single-range `Content-Range`; malformed values return undefined. */
function parseContentRange(header) {
	const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/iu.exec(header?.trim() ?? "");
	if (!match) return void 0;
	const start = Number(match[1]);
	const end = Number(match[2]);
	if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return void 0;
	if (match[3] === "*") return {
		start,
		end
	};
	const total = Number(match[3]);
	if (!Number.isSafeInteger(total) || total <= end) return void 0;
	return {
		start,
		end,
		total
	};
}
/** Display label for transfer messages: strips query/fragment credentials from the URL. */
function transferLabel(url) {
	return archiveNameFor(url, "download");
}
/** Remove stale or oversized `.part` files in one cache directory; returns deleted count. */
async function sweepPartials(dir, options = {}) {
	let names;
	try {
		names = await readdir(dir);
	} catch {
		return 0;
	}
	let removed = 0;
	await Promise.all(names.filter((name) => name.endsWith(".part")).map(async (name) => {
		const file = join(dir, name);
		try {
			const info = await stat(file);
			const tooOld = options.maxAgeMs !== 0 && Date.now() - info.mtimeMs > (options.maxAgeMs ?? 864e5);
			const tooLarge = options.maxBytes !== 0 && info.size > (options.maxBytes ?? 0x40000000);
			if (info.isFile() && (tooOld || tooLarge)) {
				await removeFile(file);
				removed += 1;
			}
		} catch {}
	}));
	return removed;
}
/**
* Create the destination directory before a transfer starts. Pure local
* failures are classified like write failures; anything else propagates
* unchanged.
*/
async function ensureTargetDir(dir) {
	try {
		await mkdir(dir, { recursive: true });
	} catch (error) {
		const local = localWriteError(error);
		if (local) throw local;
		throw error;
	}
}
/**
* Move a finished `.part` file onto its final target, replacing an older file.
* Failures from the local rename are classified like write failures (a missing
* part file or a rename across volumes); an `E_FS_REMOVE_FAILED` raised while
* clearing the old target already carries its own actionable contract and is
* rethrown unchanged.
*/
async function publishPartial(part, target) {
	try {
		await rename(part, target);
		return;
	} catch (error) {
		const code = error.code;
		let needsFallback = typeof code === "string" && (/* @__PURE__ */ new Set([
			"EEXIST",
			"EPERM",
			"EACCES",
			"EISDIR",
			"ENOTEMPTY",
			"EBUSY"
		])).has(code);
		if (needsFallback) try {
			await stat(target);
		} catch {
			needsFallback = false;
		}
		if (!needsFallback) {
			const local = localWriteError(error);
			if (local) throw local;
			throw error;
		}
		try {
			await removeFile(target);
			await rename(part, target);
		} catch (retryError) {
			const local = localWriteError(retryError);
			if (local) throw local;
			throw retryError;
		}
	}
}
/** Free bytes available to the current user under `dir`, or `undefined` when unknown. */
async function defaultDiskFree(dir) {
	try {
		const stats = await statfs(dir);
		const free = Number(stats.bavail) * Number(stats.bsize);
		return Number.isFinite(free) ? free : void 0;
	} catch {
		return;
	}
}
/**
* Download a URL to a file and return its size. Supports HTTP Range resume,
* bounded retries with resume, and a streaming byte cap.
*
* A retry reuses the `.part` file when a checksum is known, so a dropped
* connection costs one round trip instead of the whole archive. `maxBytes`
* protects the disk from a server that keeps streaming: the cap is enforced
* per chunk, not after the file grew to its final size.
*/
async function download(url, target, options) {
	if (hasControlCharacters(url)) throw new EnvError(ErrorCode.valueInvalid, "download URL must not contain control characters");
	let parsedUrl;
	try {
		parsedUrl = new URL(url);
	} catch {
		throw new EnvError(ErrorCode.valueInvalid, "download URL must be an absolute URL");
	}
	if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:" || parsedUrl.hostname.length === 0) throw new EnvError(ErrorCode.valueInvalid, "download URL must use http or https");
	const attempts = 1 + Math.max(0, Math.floor(options.retries ?? 0));
	const retryDelayMs = options.retryDelayMs ?? 300;
	let lastError;
	for (let attempt = 0; attempt < attempts; attempt += 1) try {
		return await downloadOnce(url, target, options);
	} catch (error) {
		lastError = error;
		if (!retryable(error) || attempt + 1 >= attempts) throw error;
		options.onProgress?.(0, void 0);
		await pause(retryDelayMs * (attempt + 1), options.signal);
	}
	throw lastError;
}
/**
* Pipe a response body into the target file while keeping every byte the
* client already accepted when the body fails mid-stream.
*
* `stream.pipeline` destroys the destination on the first error, which drops
* chunks that were handed to the write stream but not yet flushed to disk; the
* `.part` file then stays empty even though the transfer received data, so the
* next attempt has to download those bytes again. Here a source error ends the
* transform and waits for the write stream to finish flushing before the error
* is reported. A local failure (cap violation, disk error) still destroys the
* writer so a rejected file is never kept.
*
* @param source response body stream
* @param transform byte-counting transform between source and writer
* @param writer `.part` or target file write stream
* @returns resolves once the writer finished; rejects with the first error
*   after the bytes accepted so far have been flushed or discarded
*/
function pipeResponseToFile(source, transform, writer) {
	return new Promise((resolve, reject) => {
		let settled = false;
		let failure;
		let sourceEnded = false;
		const settle = (error) => {
			if (settled) return;
			settled = true;
			if (error === void 0) resolve();
			else reject(error);
		};
		const fail = (error, flush) => {
			if (settled) return;
			const first = failure === void 0;
			if (first) {
				failure = { error };
				source.unpipe(transform);
				source.destroy();
			}
			if (!flush) {
				transform.destroy();
				writer.destroy();
			} else if (first && !transform.writableEnded) transform.end();
		};
		source.on("end", () => {
			sourceEnded = true;
		});
		source.on("error", (error) => fail(error, true));
		source.on("close", () => {
			if (!sourceEnded && failure === void 0) fail(/* @__PURE__ */ new Error("response stream closed before end"), true);
		});
		transform.on("error", (error) => fail(error, false));
		writer.on("error", (error) => fail(error, false));
		writer.on("finish", () => settle(failure?.error));
		writer.on("close", () => {
			if (failure !== void 0) settle(failure.error);
			else if (!writer.writableFinished) settle(/* @__PURE__ */ new Error(WRITE_CLOSED_MESSAGE));
		});
		source.pipe(transform).pipe(writer);
	});
}
/** One attempt; the caller owns retry policy. */
async function downloadOnce(url, target, options) {
	const watchdog = idleTimeout(options.timeoutMs, options.signal);
	const signal = watchdog.signal;
	const label = transferLabel(url);
	const cap = options.maxBytes !== void 0 && options.maxBytes > 0 ? options.maxBytes : void 0;
	const window = options.timeoutMs >= 1e3 ? `${Math.round(options.timeoutMs / 1e3)}s` : `${options.timeoutMs}ms`;
	const stalled = () => new EnvError(ErrorCode.network, `download stalled: no data received for ${window}`);
	try {
		const resume = options.resume !== false;
		const part = resume ? partialPath(url, target) : target;
		await ensureTargetDir(dirname(target));
		let start = 0;
		if (resume && !options.expectedSha256 && !options.expectedSha512) await removeFile(part);
		else if (resume) try {
			const info = await stat(part);
			const tooOld = info.isFile() && options.partialMaxAgeMs !== 0 && Date.now() - info.mtimeMs > (options.partialMaxAgeMs ?? 864e5);
			const tooLarge = info.isFile() && (options.partialMaxBytes !== 0 && info.size > (options.partialMaxBytes ?? 0x40000000) || cap !== void 0 && info.size > cap);
			if (info.isFile() && !tooOld && !tooLarge) start = info.size;
			else await removeFile(part);
		} catch {}
		else await removeFile(part);
		const request = async (from) => {
			watchdog.reset();
			try {
				const headers = { "accept-encoding": "identity" };
				if (from > 0) headers.range = `bytes=${from}-`;
				const response = await fetch(url, {
					signal,
					redirect: "follow",
					headers
				});
				watchdog.reset();
				return response;
			} catch (error) {
				if (options.signal?.aborted) throw new EnvError(ErrorCode.aborted, "download aborted");
				if (watchdog.timedOut()) throw stalled();
				throw new EnvError(ErrorCode.network, `download failed: ${error.message}`);
			}
		};
		const restart = async (response) => {
			await response.body?.cancel();
			start = 0;
			await removeFile(part);
			return request(0);
		};
		const freeSpace = Promise.resolve().then(() => (options.diskFree ?? defaultDiskFree)(dirname(part))).catch(() => void 0);
		let response = await request(start);
		if (response.status === 416 && start > 0) response = await restart(response);
		if (!response.ok || !response.body) throw new EnvError(ErrorCode.network, `download failed: HTTP ${response.status}`, { details: { status: response.status } });
		if (response.status === 206 && start > 0) {
			const range = parseContentRange(response.headers.get("content-range"));
			if (!range || range.start !== start || range.total !== void 0 && range.end !== range.total - 1) {
				response = await restart(response);
				if (!response.ok || !response.body) throw new EnvError(ErrorCode.network, `download failed: HTTP ${response.status}`, { details: { status: response.status } });
			}
		} else if (response.status === 200 && start > 0) start = 0;
		if (response.status === 206) {
			const range = parseContentRange(response.headers.get("content-range"));
			if (!(range !== void 0 && range.start === start && (start > 0 ? range.total === void 0 || range.end === range.total - 1 : range.total !== void 0 && range.end === range.total - 1))) {
				await response.body?.cancel();
				throw new EnvError(ErrorCode.network, `download refused an invalid partial response for ${label}`, { details: {
					status: 206,
					retryable: false
				} });
			}
		}
		const encoding = response.headers.get("content-encoding")?.trim().toLowerCase();
		if (encoding && encoding !== "identity") {
			await response.body?.cancel();
			throw new EnvError(ErrorCode.network, `download refused compressed response for ${label}: content-encoding ${encoding} (raw archive bytes required)`, { details: {
				status: response.status,
				contentEncoding: encoding,
				retryable: false
			} });
		}
		const length = parseContentLength(response.headers.get("content-length"));
		const total = length === void 0 ? void 0 : start + length;
		let monitorDisk = false;
		if (length !== void 0) {
			const free = await freeSpace;
			if (free !== void 0 && free < length) {
				await response.body?.cancel();
				throw new EnvError(ErrorCode.diskFull, `not enough disk space for ${label}: need ${length} bytes, ${Math.max(0, Math.floor(free))} free`);
			}
		} else {
			const free = await freeSpace;
			if (free !== void 0 && free < UNKNOWN_LENGTH_FREE_RESERVE_BYTES) {
				await response.body?.cancel();
				throw new EnvError(ErrorCode.diskFull, `not enough disk space for ${label}: size unknown, need at least ${UNKNOWN_LENGTH_FREE_RESERVE_BYTES} bytes free, ${Math.max(0, Math.floor(free))} free`);
			}
			monitorDisk = free !== void 0;
		}
		const body = Readable.fromWeb(response.body);
		const probeDisk = options.diskFree ?? defaultDiskFree;
		const unknownLengthDiskFull = (free) => new EnvError(ErrorCode.diskFull, `not enough disk space for ${label}: size unknown, need at least ${UNKNOWN_LENGTH_FREE_RESERVE_BYTES} bytes free, ${Math.max(0, Math.floor(free))} free`);
		let received = start;
		let lastReport = 0;
		let lastDiskProbe = start;
		const transform = new Transform({ transform(chunk, _encoding, callback) {
			watchdog.reset();
			received += chunk.length;
			if (cap !== void 0 && received > cap) {
				callback(new DownloadTooLarge(cap));
				return;
			}
			const now = Date.now();
			if (options.onProgress && now - lastReport >= 500) {
				lastReport = now;
				options.onProgress(received, total);
			}
			if (!monitorDisk || received - lastDiskProbe < DISK_MONITOR_INTERVAL_BYTES) {
				callback(null, chunk);
				return;
			}
			lastDiskProbe = received;
			Promise.resolve().then(() => probeDisk(dirname(part))).then((free) => {
				if (free === void 0) {
					monitorDisk = false;
					callback(null, chunk);
					return;
				}
				callback(free < UNKNOWN_LENGTH_FREE_RESERVE_BYTES ? unknownLengthDiskFull(free) : null, chunk);
			}, () => {
				monitorDisk = false;
				callback(null, chunk);
			});
		} });
		try {
			await pipeResponseToFile(body, transform, createWriteStream(part, { flags: start > 0 ? "a" : "w" }));
		} catch (error) {
			if (error instanceof DownloadTooLarge) {
				await removeFile(part);
				throw new EnvError(ErrorCode.valueInvalid, `download exceeded ${error.cap} bytes for ${label}; raise downloadMaxBytes or fix the source`);
			}
			if (error instanceof EnvError && error.code === ErrorCode.diskFull) {
				await removeFile(part).catch(() => void 0);
				throw error;
			}
			if (watchdog.timedOut()) throw stalled();
			if (options.signal?.aborted) throw new EnvError(ErrorCode.aborted, "download aborted");
			const local = localWriteError(error);
			if (local) throw local;
			throw new EnvError(ErrorCode.network, `download interrupted: ${error.message}`);
		}
		watchdog.dispose();
		options.onProgress?.(received, total);
		const info = await stat(part);
		if (options.expectedSha256) {
			const actual = await sha256File(part);
			if (actual.toLowerCase() !== options.expectedSha256.toLowerCase()) {
				await removeFile(part);
				throw new EnvError(ErrorCode.checksumMismatch, `checksum mismatch for ${label}: expected ${options.expectedSha256}, got ${actual}`);
			}
		}
		if (options.expectedSha512) {
			const actual = await sha512File(part);
			if (actual.toLowerCase() !== options.expectedSha512.toLowerCase()) {
				await removeFile(part);
				throw new EnvError(ErrorCode.checksumMismatch, `checksum mismatch for ${label}: expected ${options.expectedSha512}, got ${actual}`);
			}
		}
		if (options.signature) try {
			await verifySourceSignature(part, options.signature, url, {
				timeoutMs: options.timeoutMs,
				signal: options.signal
			});
		} catch (error) {
			await removeFile(part);
			throw error;
		}
		if (part !== target) await publishPartial(part, target);
		return info.size;
	} finally {
		watchdog.dispose();
	}
}
/**
* Sweep a runtime download cache.
*
* Two leaks are possible and both are bounded here: stale `.part` files from
* interrupted downloads, and complete archives left behind when a process died
* between download and extraction. `maxTotalBytes` evicts oldest-first but
* never touches a file younger than `minAgeMs`, so two concurrent installs of
* different versions cannot delete each other's fresh archive.
*/
async function sweepCache(dir, options = {}) {
	let names;
	try {
		names = await readdir(dir);
	} catch {
		return {
			removed: 0,
			bytes: 0
		};
	}
	const survivors = [];
	let removed = 0;
	let bytes = 0;
	await Promise.all(names.map(async (name) => {
		const file = join(dir, name);
		try {
			const info = await lstat(file);
			if (!info.isFile()) return;
			const age = Date.now() - info.mtimeMs;
			const tooOld = options.maxAgeMs !== 0 && age > (options.maxAgeMs ?? 864e5);
			const tooLarge = options.maxBytes !== 0 && info.size > (options.maxBytes ?? 0x40000000);
			if (tooOld || tooLarge) {
				await removeFile(file);
				removed += 1;
				bytes += info.size;
				return;
			}
			survivors.push({
				file,
				size: info.size,
				mtimeMs: info.mtimeMs
			});
		} catch {}
	}));
	const cap = options.maxTotalBytes ?? 0;
	if (cap <= 0) return {
		removed,
		bytes
	};
	const minAge = options.minAgeMs ?? 6e5;
	const total = survivors.reduce((sum, item) => sum + item.size, 0);
	if (total <= cap) return {
		removed,
		bytes
	};
	let excess = total - cap;
	for (const item of survivors.sort((left, right) => left.mtimeMs - right.mtimeMs)) {
		if (excess <= 0) break;
		if (Date.now() - item.mtimeMs < minAge) continue;
		await removeFile(item.file).catch(() => void 0);
		removed += 1;
		bytes += item.size;
		excess -= item.size;
	}
	return {
		removed,
		bytes
	};
}
// src/adapters.ts
const COMMANDS = {
	nvm: "nvm",
	fnm: "fnm",
	volta: "volta",
	sdkman: "sdk",
	pyenv: "pyenv",
	"pyenv-win": "pyenv",
	gvm: "gvm",
	rustup: "rustup"
};
const COMMAND_ENV = {
	nvm: "DSH_ENV_NVM_BIN",
	fnm: "DSH_ENV_FNM_BIN",
	volta: "DSH_ENV_VOLTA_BIN",
	sdkman: "DSH_ENV_SDKMAN_BIN",
	pyenv: "DSH_ENV_PYENV_BIN",
	"pyenv-win": "DSH_ENV_PYENV_WIN_BIN",
	gvm: "DSH_ENV_GVM_BIN",
	rustup: "DSH_ENV_RUSTUP_BIN"
};
/** Environment keys that can override version-manager commands, in adapter order. */
const ADAPTER_COMMAND_ENV_KEYS = Object.freeze(Object.values(COMMAND_ENV));
function commandFor(kind) {
	return process.env[COMMAND_ENV[kind]] ?? COMMANDS[kind];
}
/** Reject ids that could escape a version directory or look like a flag. */
function isSafeVersion(version) {
	return version.length > 0 && version.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(version) && !version.includes("..");
}
async function exists$1(path) {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}
function lines(text) {
	return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}
/** Whether one version manager answers its version command. */
async function adapterAvailable(kind, run) {
	if (kind === "native") return true;
	const args = kind === "nvm" || kind === "sdkman" || kind === "gvm" ? ["version"] : ["--version"];
	try {
		await run(commandFor(kind), args, { timeoutMs: 1e4 });
		return true;
	} catch {
		return false;
	}
}
/** Parse `nvm list` or `fnm list` output into plain versions. */
function parseNvmList(text) {
	const rows = /* @__PURE__ */ new Set();
	for (const line of lines(text)) {
		const match = line.match(/^(?:\*|->)?\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/);
		if (match?.[1]) rows.add(match[1]);
	}
	return [...rows];
}
/** FNM uses the same `vX` row shape as nvm, optionally with a default marker. */
function parseFnmList(text) {
	return parseNvmList(text);
}
/** Parse `volta list node` output into plain versions. */
function parseVoltaList(text) {
	const rows = /* @__PURE__ */ new Set();
	for (const line of lines(text)) for (const match of line.matchAll(/v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g)) if (match[1]) rows.add(match[1]);
	return [...rows];
}
/** Strip a leading `v` from a Volta image directory name. */
function parseVersionName$1(name) {
	return name.match(/^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/)?.[1];
}
/** Parse `nvm root` output into an absolute directory. */
function parseNvmRoot(text) {
	for (const line of lines(text).reverse()) {
		const index = line.indexOf(":");
		if (index > 0) {
			const value = line.slice(index + 1).trim();
			if (/^[A-Za-z]:[\\/]|^\//.test(value)) return value;
		}
		if (/^[A-Za-z]:[\\/]|^\//.test(line)) return line;
	}
}
/** Parse `nvm ls-remote` output into plain versions. */
function parseNvmRemote(text) {
	const rows = /* @__PURE__ */ new Set();
	for (const line of lines(text)) {
		const match = line.match(/^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/);
		if (match?.[1]) rows.add(match[1]);
	}
	return [...rows];
}
/** Parse `pyenv versions --bare --skip-aliases`. */
function parsePyenvVersions(text) {
	return lines(text).filter((line) => line !== "system" && !line.endsWith("/envs") && isSafeVersion(line));
}
/** Parse `pyenv install -l`, dropping the heading and helper aliases. */
function parsePyenvRemote(text) {
	const rows = /* @__PURE__ */ new Set();
	for (const line of lines(text)) {
		if (/^available versions:?$/i.test(line)) continue;
		if (!isSafeVersion(line)) continue;
		rows.add(line);
	}
	return [...rows];
}
/** Parse `rustup toolchain list` into toolchain names. */
function parseRustupToolchains(text) {
	const rows = /* @__PURE__ */ new Set();
	for (const line of lines(text)) {
		const name = line.split(/\s+/)[0];
		if (name && isSafeVersion(name)) rows.add(name);
	}
	return [...rows];
}
/** Pick the concrete toolchain name for a requested version. */
function resolveToolchain(installed, version) {
	return installed.find((item) => item === version) ?? installed.find((item) => item.startsWith(`${version}-`)) ?? version;
}
const SDKMAN_VENDORS = /^\d+(?:\.\d+){0,3}-(?:tem|amzn|zulu|ibr|corretto|open|graal|nik|ms|sapmachine|ea|albba|kona)$/i;
/** Strip ANSI color from manager output before parsing tables. */
function stripAnsi(text) {
	const esc = String.fromCharCode(27);
	return text.replace(new RegExp(`${esc}\\[[0-9;]*m`, "g"), "");
}
/** Parse `sdk list java` rows into SDKMAN candidate ids. */
function parseSdkmanRemote(text) {
	const rows = /* @__PURE__ */ new Set();
	for (const line of lines(stripAnsi(text))) for (const token of line.split(/[^A-Za-z0-9._-]+/)) if (SDKMAN_VENDORS.test(token)) rows.add(token);
	return [...rows];
}
/** Normalize installed SDKMAN candidate directory names. */
function parseSdkmanInstalled(names) {
	return names.filter((name) => name !== "current" && SDKMAN_VENDORS.test(name));
}
/** Parse `gvm listall` / `gvm list` rows into plain Go versions. */
function parseGvmRemote(text) {
	const rows = /* @__PURE__ */ new Set();
	for (const line of lines(stripAnsi(text))) {
		const token = line.replace(/=>|->|[*]/g, " ").trim().split(/\s+/)[0];
		if (!token) continue;
		const name = token.startsWith("go") ? token.slice(2) : token;
		if (/^\d+\.\d+(?:\.\d+)?$/.test(name)) rows.add(name);
	}
	return [...rows];
}
async function nvmRoot(run) {
	try {
		const { stdout } = await run(commandFor("nvm"), ["root"], { timeoutMs: 1e4 });
		const parsed = parseNvmRoot(stdout);
		if (parsed) return parsed;
	} catch {}
	return process.env.NVM_DIR ?? join(homedir(), ".nvm");
}
async function pyenvRoot(run) {
	try {
		const { stdout } = await run(commandFor("pyenv"), ["root"], { timeoutMs: 1e4 });
		const parsed = parseNvmRoot(stdout);
		if (parsed) return parsed;
	} catch {}
	return process.env.PYENV_ROOT ?? join(homedir(), ".pyenv");
}
async function rustupHome(run) {
	try {
		const { stdout } = await run(commandFor("rustup"), ["show", "home"], { timeoutMs: 1e4 });
		const parsed = lines(stdout).find((line) => /^[A-Za-z]:[\\/]|^\//.test(line));
		if (parsed) return parsed;
	} catch {}
	return process.env.RUSTUP_HOME ?? join(homedir(), ".rustup");
}
/** FNM root. The installer uses APPDATA on Windows and XDG data on Unix. */
function fnmRoot() {
	return process.env.FNM_DIR?.trim() || (process.platform === "win32" ? join(process.env.APPDATA?.trim() || join(homedir(), "AppData", "Roaming"), "fnm") : join(homedir(), ".local", "share", "fnm"));
}
/** Volta root. Windows uses LOCALAPPDATA, Unix uses ~/.volta. */
function voltaRoot() {
	return process.env.VOLTA_HOME?.trim() || (process.platform === "win32" ? join(process.env.LOCALAPPDATA?.trim() || join(homedir(), "AppData", "Local"), "Volta") : join(homedir(), ".volta"));
}
/** pyenv-win keeps its versions below `<root>/pyenv-win/versions`. */
function pyenvWinRootSync() {
	const configured = process.env.PYENV_ROOT?.trim() || join(homedir(), ".pyenv");
	return basename(configured).toLowerCase() === "pyenv-win" ? configured : join(configured, "pyenv-win");
}
/** Resolve pyenv-win's root, preferring its own command when available. */
async function pyenvWinRoot(run) {
	try {
		const { stdout } = await run(commandFor("pyenv-win"), ["root"], { timeoutMs: 1e4 });
		const parsed = parseNvmRoot(stdout);
		if (parsed) return basename(parsed).toLowerCase() === "pyenv-win" ? parsed : join(parsed, "pyenv-win");
	} catch {}
	return pyenvWinRootSync();
}
/** SDKMAN candidate directory for Java. */
function sdkmanRoot() {
	return process.env.SDKMAN_CANDIDATES_DIR_JAVA ?? join(process.env.SDKMAN_CANDIDATES_DIR ?? join(homedir(), ".sdkman", "candidates"), "java");
}
/** GVM install root, which holds `gos/go<version>` directories. */
function gvmRoot() {
	return process.env.GVM_ROOT ?? join(homedir(), ".gvm");
}
/** Root directory that contains versions managed by one adapter. */
async function adapterRoot(kind, run) {
	if (kind === "nvm") return nvmRoot(run);
	if (kind === "fnm") return fnmRoot();
	if (kind === "volta") return voltaRoot();
	if (kind === "sdkman") return sdkmanRoot();
	if (kind === "pyenv") return pyenvRoot(run);
	if (kind === "pyenv-win") return pyenvWinRoot(run);
	if (kind === "gvm") return join(gvmRoot(), "gos");
	if (kind === "rustup") return rustupHome(run);
	return "";
}
/** Installed versions reported by one manager. */
async function adapterInstalled(kind, run) {
	if (kind === "nvm") {
		const { stdout } = await run(commandFor("nvm"), ["list"], { timeoutMs: 15e3 });
		return parseNvmList(stdout);
	}
	if (kind === "fnm") {
		const { stdout } = await run(commandFor("fnm"), ["list"], { timeoutMs: 15e3 });
		return parseFnmList(stdout);
	}
	if (kind === "volta") try {
		const { stdout } = await run(commandFor("volta"), [
			"list",
			"node",
			"--format",
			"plain"
		], { timeoutMs: 15e3 });
		return parseVoltaList(stdout);
	} catch {
		try {
			return (await readdir(join(voltaRoot(), "tools", "image", "node"))).map((name) => parseVersionName$1(name)).filter((name) => Boolean(name));
		} catch {
			return [];
		}
	}
	if (kind === "pyenv" || kind === "pyenv-win") {
		const { stdout } = await run(commandFor(kind), [
			"versions",
			"--bare",
			"--skip-aliases"
		], { timeoutMs: 15e3 });
		return parsePyenvVersions(stdout);
	}
	if (kind === "sdkman") try {
		return parseSdkmanInstalled(await readdir(sdkmanRoot()));
	} catch {
		return [];
	}
	if (kind === "gvm") try {
		return parseGvmRemote((await readdir(join(gvmRoot(), "gos"))).join("\n"));
	} catch {
		return [];
	}
	if (kind === "rustup") {
		const { stdout } = await run(commandFor("rustup"), ["toolchain", "list"], { timeoutMs: 15e3 });
		return parseRustupToolchains(stdout);
	}
	return [];
}
/** Remote versions advertised by one manager. */
async function adapterRemote(kind, run, timeoutMs) {
	if (kind === "nvm") {
		const { stdout } = await run(commandFor("nvm"), ["ls-remote"], { timeoutMs });
		return parseNvmRemote(stdout);
	}
	if (kind === "fnm") {
		const { stdout } = await run(commandFor("fnm"), ["list-remote"], { timeoutMs });
		return parseNvmRemote(stdout);
	}
	if (kind === "volta") return [];
	if (kind === "pyenv" || kind === "pyenv-win") {
		const { stdout } = await run(commandFor(kind), ["install", "-l"], { timeoutMs });
		return parsePyenvRemote(stdout);
	}
	if (kind === "sdkman") {
		const { stdout } = await run(commandFor("sdkman"), ["list", "java"], { timeoutMs });
		return parseSdkmanRemote(stdout);
	}
	if (kind === "gvm") {
		const { stdout } = await run(commandFor("gvm"), ["listall"], { timeoutMs });
		return parseGvmRemote(stdout);
	}
	if (kind === "rustup") return [
		"stable",
		"beta",
		"nightly"
	];
	return [];
}
/** Directory that holds one concrete version. */
async function adapterVersionPath(kind, version, run) {
	if (kind === "nvm") {
		const root = await nvmRoot(run);
		const windows = join(root, `v${version}`);
		if (await exists$1(windows)) return windows;
		return join(root, "versions", "node", `v${version}`);
	}
	if (kind === "fnm") return join(fnmRoot(), "node-versions", `v${version}`, "installation");
	if (kind === "volta") {
		const root = join(voltaRoot(), "tools", "image", "node");
		const withoutV = join(root, version);
		if (await exists$1(withoutV)) return withoutV;
		return join(root, `v${version}`);
	}
	if (kind === "pyenv") return join(await pyenvRoot(run), "versions", version);
	if (kind === "pyenv-win") return join(await pyenvWinRoot(run), "versions", version);
	if (kind === "sdkman") return join(sdkmanRoot(), version);
	if (kind === "gvm") return join(gvmRoot(), "gos", `go${version}`);
	if (kind === "rustup") {
		const home = await rustupHome(run);
		const installed = await adapterInstalled("rustup", run);
		return join(home, "toolchains", resolveToolchain(installed, version));
	}
	return version;
}
/** Install one version through the manager. */
async function adapterInstall(kind, version, run, options) {
	if (kind === "nvm") await run(commandFor("nvm"), ["install", version], options);
	else if (kind === "fnm") await run(commandFor("fnm"), ["install", version], options);
	else if (kind === "volta") await run(commandFor("volta"), ["install", `node@${version}`], options);
	else if (kind === "pyenv") await run(commandFor("pyenv"), [
		"install",
		"-s",
		version
	], options);
	else if (kind === "pyenv-win") await run(commandFor("pyenv-win"), [
		"install",
		"-s",
		version
	], options);
	else if (kind === "sdkman") await run(commandFor("sdkman"), [
		"install",
		"java",
		version
	], options);
	else if (kind === "gvm") await run(commandFor("gvm"), ["install", `go${version}`], options);
	else if (kind === "rustup") await run(commandFor("rustup"), [
		"toolchain",
		"install",
		version,
		"--profile",
		"minimal"
	], options);
	else throw new Error(`adapter ${kind} cannot install`);
	return {
		path: await adapterVersionPath(kind, version, run),
		source: kind
	};
}
/** Remove one version through the manager. */
async function adapterRemove(kind, version, run, timeoutMs) {
	if (kind === "nvm") await run(commandFor("nvm"), ["uninstall", version], { timeoutMs });
	else if (kind === "fnm") await run(commandFor("fnm"), ["uninstall", version], { timeoutMs });
	else if (kind === "volta") await removeTree(await adapterVersionPath("volta", version, run));
	else if (kind === "pyenv") await run(commandFor("pyenv"), [
		"uninstall",
		"-f",
		version
	], { timeoutMs });
	else if (kind === "pyenv-win") await run(commandFor("pyenv-win"), [
		"uninstall",
		"-f",
		version
	], { timeoutMs });
	else if (kind === "sdkman") await run(commandFor("sdkman"), [
		"uninstall",
		"java",
		version
	], { timeoutMs });
	else if (kind === "gvm") await run(commandFor("gvm"), ["uninstall", `go${version}`], { timeoutMs });
	else if (kind === "rustup") await run(commandFor("rustup"), [
		"toolchain",
		"uninstall",
		version
	], { timeoutMs });
	else throw new Error(`adapter ${kind} cannot remove`);
}
/** Extra variables a manager needs in addition to PATH and its home variable. */
function adapterEnvPatch(kind, version) {
	if (kind === "pyenv") return { PYENV_VERSION: version };
	if (kind === "pyenv-win") return {
		PYENV_VERSION: version,
		PYENV_ROOT: dirname(pyenvWinRootSync())
	};
	if (kind === "fnm") return { FNM_DIR: fnmRoot() };
	if (kind === "volta") return { VOLTA_HOME: voltaRoot() };
	if (kind === "sdkman") return { SDKMAN_CANDIDATES_DIR: join(sdkmanRoot(), "..") };
	if (kind === "gvm") return { GVM_ROOT: gvmRoot() };
	if (kind === "rustup") return {
		RUSTUP_TOOLCHAIN: version,
		CARGO_HOME: process.env.CARGO_HOME?.trim() || join(homedir(), ".cargo")
	};
	return {};
}
/** Executable subdirectory relative to the version directory. */
function adapterBinSubdir(kind, platform = process.platform) {
	if (kind === "nvm" || kind === "fnm" || kind === "volta") return platform === "win32" ? "" : "bin";
	if (kind === "pyenv") return "bin";
	if (kind === "pyenv-win") return platform === "win32" ? "" : "bin";
	if (kind === "sdkman") return "bin";
	if (kind === "gvm") return "bin";
	if (kind === "rustup") return "bin";
	return "";
}
// src/types.ts
/** Version managers that can own an installed runtime. */
const ADAPTER_IDS = [
	"native",
	"nvm",
	"fnm",
	"volta",
	"sdkman",
	"pyenv",
	"pyenv-win",
	"gvm",
	"rustup"
];
/** Configured adapter, including the auto-detect selector. */
const ADAPTER_KINDS = ["auto", ...ADAPTER_IDS];
/** Index formats understood by the resolver. */
const SOURCE_FORMATS = [
	"node",
	"go",
	"json",
	"npm",
	"text",
	"adoptium",
	"python",
	"maven",
	"gradle",
	"github",
	"html"
];
/** Detached signature algorithms accepted by the runtime downloader. */
const SOURCE_SIGNATURE_ALGORITHMS = ["ed25519-sha256", "gpg"];
/** Payload shape of a detached source signature. */
const SOURCE_SIGNATURE_FORMATS = ["raw", "manifest"];
// src/sources.ts
/** Hard cap for one index response body; protects memory from runaway indexes. */
const MAX_SOURCE_INDEX_BYTES = 16777216;
/**
* Hard cap for parsed index rows. The byte cap bounds the wire payload; this
* bounds the row objects kept in memory and cached. Legitimate runtime indexes
* list hundreds to a few thousand versions, far below this limit.
*/
const MAX_SOURCE_INDEX_ROWS = 5e4;
/**
* Hard cap for HTML anchors examined by the link parser, and the window each
* anchor's tag and inner text may span. Together they bound the parser to
* linear work: without them, dense unclosed anchors make the lazy inner-text
* scan quadratic over the payload.
*/
const MAX_HTML_INDEX_ANCHORS = 5e4;
const HTML_ANCHOR_WINDOW = 4096;
/** Append one parsed row, failing fast once the row cap is reached. */
function pushRow(rows, entry) {
	if (rows.length >= 5e4) throw new EnvError(ErrorCode.network, `version index exceeds ${MAX_SOURCE_INDEX_ROWS} rows`);
	rows.push(entry);
}
const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/u;
/**
* Return the safe download URL for one index row, resolving relative rows
* against the source URL when available. Absolute non-http(s) schemes
* (`file:`, `ftp:`, `data:`) are dropped so an untrusted index cannot make the
* downloader leave HTTP(S). Relative rows without a base are preserved for
* callers that parse fixtures; the downloader rejects them at transfer time.
*/
function normalizeIndexUrl(value, base) {
	if (hasControlCharacters(value)) return void 0;
	const hasScheme = URL_SCHEME.test(value);
	if (hasScheme || value.startsWith("//")) {
		let parsed;
		try {
			parsed = base === void 0 ? new URL(value) : new URL(value, base);
		} catch {
			return;
		}
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:" || parsed.hostname.length === 0) return;
		return hasScheme ? value : parsed.href;
	}
	if (base === void 0) return value;
	try {
		const parsed = new URL(value, base);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:" || parsed.hostname.length === 0) return;
		return parsed.href;
	} catch {
		return;
	}
}
function finishIndex(rows, sourceUrl) {
	const out = [];
	for (const row of rows) {
		const url = normalizeIndexUrl(row.url, sourceUrl);
		if (url === void 0) continue;
		out.push(url === row.url ? row : {
			...row,
			url
		});
	}
	return out;
}
const NODE_OS = {
	win32: "win",
	darwin: "darwin",
	linux: "linux"
};
const NODE_ARCH = {
	x64: "x64",
	arm64: "arm64",
	ia32: "x86"
};
const GO_OS = {
	win32: "windows",
	darwin: "darwin",
	linux: "linux"
};
const GO_ARCH = {
	x64: "amd64",
	arm64: "arm64",
	ia32: "386"
};
const ARCHIVE_PATH = /\.(?:zip|tar\.gz|tgz|tar\.xz|tar\.bz2|7z|msi|exe|pkg)$/iu;
const ARCHIVE_TEXT = /\.(?:zip|tar\.gz|tgz|tar\.xz|tar\.bz2|7z|msi|exe|pkg)(?:$|[\s"'<>])/iu;
const GITHUB_PLATFORM_TOKENS = {
	win32: [
		"windows",
		"win32",
		"win64",
		"win"
	],
	darwin: [
		"macos",
		"darwin",
		"osx",
		"mac"
	],
	linux: ["linux"],
	freebsd: ["freebsd"]
};
const GITHUB_ARCH_TOKENS = {
	x64: [
		"x86_64",
		"amd64",
		"x64"
	],
	arm64: ["aarch64", "arm64"],
	ia32: [
		"i686",
		"i386",
		"x86"
	],
	arm: [
		"armv7",
		"armhf",
		"arm"
	]
};
/** True when `value` names one of the supported index formats. */
function isSourceFormat(value) {
	return SOURCE_FORMATS.includes(value);
}
/** Match a separator-delimited token without letting `darwin` match `win`. */
function hasToken(name, tokens) {
	for (const token of tokens) {
		const escaped = token.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
		if (new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "iu").test(name)) return true;
	}
	return false;
}
/** Pick the GitHub asset for this platform without accepting another OS build. */
function githubAsset(assets, platform, arch) {
	const named = assets.filter((asset) => typeof asset.name === "string" && typeof asset.browser_download_url === "string" && ARCHIVE_PATH.test(asset.browser_download_url.split(/[?#]/u)[0] ?? ""));
	if (named.length === 0) return void 0;
	const platformOf = (name) => {
		for (const [id, tokens] of Object.entries(GITHUB_PLATFORM_TOKENS)) if (hasToken(name, tokens)) return id;
	};
	const names = new Map(named.map((asset) => [asset, String(asset.name ?? "").toLowerCase()]));
	const current = named.filter((asset) => platformOf(names.get(asset) ?? "") === platform);
	const neutral = named.filter((asset) => platformOf(names.get(asset) ?? "") === void 0);
	const pool = current.length > 0 ? current : neutral;
	if (pool.length === 0) return void 0;
	const archTokens = GITHUB_ARCH_TOKENS[arch];
	const archMatch = archTokens ? pool.filter((asset) => hasToken(names.get(asset) ?? "", archTokens)) : [];
	if (archMatch.length > 0) return archMatch[0];
	const otherArch = Object.entries(GITHUB_ARCH_TOKENS).filter(([id]) => id !== arch).flatMap(([, tokens]) => tokens);
	if (pool.some((asset) => hasToken(names.get(asset) ?? "", otherArch))) return void 0;
	return pool[0];
}
/** Parse the GitHub Releases API array into the common index shape. */
function githubEntries(payload, platform, arch) {
	let data;
	try {
		data = JSON.parse(payload);
	} catch {
		throw new EnvError(ErrorCode.providerFailed, "GitHub releases index is not valid JSON");
	}
	if (!Array.isArray(data)) throw new EnvError(ErrorCode.providerFailed, "GitHub releases index must be an array");
	const rows = [];
	const seen = /* @__PURE__ */ new Set();
	for (const item of data) {
		if (!item || typeof item !== "object") continue;
		const release = item;
		if (release.draft === true) continue;
		const version = parseVersion(typeof release.tag_name === "string" ? release.tag_name : typeof release.name === "string" ? release.name : "");
		if (!version || seen.has(version)) continue;
		if (release.prerelease === true && !version.includes("-")) continue;
		const chosen = githubAsset(Array.isArray(release.assets) ? release.assets.filter((asset) => Boolean(asset) && typeof asset === "object" && !Array.isArray(asset)) : [], platform, arch);
		if (!chosen || typeof chosen.browser_download_url !== "string") continue;
		const digest = typeof chosen.digest === "string" ? /^sha256:([0-9a-f]{64})$/iu.exec(chosen.digest) : null;
		seen.add(version);
		pushRow(rows, {
			version,
			url: chosen.browser_download_url,
			sha256: digest?.[1]?.toLowerCase(),
			size: typeof chosen.size === "number" ? chosen.size : void 0,
			...release.prerelease === true ? { channel: "next" } : {}
		});
	}
	return rows;
}
function decodeHtml(value) {
	const entities = {
		"&amp;": "&",
		"&quot;": "\"",
		"&#39;": "'",
		"&lt;": "<",
		"&gt;": ">",
		"&nbsp;": " "
	};
	return value.replace(/&(?:amp|quot|#39|lt|gt|nbsp);/gu, (match) => entities[match] ?? match);
}
/**
* Extract a version from an archive path or link text. A full semver parser
* would swallow filename suffixes such as `-linux-x64`, so only the numeric
* core plus a recognised pre-release marker is kept.
*/
function versionFromLink(value) {
	const core = /\d+\.\d+\.\d+/u.exec(value);
	if (!core) return void 0;
	const rest = value.slice(core.index + core[0].length);
	const pre = /^[.-](rc|alpha|beta|pre|ea|snapshot|m)(?:[.-]?(\d+))?/iu.exec(rest);
	return pre ? `${core[0]}-${pre[1].toLowerCase()}${pre[2] ? `.${pre[2]}` : ""}` : core[0];
}
/** Extract archive links and their versions from an official HTML index page. */
function htmlEntries(payload, sourceUrl) {
	if (!sourceUrl) throw new EnvError(ErrorCode.providerFailed, "HTML index requires a source URL");
	const probe = /<a\b/giu;
	let anchors = 0;
	while (probe.exec(payload) !== null) {
		anchors += 1;
		if (anchors > 5e4) throw new EnvError(ErrorCode.network, `HTML index exceeds ${MAX_HTML_INDEX_ANCHORS} anchors`);
	}
	const rows = [];
	const seen = /* @__PURE__ */ new Set();
	const anchor = new RegExp(`<a\\b[^>]{0,${HTML_ANCHOR_WINDOW}}\\bhref\\s*=\\s*(?:"([^"]{0,${HTML_ANCHOR_WINDOW}})"|'([^']{0,${HTML_ANCHOR_WINDOW}})'|([^\\s>]{1,${HTML_ANCHOR_WINDOW}}))[^>]{0,${HTML_ANCHOR_WINDOW}}>([\\s\\S]{0,${HTML_ANCHOR_WINDOW}}?)<\\/a>`, "giu");
	for (const match of payload.matchAll(anchor)) {
		const href = decodeHtml((match[1] ?? match[2] ?? match[3] ?? "").trim());
		if (!href || href.startsWith("#")) continue;
		let url;
		try {
			url = new URL(href, sourceUrl);
		} catch {
			continue;
		}
		if (url.protocol !== "http:" && url.protocol !== "https:") continue;
		let path = url.pathname;
		try {
			path = decodeURIComponent(path);
		} catch {}
		const text = decodeHtml((match[4] ?? "").replace(/<[^>]*>/gu, " ")).trim();
		if (!ARCHIVE_PATH.test(path) && !ARCHIVE_TEXT.test(text)) continue;
		const version = versionFromLink(path) ?? versionFromLink(text);
		if (!version || seen.has(version)) continue;
		seen.add(version);
		url.hash = "";
		pushRow(rows, {
			version,
			url: url.href
		});
	}
	if (rows.length === 0) throw new EnvError(ErrorCode.providerFailed, "HTML index has no archive links with versions");
	return rows;
}
/** Pick the archive that matches this platform. */
function nodeEntry(raw, platform, arch) {
	const version = raw.version ? parseVersion(raw.version) : void 0;
	if (!version) return void 0;
	const os = NODE_OS[platform];
	const cpu = NODE_ARCH[arch];
	if (!os || !cpu) return void 0;
	const filename = `node-v${version}-${os}-${cpu}.${platform === "win32" ? "zip" : "tar.gz"}`;
	const url = `https://nodejs.org/dist/v${version}/${filename}`;
	const file = Array.isArray(raw.files) ? raw.files.find((item) => typeof item === "object" && item !== null && item.filename === filename) : void 0;
	const lts = typeof raw.lts === "string" && raw.lts ? raw.lts : raw.lts === true;
	return {
		version,
		url: file?.url ?? url,
		sha256: file?.sha256,
		size: file?.size,
		lts: lts || void 0
	};
}
function goEntry(raw, platform, arch) {
	const version = raw.version ? parseVersion(raw.version) : void 0;
	const os = GO_OS[platform];
	const cpu = GO_ARCH[arch];
	if (!version || !os || !cpu) return void 0;
	const file = raw.files?.find((item) => item.os === os && item.arch === cpu && item.kind === "archive");
	if (!file?.filename) return void 0;
	return {
		version,
		url: `https://go.dev/dl/${file.filename}`,
		sha256: file.sha256,
		size: file.size
	};
}
function adoptiumEntry(raw) {
	const semver = typeof raw.version === "object" && raw.version !== null ? raw.version.semver : void 0;
	const version = typeof semver === "string" ? parseVersion(semver) : void 0;
	const pkg = typeof raw.binary === "object" && raw.binary !== null ? raw.binary.package : void 0;
	if (!version || !pkg || typeof pkg !== "object") return void 0;
	const record = pkg;
	if (typeof record.link !== "string") return void 0;
	return {
		version,
		url: record.link,
		sha256: typeof record.checksum === "string" && record.checksum ? record.checksum : void 0,
		size: typeof record.size === "number" ? record.size : void 0
	};
}
/** Derive the python-build-standalone target triple for this platform. */
function pythonTarget(platform, arch) {
	const cpu = arch === "x64" ? "x86_64" : arch === "arm64" ? "aarch64" : void 0;
	if (!cpu) return void 0;
	if (platform === "win32") return `${cpu}-pc-windows-msvc`;
	if (platform === "darwin") return `${cpu}-apple-darwin`;
	if (platform === "linux") return `${cpu}-unknown-linux-gnu`;
}
/**
* python-build-standalone release payload. GitHub returns one release object
* (`/releases/latest`) or an array (`/releases?per_page=N`); both are accepted.
* Assets are named `cpython-<version>[<pre>]+<release>-<target>-install_only.tar.gz`.
*/
function pythonEntries(payload, platform, arch) {
	const target = pythonTarget(platform, arch);
	if (!target) return [];
	let data;
	try {
		data = JSON.parse(payload);
	} catch {
		throw new EnvError(ErrorCode.providerFailed, "Python index is not valid JSON");
	}
	if (!data || typeof data !== "object") throw new EnvError(ErrorCode.providerFailed, "Python index must be an object or array");
	const releases = Array.isArray(data) ? data : [data];
	const rows = [];
	const seen = /* @__PURE__ */ new Set();
	for (const item of releases) {
		if (!item || typeof item !== "object") continue;
		const release = item;
		if (release.draft === true || release.prerelease === true || !Array.isArray(release.assets)) continue;
		for (const raw of release.assets) {
			if (!raw || typeof raw !== "object") continue;
			const asset = raw;
			if (typeof asset.name !== "string" || typeof asset.browser_download_url !== "string") continue;
			const match = /^cpython-(\d+\.\d+\.\d+)((?:a|b|rc)\d+)?\+([^-]+)-(.+)-install_only\.tar\.gz$/u.exec(asset.name);
			if (!match || match[4] !== target) continue;
			const core = match[1];
			const pre = match[2];
			const version = pre ? `${core}-${pre}` : core;
			if (seen.has(version)) continue;
			seen.add(version);
			const digest = typeof asset.digest === "string" ? asset.digest.replace(/^sha256:/iu, "") : void 0;
			pushRow(rows, {
				version,
				url: asset.browser_download_url,
				sha256: digest && /^[0-9a-f]{64}$/iu.test(digest) ? digest.toLowerCase() : void 0,
				size: typeof asset.size === "number" ? asset.size : void 0
			});
		}
	}
	return rows.sort((left, right) => compareVersions(right.version, left.version));
}
/** Derive the repository base from a Maven metadata URL so mirrors stay mirrors. */
function mavenBase(sourceUrl) {
	const official = "https://repo.maven.apache.org/maven2";
	if (!sourceUrl) return official;
	try {
		const url = new URL(sourceUrl);
		const index = url.pathname.indexOf("/org/apache/maven/apache-maven/");
		if (index < 0) return official;
		return `${url.origin}${url.pathname.slice(0, index)}`;
	} catch {
		return official;
	}
}
/** Maven Central metadata; archive URLs stay on the configured mirror. */
function mavenEntries(payload, sourceUrl) {
	const base = mavenBase(sourceUrl);
	const rows = [];
	for (const match of payload.matchAll(/<version>\s{0,64}([^<\s]{1,128})\s{0,64}<\/version>/g)) {
		const raw = match[1];
		if (!raw || !/^\d+\.\d+\.\d+$/.test(raw)) continue;
		pushRow(rows, {
			version: raw,
			url: `${base}/org/apache/maven/apache-maven/${raw}/apache-maven-${raw}-bin.zip`
		});
	}
	return rows;
}
/** Gradle services index: stable final releases only, with distribution URLs. */
function gradleEntries(payload) {
	let data;
	try {
		data = JSON.parse(payload);
	} catch {
		throw new EnvError(ErrorCode.providerFailed, "Gradle index is not valid JSON");
	}
	if (!Array.isArray(data)) throw new EnvError(ErrorCode.providerFailed, "Gradle index must be an array");
	const rows = [];
	for (const item of data) {
		if (!item || typeof item !== "object") continue;
		const record = item;
		if (record.final === false || record.snapshot === true || record.nightly === true || record.releaseNightly === true || record.activeRc === true || record.broken === true || typeof record.rcFor === "string" && record.rcFor.trim() !== "" || typeof record.milestoneFor === "string" && record.milestoneFor.trim() !== "" || typeof record.downloadUrl !== "string" || typeof record.version !== "string") continue;
		const raw = record.version.trim();
		const version = parseVersion(raw) ?? (/^\d+\.\d+$/u.test(raw) ? `${raw}.0` : void 0);
		if (!version) continue;
		pushRow(rows, {
			version,
			url: record.downloadUrl,
			sha256: typeof record.checksum === "string" ? record.checksum : void 0
		});
	}
	return rows;
}
/** Decode npm's SRI `sha512-<base64>` integrity into a hexadecimal digest. */
function integrityToSha512(value) {
	if (typeof value !== "string") return void 0;
	const match = /^sha512-([A-Za-z0-9+/=]+)$/u.exec(value.trim());
	if (!match?.[1]) return void 0;
	try {
		return Buffer.from(match[1], "base64").toString("hex");
	} catch {
		return;
	}
}
/** Parse an npm registry packument for one package. */
function npmEntries(payload) {
	let data;
	try {
		data = JSON.parse(payload);
	} catch {
		throw new EnvError(ErrorCode.providerFailed, "npm index is not valid JSON");
	}
	if (!data || typeof data !== "object" || Array.isArray(data)) throw new EnvError(ErrorCode.providerFailed, "npm index must be an object");
	const versions = data.versions;
	if (!versions || typeof versions !== "object" || Array.isArray(versions)) throw new EnvError(ErrorCode.providerFailed, "npm index has no versions object");
	const rows = [];
	const packageName = typeof data.name === "string" ? data.name : "";
	for (const [rawVersion, raw] of Object.entries(versions)) {
		const version = parseVersion(rawVersion);
		if (!version || !raw || typeof raw !== "object") continue;
		const record = raw;
		const dist = record.dist;
		if (!dist || typeof dist !== "object") continue;
		const distRecord = dist;
		if (typeof distRecord.tarball !== "string") continue;
		pushRow(rows, {
			version,
			url: distRecord.tarball,
			sha512: integrityToSha512(distRecord.integrity),
			size: typeof distRecord.unpackedSize === "number" ? distRecord.unpackedSize : void 0,
			bin: npmBin(record.bin, packageName)
		});
	}
	return rows;
}
/** Normalize npm's string-or-object `bin` field into command -> script. */
function npmBin(value, packageName) {
	if (typeof value === "string" && value.trim()) {
		const name = packageName.split("/").pop() || packageName;
		return name ? { [name]: value.trim() } : void 0;
	}
	if (!value || typeof value !== "object" || Array.isArray(value)) return void 0;
	const entries = Object.entries(value).filter((entry) => typeof entry[1] === "string" && entry[1].trim() !== "").map(([name, script]) => [name, script.trim()]);
	return entries.length > 0 ? Object.fromEntries(entries) : void 0;
}
function genericEntry(raw) {
	const version = typeof raw.version === "string" ? parseVersion(raw.version) : void 0;
	const url = typeof raw.url === "string" ? raw.url : void 0;
	if (!version || !url) return void 0;
	return {
		version,
		url,
		sha256: typeof raw.sha256 === "string" ? raw.sha256 : void 0,
		sha512: typeof raw.sha512 === "string" ? raw.sha512 : void 0,
		size: typeof raw.size === "number" ? raw.size : void 0,
		lts: typeof raw.lts === "string" && raw.lts ? raw.lts : raw.lts === true ? true : void 0,
		channel: typeof raw.channel === "string" ? raw.channel : void 0
	};
}
/** Parse one index payload into normalized entries. */
function parseIndex(format, payload, platform = process.platform, arch = process.arch, sourceUrl) {
	if (format === "text") {
		const rows = [];
		let start = 0;
		while (start <= payload.length) {
			const end = payload.indexOf("\n", start);
			const line = (end < 0 ? payload.slice(start) : payload.slice(start, end)).trim();
			start = end < 0 ? payload.length + 1 : end + 1;
			if (line.length === 0 || line.startsWith("#")) continue;
			const [rawVersion, url, sha256] = line.split(/\s+/);
			const version = rawVersion ? parseVersion(rawVersion) : void 0;
			if (version && url) pushRow(rows, {
				version,
				url,
				sha256
			});
		}
		return finishIndex(rows, sourceUrl);
	}
	if (format === "maven") return finishIndex(mavenEntries(payload, sourceUrl), sourceUrl);
	if (format === "npm") return finishIndex(npmEntries(payload), sourceUrl);
	if (format === "gradle") return finishIndex(gradleEntries(payload), sourceUrl);
	if (format === "python") return finishIndex(pythonEntries(payload, platform, arch), sourceUrl);
	if (format === "github") return finishIndex(githubEntries(payload, platform, arch), sourceUrl);
	if (format === "html") return finishIndex(htmlEntries(payload, sourceUrl), sourceUrl);
	let data;
	try {
		data = JSON.parse(payload);
	} catch {
		throw new EnvError(ErrorCode.providerFailed, "version index is not valid JSON");
	}
	if (!Array.isArray(data)) throw new EnvError(ErrorCode.providerFailed, "version index must be an array");
	const rows = [];
	for (const item of data) {
		if (!item || typeof item !== "object") continue;
		const record = item;
		const entry = format === "node" ? nodeEntry(record, platform, arch) : format === "go" ? goEntry(record, platform, arch) : format === "adoptium" ? adoptiumEntry(record) : genericEntry(record);
		if (entry) pushRow(rows, entry);
	}
	return finishIndex(rows, sourceUrl);
}
/** Read an index body with a hard cap, cancelling the stream once it is exceeded. */
async function readIndexBody(response, url, onActivity) {
	const length = Number(response.headers.get("content-length") ?? "0") || void 0;
	if (length !== void 0 && length > 16777216) throw new EnvError(ErrorCode.network, `index ${url} is larger than ${MAX_SOURCE_INDEX_BYTES} bytes`);
	const body = response.body;
	if (!body) return Buffer.alloc(0);
	const reader = body.getReader();
	const chunks = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			onActivity?.();
			total += value.byteLength;
			if (total > 16777216) {
				await reader.cancel().catch(() => void 0);
				throw new EnvError(ErrorCode.network, `index ${url} is larger than ${MAX_SOURCE_INDEX_BYTES} bytes`);
			}
			chunks.push(Buffer.from(value));
		}
	} catch (error) {
		if (error instanceof EnvError) throw error;
		throw new EnvError(ErrorCode.network, `cannot read ${url}: ${error.message}`);
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat(chunks, total);
}
/** Fetch and parse one source index with optional ETag revalidation. */
async function fetchIndexMeta(source, timeoutMs, signal, etag) {
	const watchdog = idleTimeout(timeoutMs, signal);
	const window = timeoutMs >= 1e3 ? `${Math.round(timeoutMs / 1e3)}s` : `${timeoutMs}ms`;
	const stalled = () => new EnvError(ErrorCode.network, `index stalled: no data from ${source.url} for ${window}`);
	try {
		let response;
		try {
			response = await fetch(source.url, {
				signal: watchdog.signal,
				redirect: "follow",
				headers: {
					"user-agent": "dsh-env-general",
					...etag ? { "if-none-match": etag } : {}
				}
			});
			watchdog.reset();
		} catch (error) {
			if (watchdog.timedOut()) throw stalled();
			throw new EnvError(ErrorCode.network, `cannot fetch ${source.url}: ${error.message}`);
		}
		if (response.status === 304 && etag) return {
			rows: [],
			etag: response.headers.get("etag") ?? etag,
			notModified: true
		};
		if (!response.ok) throw new EnvError(ErrorCode.network, `${source.url} returned HTTP ${response.status}`);
		let content;
		try {
			content = await readIndexBody(response, source.url, () => watchdog.reset());
		} catch (error) {
			if (watchdog.timedOut()) throw stalled();
			throw error;
		}
		watchdog.dispose();
		let signature;
		if (source.indexSignature) signature = await verifySourceSignatureBytes(content, source.indexSignature, source.url, {
			timeoutMs,
			signal
		});
		return {
			rows: parseIndex(source.format, content.toString("utf8"), process.platform, process.arch, source.url),
			etag: response.headers.get("etag") ?? void 0,
			notModified: false,
			...signature ? { signature } : {}
		};
	} finally {
		watchdog.dispose();
	}
}
/** Fetch and parse one source index. */
async function fetchIndex(source, timeoutMs, signal) {
	return (await fetchIndexMeta(source, timeoutMs, signal)).rows;
}
// src/source-index.ts
/**
* TTL cache, in-flight deduplication, health records and sequence replay
* protection for runtime version source indexes. Keeping these concerns in one
* store lets the runtime service dispose them with a single `clear()` call.
*/
var SourceIndexStore = class {
	host;
	cache = /* @__PURE__ */ new Map();
	/**
	* Concurrent no-signal reads of one source share a single fetch. Signals are
	* caller-owned, so a caller that can abort never joins another caller's
	* request.
	*/
	inflight = /* @__PURE__ */ new Map();
	health = /* @__PURE__ */ new Map();
	constructor(host) {
		this.host = host;
	}
	/** Stable cache key: runtime, source identity and index trust root. */
	key(runtimeId, source) {
		const spec = source.indexSignature;
		const signature = spec ? createHash("sha256").update([`${spec.algorithm}\0${spec.format ?? "raw"}\0${spec.url}\0${spec.publicKey ?? ""}`, ...(spec.publicKeys ?? []).map((key) => `${key.id ?? ""}\0${key.publicKey}`)].join("\0")).digest("hex") : "unsigned";
		return `${runtimeId}|${source.id}|${source.url}|${source.format}|${signature}`;
	}
	/** Drop manifest sequence records that can no longer match any source. */
	forgetSequences(runtimeId, sourceId) {
		const doc = this.host.document();
		if (!doc.indexSequences) return;
		const prefix = `${runtimeId}|${sourceId ?? ""}`;
		for (const key of Object.keys(doc.indexSequences)) if (key.startsWith(prefix)) delete doc.indexSequences[key];
	}
	/** Fetch one index through the TTL cache. Errors are not cached. */
	async indexFor(runtimeId, source, signal, force = false) {
		const key = this.key(runtimeId, source);
		const cached = this.cache.get(key);
		if (!force && cached && this.fresh(cached)) {
			recordMetric("indexCacheHits");
			return cached.rows;
		}
		recordMetric("indexCacheMisses");
		const pending = !force && signal === void 0 ? this.inflight.get(key) : void 0;
		if (pending) return pending;
		const task = this.loadIndex(key, source, signal, cached);
		if (!force && signal === void 0) {
			this.inflight.set(key, task);
			const cleanup = () => {
				if (this.inflight.get(key) === task) this.inflight.delete(key);
			};
			task.then(cleanup, cleanup);
		}
		return task;
	}
	/** A signed index cache entry is only fresh until its manifest expires. */
	fresh(entry) {
		if (Date.now() - entry.at >= this.host.config.indexCacheMs) return false;
		return !entry.expiresAt || Date.parse(entry.expiresAt) > Date.now();
	}
	/** Run one index request and update the cache and source health. */
	async loadIndex(key, source, signal, cached) {
		const expiredCache = cached?.expiresAt !== void 0 && Date.parse(cached.expiresAt) <= Date.now();
		const conditional = expiredCache ? void 0 : cached?.etag;
		try {
			const result = await fetchIndexMeta(source, this.host.config.indexTimeoutMs, signal, conditional);
			if (result.signature) await this.acceptSequence(key, result.signature);
			const at = Date.now();
			if (result.notModified && cached && !expiredCache) {
				this.cache.set(key, {
					at,
					rows: cached.rows,
					etag: result.etag,
					...cached.expiresAt ? { expiresAt: cached.expiresAt } : {}
				});
				this.health.set(key, {
					ok: true,
					at,
					etag: result.etag,
					confidence: this.nextConfidence(key, true)
				});
				return cached.rows;
			}
			if (result.notModified) throw new EnvError(ErrorCode.signatureInvalid, "signed index cache expired and the server returned 304 without a fresh manifest");
			this.cache.set(key, {
				at,
				rows: result.rows,
				etag: result.etag,
				...result.signature?.expiresAt ? { expiresAt: result.signature.expiresAt } : {}
			});
			this.health.set(key, {
				ok: true,
				at,
				etag: result.etag,
				confidence: this.nextConfidence(key, true)
			});
			return result.rows;
		} catch (error) {
			const at = Date.now();
			const hardFailure = error instanceof EnvError && (error.code === ErrorCode.signatureInvalid || error.code === ErrorCode.stateInconsistent);
			this.health.set(key, {
				ok: false,
				at,
				error: error.message,
				stale: cached !== void 0 && !hardFailure && !expiredCache,
				confidence: this.nextConfidence(key, false)
			});
			if (cached && !hardFailure && !expiredCache) return cached.rows;
			throw error;
		}
	}
	/**
	* Accept a signed manifest only when its sequence advances, or repeats the
	* exact digest already accepted. The record is persisted before the index is
	* cached, so a restart cannot forget the last seen sequence.
	*/
	async acceptSequence(key, meta) {
		await this.host.lock("index-sequences", async () => {
			const doc = this.host.document();
			const previous = doc.indexSequences?.[key];
			if (previous) {
				if (meta.sequence < previous.sequence) {
					recordMetric("indexReplayRejected");
					throw new EnvError(ErrorCode.signatureInvalid, `index sequence ${meta.sequence} is older than accepted sequence ${previous.sequence}`);
				}
				if (meta.sequence === previous.sequence && meta.digest !== previous.digest) {
					recordMetric("indexReplayRejected");
					throw new EnvError(ErrorCode.signatureInvalid, `index sequence ${meta.sequence} was already used by another digest`);
				}
				if (meta.sequence === previous.sequence && meta.digest === previous.digest) return;
			}
			doc.indexSequences ??= {};
			doc.indexSequences[key] = { ...meta };
			try {
				await this.host.saveDocument();
			} catch (error) {
				if (previous) doc.indexSequences[key] = previous;
				else delete doc.indexSequences[key];
				throw new EnvError(ErrorCode.stateInconsistent, `cannot persist index sequence state: ${error.message}`);
			}
		});
	}
	/** Drop cached indexes and health records of one family. */
	invalidate(runtimeId) {
		for (const key of this.cache.keys()) if (key.startsWith(`${runtimeId}|`)) this.cache.delete(key);
		for (const key of this.health.keys()) if (key.startsWith(`${runtimeId}|`)) this.health.delete(key);
	}
	/** Read the health record of one source key. */
	healthByKey(key) {
		return this.health.get(key);
	}
	/** Health record of one configured source. */
	healthFor(runtimeId, source) {
		return this.health.get(this.key(runtimeId, source));
	}
	/** Exponential moving average of successful index fetches. */
	nextConfidence(key, ok) {
		const next = (this.health.get(key)?.confidence ?? .5) * .7 + (ok ? .3 : 0);
		return Math.round(next * 1e3) / 1e3;
	}
	/**
	* Health-aware source ordering. A failed index drops below an untested one,
	* a stale cache sits between them, and `defaultMirror` breaks ties between
	* official and custom sources. Priority remains an explicit multiplier so
	* operators can still force a preference. A latency probe adds a bounded
	* bonus (full 5 points at or below 100 ms, fading linearly to 0 at 2 s) only
	* after `source_test` measured it, so unprobed ordering is unchanged and
	* priority (10 points per level) still dominates.
	*/
	score(source, health) {
		const confidence = health?.confidence;
		const availability = health ? health.stale ? 55 : health.ok ? confidence === void 0 ? 100 : 20 + 80 * confidence : 20 : 70;
		const priority = Math.max(0, Math.min(100, source.priority ?? 0)) * 10;
		const preferred = source.kind === "official" && this.host.config.defaultMirror === "official" || source.kind === "custom" && this.host.config.defaultMirror === "custom" ? 10 : 0;
		const latency = health?.ok && !health.stale ? health.latencyMs : void 0;
		const speed = latency === void 0 ? 0 : Math.round(Math.max(0, Math.min(1, (2e3 - latency) / 1900)) * 50) / 10;
		return availability + priority + preferred + speed;
	}
	/** Exponential moving average of probe latencies, rounded to whole ms. */
	nextLatency(key, sampleMs) {
		const previous = this.health.get(key)?.latencyMs;
		if (previous === void 0) return sampleMs;
		return Math.round(previous * .7 + sampleMs * .3);
	}
	/** Probe one source, update its latency EMA and return a values-free row. */
	async probe(runtimeId, source) {
		const key = this.key(runtimeId, source);
		try {
			const started = Date.now();
			const entries = await this.indexFor(runtimeId, source, void 0, true);
			const sample = Math.max(1, Date.now() - started);
			const health = this.health.get(key) ?? {
				ok: true,
				at: Date.now()
			};
			const latencyMs = health.ok && !health.stale ? this.nextLatency(key, sample) : void 0;
			if (latencyMs !== void 0) this.health.set(key, {
				...health,
				latencyMs
			});
			return {
				id: source.id,
				ok: health.ok,
				count: entries.length,
				...latencyMs !== void 0 ? { latencyMs } : {},
				...health.error ? { error: health.error } : {},
				...health.stale ? { stale: true } : {}
			};
		} catch (error) {
			return {
				id: source.id,
				ok: false,
				count: 0,
				error: error.message
			};
		}
	}
	/** Drop all cache, in-flight and health references on unload/hot reload. */
	clear() {
		this.cache.clear();
		this.inflight.clear();
		this.health.clear();
	}
	/** Number of live cache entries; used by architecture and unload tests. */
	get cacheSize() {
		return this.cache.size;
	}
	/** Number of live health entries; used by architecture and unload tests. */
	get healthSize() {
		return this.health.size;
	}
};
// src/config.ts
function defaultRuntimes(dataDir) {
	const home = dataDir ?? defaultDataDir();
	const adoptOs = WINDOWS ? "windows" : process.platform === "darwin" ? "mac" : "linux";
	const adoptArch = process.arch === "arm64" ? "aarch64" : "x64";
	const adoptium = (feature) => ({
		id: `java-${feature}`,
		kind: "official",
		url: `https://api.adoptium.net/v3/assets/latest/${feature}/hotspot?architecture=${adoptArch}&image_type=jdk&os=${adoptOs}&vendor=eclipse`,
		format: "adoptium"
	});
	return [
		{
			id: "node",
			displayName: "Node.js",
			adapter: "auto",
			envKey: "NODE_HOME",
			root: join(home, "runtimes", "node"),
			binSubdir: WINDOWS ? "" : "bin",
			exe: `node${EXE}`,
			versionArgs: ["--version"],
			sources: [{
				id: "node-official",
				kind: "official",
				url: "https://nodejs.org/dist/index.json",
				format: "node"
			}]
		},
		{
			id: "npm",
			displayName: "npm",
			adapter: "native",
			envKey: "NPM_HOME",
			root: join(home, "runtimes", "npm"),
			binSubdir: "",
			exe: WINDOWS ? "npm.cmd" : "npm",
			versionArgs: ["--version"],
			pathPriority: 100,
			launchers: [{
				name: "npm",
				script: "bin/npm-cli.js"
			}, {
				name: "npx",
				script: "bin/npx-cli.js"
			}],
			sources: [{
				id: "npm-registry",
				kind: "official",
				url: "https://registry.npmjs.org/npm",
				format: "npm"
			}]
		},
		{
			id: "pnpm",
			displayName: "pnpm",
			adapter: "native",
			envKey: "PNPM_HOME",
			root: join(home, "runtimes", "pnpm"),
			binSubdir: "",
			exe: WINDOWS ? "pnpm.cmd" : "pnpm",
			versionArgs: ["--version"],
			pathPriority: 100,
			launchers: [
				{
					name: "pnpm",
					script: "bin/pnpm.mjs"
				},
				{
					name: "pnpx",
					script: "bin/pnpx.mjs"
				},
				{
					name: "pn",
					script: "bin/pnpm.mjs"
				},
				{
					name: "pnx",
					script: "bin/pnpx.mjs"
				}
			],
			sources: [{
				id: "pnpm-registry",
				kind: "official",
				url: "https://registry.npmjs.org/pnpm",
				format: "npm"
			}]
		},
		{
			id: "python",
			displayName: "Python",
			adapter: "auto",
			envKey: "PYTHON_HOME",
			root: join(home, "runtimes", "python"),
			binSubdir: WINDOWS ? "" : "bin",
			exe: WINDOWS ? "python.exe" : "python3",
			versionArgs: ["--version"],
			probeUnknown: true,
			pathSegments: WINDOWS ? ["{env}", "{env}/Scripts"] : ["{env}/{bin}"],
			sources: [{
				id: "python-standalone",
				kind: "official",
				url: "https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest",
				format: "python"
			}]
		},
		{
			id: "java",
			displayName: "Java (Temurin JDK)",
			adapter: "auto",
			envKey: "JAVA_HOME",
			root: join(home, "runtimes", "java"),
			binSubdir: "bin",
			exe: `java${EXE}`,
			versionArgs: ["-version"],
			probeUnknown: true,
			sources: [
				8,
				17,
				21,
				25
			].map(adoptium)
		},
		{
			id: "maven",
			displayName: "Maven",
			adapter: "native",
			envKey: "MAVEN_HOME",
			root: join(home, "runtimes", "maven"),
			binSubdir: "bin",
			exe: WINDOWS ? "mvn.cmd" : "mvn",
			versionArgs: ["--version"],
			env: [{
				key: "M2_HOME",
				value: "{home}"
			}],
			sources: [{
				id: "maven-central",
				kind: "official",
				url: "https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/maven-metadata.xml",
				format: "maven"
			}]
		},
		{
			id: "gradle",
			displayName: "Gradle",
			adapter: "native",
			envKey: "GRADLE_HOME",
			root: join(home, "runtimes", "gradle"),
			binSubdir: "bin",
			exe: WINDOWS ? "gradle.bat" : "gradle",
			versionArgs: ["--version"],
			sources: [{
				id: "gradle-services",
				kind: "official",
				url: "https://services.gradle.org/versions/all",
				format: "gradle"
			}]
		},
		{
			id: "go",
			displayName: "Go",
			adapter: "auto",
			envKey: "GO_HOME",
			root: join(home, "runtimes", "go"),
			binSubdir: "bin",
			exe: `go${EXE}`,
			versionArgs: ["version"],
			probeUnknown: true,
			env: [{
				key: "GOROOT",
				value: "{home}"
			}],
			sources: [{
				id: "go-official",
				kind: "official",
				url: "https://go.dev/dl/?mode=json",
				format: "go"
			}]
		},
		{
			id: "rust",
			displayName: "Rust",
			adapter: "auto",
			envKey: "RUST_HOME",
			root: join(home, "runtimes", "rust"),
			binSubdir: "bin",
			exe: `rustc${EXE}`,
			versionArgs: ["--version"],
			pathSegments: ["{env}/{bin}", "{env:CARGO_HOME}/{bin}"],
			sources: []
		}
	];
}
/**
* Default `<TOOL>_HOME` variables used before R27. They stay in the removable
* PATH set so re-activating a runtime clears `%DSH_NODE_HOME%\bin`-style
* segments left by earlier releases without touching user-owned variables.
*/
const LEGACY_DEFAULT_ENV_KEYS = {
	node: "DSH_NODE_HOME",
	npm: "DSH_NPM_HOME",
	pnpm: "DSH_PNPM_HOME",
	python: "DSH_PYTHON_HOME",
	go: "DSH_GO_HOME",
	rust: "DSH_RUST_HOME"
};
/**
* Family aliases allowed to name a PATH directory segment for each built-in
* runtime. Keeping the list per family prevents a Node/nvm directory on PATH
* from being reported as the active version of npm, Python, Maven or any other
* runtime (R27).
*/
const RUNTIME_FAMILY_ALIASES = {
	node: [
		"node",
		"nodejs",
		"nvm",
		"fnm",
		"volta"
	],
	npm: ["npm"],
	pnpm: ["pnpm"],
	python: [
		"python",
		"python3",
		"cpython",
		"pyenv",
		"py"
	],
	java: [
		"java",
		"jdk",
		"jre",
		"temurin",
		"corretto",
		"zulu",
		"sdkman",
		"graalvm"
	],
	maven: [
		"maven",
		"apache-maven",
		"m2"
	],
	gradle: ["gradle"],
	go: ["go", "golang"],
	rust: [
		"rust",
		"rustup",
		"rustc",
		"cargo"
	]
};
function escapeRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
function legacyEnvKeys(spec) {
	const legacy = LEGACY_DEFAULT_ENV_KEYS[spec.id];
	return legacy && legacy !== spec.envKey ? [legacy] : [];
}
function runtimeFamilyPattern(spec) {
	const body = (RUNTIME_FAMILY_ALIASES[spec.id.toLowerCase()] ?? [spec.id]).map((alias) => escapeRegExp(alias)).join("|");
	return new RegExp(`^(?:${body})(?:$|[-_.\\d])`, "i");
}
const SignatureKeySchema = Schema.object({
	id: Schema.string(),
	publicKey: Schema.string().required(),
	notAfter: Schema.string(),
	revoked: Schema.boolean()
});
/** Shared shape of the archive and index signature configuration. */
const SignatureSchema = Schema.object({
	algorithm: Schema.union([...SOURCE_SIGNATURE_ALGORITHMS]).required(),
	publicKey: Schema.string(),
	publicKeys: Schema.array(SignatureKeySchema),
	url: Schema.string().required(),
	format: Schema.union([...SOURCE_SIGNATURE_FORMATS]).default("raw"),
	maxValidityMs: Schema.natural(),
	revokedKeyIds: Schema.array(Schema.string()),
	threshold: Schema.natural(),
	gpgKeyring: Schema.string(),
	gpgHome: Schema.string()
});
const SourceSchema = Schema.object({
	id: Schema.string().required(),
	kind: Schema.union([
		"official",
		"custom",
		"mirror"
	]).default("custom"),
	url: Schema.string().required(),
	/** Higher values are tried first during install; defaults to 0. */
	priority: Schema.number().default(0),
	format: Schema.union([...SOURCE_FORMATS]).default("json"),
	/** Per-source override; inherit keeps the service-wide policy. */
	checksumPolicy: Schema.union([
		"inherit",
		"off",
		"warn",
		"require"
	]).default("inherit"),
	/** Optional detached signature; every archive must verify when present. */
	signature: SignatureSchema.required(false).default(void 0),
	/** Optional detached signature over the raw index body. */
	indexSignature: SignatureSchema.required(false).default(void 0)
});
const RuntimeEnvSchema = Schema.object({
	key: Schema.string().required(),
	value: Schema.string().required()
});
const LauncherSchema = Schema.object({
	name: Schema.string().required(),
	script: Schema.string().required()
});
const RuntimeSchema = Schema.object({
	id: Schema.string().required(),
	displayName: Schema.string().required(),
	adapter: Schema.union([
		"native",
		"auto",
		"nvm",
		"fnm",
		"volta",
		"sdkman",
		"pyenv",
		"pyenv-win",
		"gvm",
		"rustup"
	]).default("auto"),
	envKey: Schema.string().required(),
	root: Schema.string().required(),
	installRoots: Schema.array(Schema.string()).default([]),
	binSubdir: Schema.string().default(""),
	exe: Schema.string().required(),
	versionArgs: Schema.array(Schema.string()).default(["--version"]),
	sources: Schema.array(SourceSchema).default([]),
	env: Schema.array(RuntimeEnvSchema).default([]),
	pathTemplate: Schema.string(),
	pathSegments: Schema.array(Schema.string()).default([]),
	pathPriority: Schema.natural().default(0),
	launchers: Schema.array(LauncherSchema).default([]),
	probeHidden: Schema.boolean().default(true),
	probeUnknown: Schema.boolean().default(false)
});
/** Schemastery schema of {@link Config}. */
const Config = Schema.object({
	runtimes: Schema.array(RuntimeSchema).default([]),
	defaultMirror: Schema.union(["official", "custom"]).default("official"),
	offline: Schema.boolean().default(false).volatile().description("Refuse all network access"),
	dataDir: Schema.string(),
	downloadTimeoutMs: Schema.natural().default(18e4).volatile().description("Archive download inactivity timeout in milliseconds (reset on progress)"),
	partialMaxAgeMs: Schema.natural().default(864e5).volatile().description("Discard a .part file older than this (0 disables)"),
	partialMaxBytes: Schema.natural().default(0x40000000).volatile().description("Discard a .part file larger than this (0 disables)"),
	downloadMaxBytes: Schema.natural().default(0x80000000).volatile().description("Hard cap on one archive download in bytes (0 disables)"),
	downloadRetries: Schema.natural().default(1).volatile().description("Extra attempts after a retryable download failure"),
	cacheMaxBytes: Schema.natural().default(0x80000000).volatile().description("Download-cache budget per runtime; oldest archives evicted first (0 disables)"),
	indexTimeoutMs: Schema.natural().default(3e4).volatile().description("Version index inactivity timeout in milliseconds (reset on progress)"),
	probeTimeoutMs: Schema.natural().default(1e4).volatile().description("One version probe timeout in milliseconds"),
	probeBudgetMs: Schema.natural().default(15e3).volatile().description("Wall-clock budget of one PATH probe in milliseconds"),
	checksumPolicy: Schema.union([
		"off",
		"warn",
		"require"
	]).default("warn"),
	runtimeCacheMs: Schema.natural().default(6e4).volatile().description("Installed-version cache TTL in milliseconds"),
	lockTimeoutMs: Schema.natural().default(5e3).volatile().description("runtime.json lock wait in milliseconds"),
	lockStaleMs: Schema.natural().default(3e4).volatile().description("Age after which an abandoned runtime.json lock may be removed"),
	lockRetryMs: Schema.natural().default(25).volatile().description("Poll interval while another process holds the runtime.json lock"),
	indexCacheMs: Schema.natural().default(6e5).volatile().description("Remote index cache TTL in milliseconds")
});
/** Bounded backoff for a failed `runtime.json` save; exhausted stays visible. */
const SAVE_RETRY_DELAYS = [
	500,
	1e3,
	2e3,
	4e3,
	8e3
];
/** Canonical JSON so key order from disk or memory cannot fake a change. */
function canonicalJson(value) {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value && typeof value === "object") return `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
	return JSON.stringify(value) ?? "null";
}
function conflictPreview(value) {
	let text;
	try {
		text = JSON.stringify(value) ?? "null";
	} catch {
		text = String(value);
	}
	return text.length > 2e3 ? `${text.slice(0, 1997)}...` : text;
}
function configConflictField(path, base, mine, disk) {
	return {
		path: path || "<root>",
		base: conflictPreview(base),
		mine: conflictPreview(mine),
		disk: conflictPreview(disk)
	};
}
/** Apply a panel choice or record the field for a later decision. */
function resolveConflict(path, base, mine, disk, conflicts, choices) {
	const key = path || "<root>";
	if (choices?.[key] === "disk") return {
		resolved: true,
		value: disk
	};
	if (choices?.[key] === "mine") return {
		resolved: true,
		value: mine
	};
	conflicts.push(configConflictField(key, base, mine, disk));
	return {
		resolved: false,
		value: mine
	};
}
function isRecord(value) {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
/** Deep, JSON-safe copy of the configuration half of a runtime document. */
function configOf(doc) {
	const copy = { ...doc };
	delete copy.jobs;
	return JSON.parse(JSON.stringify(copy));
}
/** Fingerprint everything except the mergeable job history. */
function configFingerprint(doc) {
	return canonicalJson(configOf(doc));
}
/**
* Merge arrays of records that carry a unique string `id` (source lists). The
* id is the identity, so two windows adding different sources do not conflict.
* Arrays without ids, or with duplicate ids, stay conservative and conflict.
*/
function mergeConfigArray(base, memory, disk, path, conflicts, choices) {
	const keyed = (value) => isRecord(value) && typeof value.id === "string";
	if (![
		...base,
		...memory,
		...disk
	].every(keyed)) return resolveConflict(path, base, memory, disk, conflicts, choices).value;
	const index = (items) => {
		const map = /* @__PURE__ */ new Map();
		for (const item of items) {
			if (!keyed(item) || map.has(item.id)) return /* @__PURE__ */ new Map();
			map.set(item.id, item);
		}
		return map;
	};
	const baseItems = index(base);
	const memoryItems = index(memory);
	const diskItems = index(disk);
	if (baseItems.size !== base.length || memoryItems.size !== memory.length || diskItems.size !== disk.length) return resolveConflict(path, base, memory, disk, conflicts, choices).value;
	const ids = /* @__PURE__ */ new Set([
		...baseItems.keys(),
		...memoryItems.keys(),
		...diskItems.keys()
	]);
	const merged = [];
	for (const id of ids) {
		const value = mergeConfigValue(baseItems.get(id), memoryItems.get(id), diskItems.get(id), `${path}[${id}]`, conflicts, choices);
		if (value !== void 0) merged.push(value);
	}
	return merged;
}
/**
* Three-way merge one configuration value. If only one side moved from the
* baseline, that side wins. If both moved identically, the value is stable.
* Plain records merge recursively and id-keyed arrays merge by id, so two
* windows editing different runtimes, fields or sources do not discard each
* other; arrays and scalars that both moved differently are genuine conflicts.
*/
function mergeConfigValue(base, memory, disk, path, conflicts, choices) {
	const memoryJson = canonicalJson(memory);
	const diskJson = canonicalJson(disk);
	const baseJson = canonicalJson(base);
	if (memoryJson === diskJson) return memory;
	if (memoryJson === baseJson) return disk;
	if (diskJson === baseJson) return memory;
	if (Array.isArray(memory) && Array.isArray(disk) && (base === void 0 || Array.isArray(base))) return mergeConfigArray(Array.isArray(base) ? base : [], memory, disk, path, conflicts, choices);
	if (isRecord(memory) && isRecord(disk) && (base === void 0 || isRecord(base))) {
		const baseRecord = isRecord(base) ? base : {};
		const merged = {};
		const keys = /* @__PURE__ */ new Set([
			...Object.keys(baseRecord),
			...Object.keys(memory),
			...Object.keys(disk)
		]);
		for (const key of keys) {
			const value = mergeConfigValue(baseRecord[key], memory[key], disk[key], path ? `${path}.${key}` : key, conflicts, choices);
			if (value !== void 0) merged[key] = value;
		}
		return merged;
	}
	return resolveConflict(path, base, memory, disk, conflicts, choices).value;
}
/** Merge the configuration halves; conflicts list overlapping field paths. */
function mergeConfig(base, memory, disk, choices) {
	const conflicts = [];
	return {
		value: mergeConfigValue(base, memory, disk, "", conflicts, choices),
		conflicts
	};
}
/** Pick the more advanced record when merging job history from two processes. */
function preferredJob(left, right) {
	const leftRunning = left.status === "running";
	if (leftRunning !== (right.status === "running")) return leftRunning ? right : left;
	return (right.finishedAt ?? 0) > (left.finishedAt ?? 0) ? right : left;
}
// src/pathprobe.ts
const execFileAsync = promisify(execFile);
/** Every scope a probe may read. */
const PATH_SCOPES = [
	"process",
	"user",
	"sys"
];
/** Run one version command and return the combined output. */
async function runVersionCommand(binary, args, timeoutMs, options = {}) {
	const needsShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(binary);
	const command = needsShell ? process.env.ComSpec ?? "cmd.exe" : binary;
	const argv = needsShell ? [
		"/d",
		"/s",
		"/c",
		`""${binary}" ${args.map((arg) => `"${arg}"`).join(" ")}"`
	] : [...args];
	const { stdout, stderr } = await execFileAsync(command, argv, {
		windowsHide: options.hidden !== false,
		windowsVerbatimArguments: needsShell,
		timeout: timeoutMs,
		maxBuffer: 4194304,
		env: sanitizeEnv(process.env)
	});
	return `${stdout}\n${stderr}`.trim();
}
/** Expand `%VAR%` on Windows and `$VAR` / `${VAR}` elsewhere. */
function expandPathValue(value, env = process.env, windows = process.platform === "win32") {
	if (!windows) return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/gu, (match, braced, plain) => env[braced ?? plain ?? ""] ?? match);
	const lookup = (name) => {
		const wanted = name.toUpperCase();
		for (const key of Object.keys(env)) if (key.toUpperCase() === wanted) return env[key];
	};
	return value.replace(/%([^%]+)%/gu, (match, name) => lookup(name) ?? match);
}
/**
* Drop the quote pair some legacy PATH writers wrap around one segment.
* `"C:\Program Files\x"` and `'~/bin'` both reach the prober as raw text.
*/
function cleanPathSegment(segment) {
	const value = segment.trim();
	const head = value[0];
	if (value.length >= 2 && (head === "\"" || head === "'") && value.endsWith(head)) return value.slice(1, -1).trim();
	return value;
}
/** Version carried by a directory name, or by its parent for `bin` folders. */
function folderVersion(dir) {
	for (const candidate of [basename(dir), basename(dirname(dir))]) {
		const parsed = parseVersion(candidate);
		if (parsed) return parsed;
		const loose = candidate.match(/(\d+(?:\.\d+){1,3})/u);
		if (loose?.[1]) return loose[1];
	}
}
/** Executable names a directory may contain for one runtime family. */
function exeNames(spec, windows) {
	const base = basename(spec.exe);
	const stem = base.replace(/\.(exe|cmd|bat|ps1)$/iu, "");
	const names = /* @__PURE__ */ new Set([base]);
	if (windows) for (const ext of [
		".exe",
		".cmd",
		".bat",
		".ps1"
	]) names.add(`${stem}${ext}`);
	else names.add(stem);
	return [...names];
}
/** Directory that a runtime's executables live in below one version root. */
function exeDirOf(versionPath, binSubdir) {
	return binSubdir ? join(versionPath, binSubdir) : versionPath;
}
/** Executable subdirectory inferred from the spec when none is configured. */
function exeSubdirOf(spec, kindSubdir = "") {
	const configured = kindSubdir.trim() || spec.binSubdir?.trim() || "";
	if (configured) return configured;
	const dir = dirname(spec.exe);
	return dir === "." || dir === "" ? "" : dir;
}
/**
* Render the PATH segment for one runtime. The default keeps the variable
* reference instead of the absolute install path, so PATH reads as
* `%JAVA_HOME%\bin` (Windows) or `$JAVA_HOME/bin` (POSIX) and the install
* location stays in one place: the home variable.
*
* Custom templates accept `{env}` / `{home}` (variable reference), `{bin}`
* (executable subdirectory), `{env:NAME}` (reference to another variable) and
* literal separators.
*/
function renderPathSegment(envKey, binSubdir, windows, template) {
	const env = windows ? `%${envKey}%` : `$${envKey}`;
	const bin = binSubdir.trim().replace(/^[\\/]+|[\\/]+$/gu, "");
	const sep = windows ? "\\" : "/";
	const custom = template?.trim();
	if (!custom) return bin ? `${env}${sep}${bin}` : env;
	let text = custom.replace(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/giu, (_match, name) => windows ? `%${name}%` : `$${name}`).replace(/\{env\}/giu, env).replace(/\{home\}/giu, env).replace(/\{bin\}/giu, bin);
	text = text.replace(/\\+/gu, "\\").replace(/\/+/gu, "/");
	if (windows) text = text.replace(/\//gu, "\\").replace(/\\+/gu, "\\");
	text = text.replace(/[\\/]+$/gu, "");
	return text;
}
async function isDirectory(path) {
	try {
		return (await stat(path)).isDirectory();
	} catch {
		return false;
	}
}
async function exists(path) {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}
/** Find the runtime executables that a directory contains. */
async function matchExecutables(dir, specs, windows) {
	let entries;
	try {
		entries = (await readdir(dir, { withFileTypes: true })).filter((entry) => !entry.isDirectory()).map((entry) => entry.name);
	} catch {
		return [];
	}
	const present = new Map(entries.map((name) => [name.toLowerCase(), name]));
	const found = [];
	for (const spec of specs) for (const name of exeNames(spec, windows)) {
		const actual = present.get(name.toLowerCase());
		if (actual) {
			found.push({
				spec,
				exe: actual
			});
			break;
		}
	}
	return found;
}
/** Probe one directory: existence plus every runtime executable inside it. */
async function probeDirectory(dir, specs, options = {}) {
	const windows = options.windows ?? process.platform === "win32";
	const runner = options.runner ?? runVersionCommand;
	const timeoutMs = options.timeoutMs ?? 1e4;
	const present = await exists(dir);
	const directory = present && await isDirectory(dir);
	if (!directory) return {
		exists: present,
		isDirectory: directory,
		hits: []
	};
	const hits = [];
	const inferred = folderVersion(dir);
	for (const { spec, exe } of await matchExecutables(dir, specs, windows)) {
		const hit = {
			runtimeId: spec.id,
			exe,
			shadowed: false,
			verified: false
		};
		if (inferred) hit.folderVersion = inferred;
		if (options.verify !== false && (options.verifyGuard?.() ?? true)) try {
			const raw = await runner(join(dir, exe), spec.versionArgs, timeoutMs, { hidden: spec.probeHidden !== false });
			const detected = parseVersion(raw);
			if (detected) {
				hit.version = detected;
				hit.verified = true;
			} else {
				hit.version = inferred;
				hit.error = `无法从输出中识别版本: ${raw.slice(0, 120)}`;
			}
		} catch (error) {
			hit.version = inferred;
			hit.error = error.message.slice(0, 120);
		}
		else hit.version = inferred;
		hits.push(hit);
	}
	return {
		exists: present,
		isDirectory: directory,
		hits
	};
}
function normalize(dir, windows) {
	return normalizeSegment(dir, windows);
}
function managedByOf(dir, managed, windows) {
	if (!managed) return void 0;
	const target = normalize(dir, windows);
	for (const [runtimeId, segment] of Object.entries(managed)) {
		const base = normalize(segment, windows);
		if (!base) continue;
		if (target === base || target.startsWith(`${base}${windows ? "\\" : "/"}`)) return runtimeId;
	}
}
/**
* Probe the selected PATH scopes and manual roots, then report per-runtime
* shadowing and multi-version conflicts.
*/
async function probePath(input) {
	const windows = input.windows ?? process.platform === "win32";
	const env = input.env ?? process.env;
	const warnings = [];
	const segments = [];
	const sourceCounts = /* @__PURE__ */ new Map();
	const seen = /* @__PURE__ */ new Map();
	const timeoutMs = input.timeoutMs ?? 1e4;
	const maxVerifyRuns = input.maxVerifyRuns ?? 40;
	const budget = input.budgetMs ?? 2e4;
	const deadline = input.verify === false ? Number.POSITIVE_INFINITY : Date.now() + budget;
	let verifyRuns = 0;
	let verifySkipped = 0;
	const allowVerify = () => {
		if (input.verify === false) return false;
		if (verifyRuns >= maxVerifyRuns || Date.now() >= deadline) {
			verifySkipped += 1;
			return false;
		}
		verifyRuns += 1;
		return true;
	};
	const push = async (raw, source) => {
		const text = raw.trim();
		if (!text) return;
		const dir = cleanPathSegment(text);
		if (!dir) return;
		if (source !== "manual") sourceCounts.set(source, (sourceCounts.get(source) ?? 0) + 1);
		const key = normalize(dir, windows);
		const existing = seen.get(key);
		if (existing) {
			const sameSource = existing.source === source;
			segments.push({
				index: segments.length,
				source,
				raw: text,
				dir,
				exists: segments[existing.index]?.exists ?? false,
				isDirectory: segments[existing.index]?.isDirectory ?? false,
				duplicate: sameSource,
				sharedWith: sameSource ? void 0 : [existing.source],
				hits: []
			});
			if (sameSource) warnings.push(`同一来源内重复出现：${dir}`);
			else {
				const owner = segments[existing.index];
				if (owner) owner.sharedWith = [.../* @__PURE__ */ new Set([...owner.sharedWith ?? [], source])];
			}
			return;
		}
		seen.set(key, {
			index: segments.length,
			source
		});
		const probed = await probeDirectory(dir, input.specs, {
			verify: input.verify,
			timeoutMs,
			windows,
			runner: input.runner,
			verifyGuard: allowVerify
		});
		if (!probed.exists) warnings.push(`PATH 目录不存在：${dir}`);
		const companionFor = Object.entries(input.companions ?? {}).find(([, dirs]) => dirs.some((item) => normalizeSegment(item, windows) === normalizeSegment(dir, windows)))?.[0];
		segments.push({
			index: segments.length,
			source,
			raw,
			dir,
			exists: probed.exists,
			isDirectory: probed.isDirectory,
			duplicate: false,
			managedBy: managedByOf(dir, input.managed, windows) ?? companionFor,
			companion: Boolean(companionFor),
			hits: probed.hits
		});
	};
	const ordered = [...input.paths];
	for (const value of ordered) {
		if (value.available === false) continue;
		if (!value.value) continue;
		const expanded = expandPathValue(value.value, env, windows);
		for (const segment of splitPath(expanded, windows)) await push(segment, value.source);
	}
	for (const root of input.manualRoots ?? []) await push(root, "manual");
	if (verifySkipped > 0) warnings.push(`执行校验已达上限（${maxVerifyRuns} 次 / ${Math.round(budget / 1e3)} 秒），${verifySkipped} 个命中改用目录名推断版本`);
	const firstHit = /* @__PURE__ */ new Map();
	for (const segment of segments) {
		if (segment.duplicate || segment.source === "manual" || segment.companion) continue;
		for (const hit of segment.hits) if (firstHit.get(hit.runtimeId) === void 0) firstHit.set(hit.runtimeId, segment.index);
		else hit.shadowed = true;
	}
	const conflicts = [];
	for (const spec of input.specs) {
		const rows = segments.filter((segment) => !segment.duplicate && !segment.companion && segment.source !== "manual" && segment.hits.some((hit) => hit.runtimeId === spec.id));
		if (rows.length < 2) continue;
		const versions = rows.map((segment) => segment.hits.find((hit) => hit.runtimeId === spec.id)?.version).filter((value) => Boolean(value));
		const first = rows[0].hits.find((hit) => hit.runtimeId === spec.id);
		const highest = versions.length ? [...versions].sort((a, b) => compareVersions(b, a))[0] : void 0;
		const autoFixable = Boolean(highest && first?.version && compareVersions(first.version, highest) === 0);
		conflicts.push({
			runtimeId: spec.id,
			code: new Set(versions).size > 1 ? "C_ver" : "C_dup",
			segments: rows.map((segment) => segment.index),
			versions,
			autoFixable,
			message: `${spec.displayName || spec.id}：PATH 中有 ${rows.length} 个目录提供 ${spec.id}（${rows.map((segment) => `#${segment.index + 1}`).join("、")}），` + (versions.length ? `版本 ${versions.join(" / ")}；` : "") + "只有最靠前的目录生效"
		});
	}
	const runtimes = new Set(segments.flatMap((segment) => segment.hits.map((hit) => hit.runtimeId)));
	const summary = {
		segments: segments.length,
		missing: segments.filter((segment) => !segment.exists).length,
		duplicates: segments.filter((segment) => segment.duplicate).length,
		runtimes: runtimes.size,
		shadowed: segments.reduce((total, segment) => total + segment.hits.filter((hit) => hit.shadowed).length, 0)
	};
	const scopeRows = ordered.map((value) => ({
		source: value.source,
		available: value.available !== false,
		reason: value.reason,
		count: sourceCounts.get(value.source) ?? 0
	}));
	return {
		platform: windows ? "win32" : "posix",
		sources: scopeRows,
		segments,
		conflicts,
		warnings,
		summary
	};
}
// src/activation-path.ts
/** Executable subdirectory of one runtime on this platform. */
function exeSubdir(spec, kind) {
	return exeSubdirOf(spec, kind === "native" ? "" : adapterBinSubdir(kind));
}
/**
* Managed PATH segments of every runtime: the literal home, the executable
* directory and every rendered reference (primary plus secondary segments
* such as CARGO_HOME/bin). Callers expand these against the activation env.
*/
function managedSegments(specs, managed, env) {
	return Object.entries(managed).flatMap(([id, segment]) => {
		const spec = specs.find((item) => item.id === id);
		if (!spec) return [segment];
		const kind = spec.adapter && spec.adapter !== "auto" ? spec.adapter : "native";
		const sub = exeSubdirOf(spec, kind === "native" ? "" : adapterBinSubdir(kind));
		const templates = spec.pathSegments && spec.pathSegments.length > 0 ? spec.pathSegments : [spec.pathTemplate ?? ""];
		const rendered = templates.map((template) => renderPathSegment(spec.envKey, sub, WINDOWS, template));
		const legacy = spec.pathTemplate ? [renderPathSegment(spec.envKey, sub, WINDOWS, spec.pathTemplate)] : [];
		const legacyDefault = legacyEnvKeys(spec).flatMap((key) => {
			const refs = templates.map((template) => renderPathSegment(key, sub, WINDOWS, template));
			if (spec.pathTemplate) refs.push(renderPathSegment(key, sub, WINDOWS, spec.pathTemplate));
			return [
				...refs,
				...refs.map((reference) => expandPathValue(reference, env, WINDOWS)),
				...refs.map((reference) => expandPathValue(reference, {
					...env,
					[key]: segment
				}, WINDOWS))
			];
		});
		return [
			segment,
			exeDirOf(segment, sub),
			...rendered,
			...legacy,
			...rendered.map((reference) => expandPathValue(reference, env, WINDOWS)),
			...legacy.map((reference) => expandPathValue(reference, env, WINDOWS)),
			...legacyDefault
		];
	});
}
/** Expanded secondary segments (Rust cargo bin, Python Scripts) per family. */
function companionSegments(specs, managed, env) {
	const out = {};
	for (const [id, home] of Object.entries(managed)) {
		const spec = specs.find((item) => item.id === id);
		if (!spec?.pathSegments || spec.pathSegments.length < 2) continue;
		const kind = spec.adapter && spec.adapter !== "auto" ? spec.adapter : "native";
		const sub = exeSubdirOf(spec, kind === "native" ? "" : adapterBinSubdir(kind));
		const scoped = {
			...env,
			[spec.envKey]: home
		};
		const list = [];
		for (const [index, template] of spec.pathSegments.entries()) {
			if (index === 0) continue;
			const ref = renderPathSegment(spec.envKey, sub, WINDOWS, template);
			const expanded = expandPathValue(ref, scoped, WINDOWS);
			if (!expanded || expanded === ref) continue;
			list.push(expanded);
		}
		if (list.length > 0) out[id] = list;
	}
	return out;
}
/**
* Environment used to expand PATH references: process env first, then every
* managed home as a fallback, then the authoritative scope view, then adapter
* extras and the activation home. The scope wins over stale ledger homes so
* `%VAR%\bin` expands to the value the user actually has.
*/
function activationEnv(specs, values, managed, spec, home, extra) {
	const env = { ...process.env };
	for (const [id, dir] of Object.entries(managed)) {
		const target = specs.find((item) => item.id === id);
		if (target) env[target.envKey] = dir;
	}
	for (const [key, entry] of Object.entries(values)) if (entry?.value !== void 0) env[key] = entry.value;
	Object.assign(env, extra);
	env[spec.envKey] = home;
	return env;
}
/** Drop managed/duplicate entries, then prepend every new segment in order. */
function composePath(current, next, own, env) {
	const keyOf = (segment) => {
		const expanded = expandPathValue(cleanPathSegment(segment), env, WINDOWS);
		return normalizeSegment(expanded, WINDOWS);
	};
	const ownKeys = new Set(own.map(keyOf).filter(Boolean));
	const nextList = [];
	const seen = /* @__PURE__ */ new Set();
	for (const segment of next) {
		const key = keyOf(segment);
		if (!key || seen.has(key)) continue;
		seen.add(key);
		nextList.push(segment);
	}
	const kept = [];
	for (const segment of splitPath(current, WINDOWS)) {
		const key = keyOf(segment);
		if (!key || ownKeys.has(key) || seen.has(key)) continue;
		seen.add(key);
		kept.push(segment);
	}
	return joinPath([...nextList, ...kept], WINDOWS);
}
/**
* Keep package-manager shims ahead of the Node segment and keep ordinary
* runtimes behind higher-priority managed segments. Unmanaged PATH entries
* always stay after the managed block.
*/
function orderPath(specs, current, spec, managed, env) {
	const priority = spec.pathPriority ?? 0;
	const priorities = /* @__PURE__ */ new Map();
	for (const [id, home] of Object.entries(managed)) {
		const owner = specs.find((item) => item.id === id);
		if (!owner) continue;
		const ownerPriority = owner.pathPriority ?? 0;
		for (const segment of managedSegments(specs, { [id]: home }, env)) {
			const key = normalizeSegment(expandPathValue(cleanPathSegment(segment), env, WINDOWS), WINDOWS);
			if (key) priorities.set(key, ownerPriority);
		}
	}
	const segments = splitPath(current, WINDOWS);
	if (segments.length < 2) return current;
	const primary = segments[0];
	const rest = segments.slice(1);
	const keyOf = (segment) => normalizeSegment(expandPathValue(cleanPathSegment(segment), env, WINDOWS), WINDOWS);
	let index = 0;
	if (priority > 0) {
		const firstLower = rest.findIndex((segment) => {
			const ownerPriority = priorities.get(keyOf(segment));
			return ownerPriority !== void 0 && ownerPriority < priority;
		});
		if (firstLower >= 0) index = firstLower;
	} else {
		let lastHigher = -1;
		for (const [indexInRest, segment] of rest.entries()) {
			const ownerPriority = priorities.get(keyOf(segment));
			if (ownerPriority !== void 0 && ownerPriority > priority) lastHigher = indexInRest;
		}
		if (lastHigher >= 0) index = lastHigher + 1;
	}
	return joinPath([
		...rest.slice(0, index),
		primary,
		...rest.slice(index)
	], WINDOWS);
}
// src/source-validation.ts
/**
* Validate and normalize one user-supplied custom source before it is persisted.
* Built-in source ids are rejected because those must be overridden in Config.
* Signature key material and keyring structure keep the established
* `E_SIGNATURE_INVALID` contract: a bad trust root is a configuration error,
* not a generic value error.
*/
function normalizeSourceInput(runtimeId, source, builtinSources) {
	let parsedUrl;
	try {
		parsedUrl = new URL(source.url);
	} catch {
		parsedUrl = void 0;
	}
	if (!parsedUrl || parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") throw new EnvError(ErrorCode.valueInvalid, "source URL must use http or https");
	if (!isSourceFormat(source.format)) throw new EnvError(ErrorCode.valueInvalid, `unsupported source format: ${String(source.format)}; expected ${SOURCE_FORMATS.join(", ")}`);
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(source.id)) throw new EnvError(ErrorCode.valueInvalid, "source id must be 1-64 letters, digits, dots, underscores or dashes");
	const priority = source.priority ?? 0;
	if (!Number.isFinite(priority)) throw new EnvError(ErrorCode.valueInvalid, "source priority must be a finite number");
	const checksumPolicy = source.checksumPolicy ?? "inherit";
	if (![
		"inherit",
		"off",
		"warn",
		"require"
	].includes(checksumPolicy)) throw new EnvError(ErrorCode.valueInvalid, `unsupported checksum policy: ${String(checksumPolicy)}; expected inherit, off, warn or require`);
	if (builtinSources.some((item) => item.id === source.id)) throw new EnvError(ErrorCode.valueInvalid, `source ${source.id} is built into ${runtimeId}; override it in Config`);
	if (source.signature || source.indexSignature) {
		if ((source.signature?.format ?? "raw") === "manifest") throw new EnvError(ErrorCode.valueInvalid, "manifest signature format is only supported for indexSignature");
		for (const signature of [source.signature, source.indexSignature]) {
			if (!signature) continue;
			if (!SOURCE_SIGNATURE_ALGORITHMS.includes(signature.algorithm)) throw new EnvError(ErrorCode.valueInvalid, `unsupported signature algorithm: ${String(signature.algorithm)}`);
			const format = signature.format ?? "raw";
			if (!SOURCE_SIGNATURE_FORMATS.includes(format)) throw new EnvError(ErrorCode.valueInvalid, `unsupported signature format: ${String(format)}`);
			if (signature.algorithm === "gpg") {
				if (signature !== source.signature) throw new EnvError(ErrorCode.valueInvalid, "gpg signatures are only supported for archive signatures, not indexSignature");
				if (format !== "raw") throw new EnvError(ErrorCode.valueInvalid, "gpg signatures must use the raw format");
				if (signature.threshold !== void 0 && signature.threshold > 1) throw new EnvError(ErrorCode.valueInvalid, "gpg signatures do not support a threshold above 1");
				if (!signature.gpgKeyring?.trim()) throw new EnvError(ErrorCode.signatureInvalid, "gpg signature requires a gpgKeyring");
				signatureUrlFor(signature, "https://example.test/archive");
				continue;
			}
			if (signature.maxValidityMs !== void 0) {
				if (signature !== source.indexSignature || format !== "manifest") throw new EnvError(ErrorCode.valueInvalid, "maxValidityMs is only valid for a manifest index signature");
				if (!Number.isSafeInteger(signature.maxValidityMs) || signature.maxValidityMs < 0) throw new EnvError(ErrorCode.valueInvalid, "maxValidityMs must be a non-negative safe integer");
			}
			const threshold = signature.threshold ?? 1;
			if (!Number.isInteger(threshold) || threshold < 1 || threshold > 8) throw new EnvError(ErrorCode.signatureInvalid, `threshold must be an integer between 1 and 8`);
			if (threshold > 1 && format !== "raw") throw new EnvError(ErrorCode.signatureInvalid, "threshold above 1 is only valid for raw Ed25519 signatures");
			const parsedKeys = signatureKeyList(signature);
			if (parsedKeys.every((key) => key.revoked)) throw new EnvError(ErrorCode.signatureInvalid, "all signature keys are revoked");
			if (threshold > parsedKeys.length) throw new EnvError(ErrorCode.signatureInvalid, `threshold ${threshold} exceeds the ${parsedKeys.length} configured keys`);
			signatureUrlFor(signature, "https://example.test/archive");
		}
	}
	return {
		...source,
		priority,
		checksumPolicy,
		...source.signature ? { signature: {
			...source.signature,
			format: source.signature.format ?? "raw"
		} } : {},
		...source.indexSignature ? { indexSignature: {
			...source.indexSignature,
			format: source.indexSignature.format ?? "raw"
		} } : {}
	};
}
// src/file-lock.ts
/**
* Advisory cross-process lock for one file.
*
* `open(path, "wx")` is atomic on every platform Node supports, so the lock is
* the lock file itself; the payload only carries the owner pid for stale
* detection. This is not a distributed lock: it serializes hosts that share a
* `dataDir` on one machine, which is exactly the multi-window case.
* @module dsh-env-runtime/file-lock
*/
const DEFAULTS = {
	timeoutMs: 5e3,
	staleMs: 3e4,
	retryMs: 25
};
/** True when a process with `pid` exists; EPERM still means alive. */
function isProcessAlive(pid) {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
}
/**
* Read the lock payload. `undefined` means the file is gone; `{}` means it
* exists but cannot be read or parsed, which must never be claimed as own.
*/
async function readOwner(path) {
	let raw;
	try {
		raw = await readFile(path, "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return void 0;
		return {};
	}
	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return {};
	}
	return {
		pid: typeof parsed.pid === "number" ? parsed.pid : void 0,
		at: typeof parsed.at === "number" ? parsed.at : void 0,
		nonce: typeof parsed.nonce === "string" ? parsed.nonce : void 0
	};
}
/** A lock is stale when its owner is gone or the file is older than `staleMs`. */
async function isLockStale(path, staleMs = DEFAULTS.staleMs) {
	let age;
	try {
		age = Date.now() - (await stat(path)).mtimeMs;
	} catch {
		return true;
	}
	const owner = await readOwner(path);
	if (owner?.pid !== void 0 && !isProcessAlive(owner.pid)) return true;
	return age > staleMs;
}
function delay(ms) {
	return new Promise((resolve) => {
		setTimeout(resolve, ms).unref?.();
	});
}
/** Acquire the lock or throw `stateLocked` after `timeoutMs`. */
async function acquireFileLock(path, options = {}) {
	const timeoutMs = options.timeoutMs ?? DEFAULTS.timeoutMs;
	const staleMs = options.staleMs ?? DEFAULTS.staleMs;
	const retryMs = options.retryMs ?? DEFAULTS.retryMs;
	const deadline = Date.now() + timeoutMs;
	const openFile = options.openFile ?? open;
	for (;;) {
		let handle;
		try {
			handle = await openFile(path, "wx", 384);
		} catch (error) {
			if (error.code !== "EEXIST") throw error;
		}
		if (handle !== void 0) {
			const nonce = randomUUID();
			try {
				try {
					await handle.writeFile(JSON.stringify({
						pid: process.pid,
						at: Date.now(),
						nonce
					}));
				} finally {
					await handle.close();
				}
			} catch (error) {
				await unlink(path).catch(() => void 0);
				throw error;
			}
			return { release: () => releaseFileLock(path, nonce) };
		}
		if (await isLockStale(path, staleMs)) try {
			await unlink(path);
			continue;
		} catch (error) {
			if (error.code === "ENOENT") continue;
		}
		if (Date.now() >= deadline) throw new EnvError(ErrorCode.stateLocked, `timed out after ${timeoutMs}ms waiting for lock ${path}`);
		await delay(retryMs);
	}
}
/**
* Remove a lock file; a missing file is success. When `token` is given, the
* file is removed only if it still carries that token, so a stale takeover by
* another process is not undone.
*/
async function releaseFileLock(path, token) {
	if (token !== void 0) {
		const owner = await readOwner(path);
		if (owner !== void 0 && owner.nonce !== token) return;
	}
	await unlink(path).catch((error) => {
		if (error.code !== "ENOENT") throw error;
	});
}
// src/jobs.ts
/**
* Small in-process job registry for long runtime operations.
* The host `ctx.jobs` surface is owner/session oriented; runtime installs are
* service-owned work, so they keep one stable id and a pollable projection here.
* @module dsh-env-runtime/jobs
*/
const JOB_STATUSES = /* @__PURE__ */ new Set([
	"running",
	"completed",
	"failed",
	"killed",
	"interrupted"
]);
const MAX_LOG_TAIL = 24;
const MAX_LOG_LINE = 300;
function appendJobLog(record, line) {
	const clean = sanitizeDiagnosticText(line, MAX_LOG_LINE);
	if (!clean) return;
	const next = [...record.logTail ?? [], clean];
	if (next.length > MAX_LOG_TAIL) next.splice(0, next.length - MAX_LOG_TAIL);
	record.logTail = next;
}
function validLogTail(value) {
	if (!Array.isArray(value)) return void 0;
	const out = [];
	for (const line of value) {
		if (typeof line !== "string") continue;
		const clean = sanitizeDiagnosticText(line, MAX_LOG_LINE);
		if (clean) out.push(clean);
	}
	const tail = out.slice(-24);
	return tail.length > 0 ? tail : void 0;
}
/** Keep only a well-formed retry request; older or hand-edited records lose it. */
function validRequest(value) {
	const request = value;
	if (typeof request?.runtimeId !== "string" || typeof request?.version !== "string") return;
	return {
		runtimeId: request.runtimeId,
		version: request.version,
		sourceId: typeof request.sourceId === "string" ? request.sourceId : void 0
	};
}
/** Bounded registry: settled jobs stay visible for a while, then fall out. */
var RuntimeJobs = class {
	retain;
	persistence;
	onFailure;
	records = /* @__PURE__ */ new Map();
	seq = 0;
	constructor(retain = 20, persistence, onFailure) {
		this.retain = retain;
		this.persistence = persistence;
		this.onFailure = onFailure;
	}
	/**
	* Repopulate from a previous process. A job still marked `running` is only
	* interrupted when its owner is gone; a live foreign owner keeps it running
	* (another host sharing this dataDir may still be installing), but it is not
	* cancellable from here. The caller persists the corrected projection once.
	*/
	restore(views, options = {}) {
		const isAlive = options.isAlive ?? isProcessAlive;
		for (const view of views) {
			if (!view || typeof view.id !== "string" || typeof view.label !== "string") continue;
			if (view.kind !== "install" && view.kind !== "remove") continue;
			if (typeof view.startedAt !== "number") continue;
			if (!JOB_STATUSES.has(view.status)) continue;
			if (this.records.has(view.id)) continue;
			const foreignRunning = view.status === "running" && view.ownerPid !== void 0 && view.ownerPid !== process.pid && isAlive(view.ownerPid);
			const interrupted = view.status === "running" && !foreignRunning;
			this.records.set(view.id, {
				id: view.id,
				kind: view.kind,
				label: view.label,
				status: interrupted ? "interrupted" : view.status,
				progress: void 0,
				logTail: validLogTail(view.logTail),
				result: interrupted ? void 0 : view.result,
				error: interrupted ? {
					code: "E_JOB_INTERRUPTED",
					message: "host restarted before the job finished"
				} : view.error,
				startedAt: view.startedAt,
				finishedAt: interrupted ? Date.now() : view.finishedAt,
				ownerPid: view.ownerPid,
				request: validRequest(view.request),
				controller: new AbortController(),
				promise: Promise.resolve(),
				seq: ++this.seq,
				owned: false
			});
		}
		this.trim();
	}
	/** Start one job and return its id immediately. */
	start(kind, label, runner, request) {
		const id = `${kind}-${randomUUID().slice(0, 8)}`;
		const controller = new AbortController();
		const record = {
			id,
			kind,
			label,
			status: "running",
			startedAt: Date.now(),
			ownerPid: process.pid,
			request: validRequest(request),
			controller,
			promise: Promise.resolve(),
			seq: ++this.seq,
			owned: true
		};
		record.promise = runner({
			signal: controller.signal,
			progress: (line) => {
				if (record.status === "running") {
					record.progress = line;
					appendJobLog(record, line);
				}
			}
		}).then((result) => {
			if (record.status === "running") {
				record.status = "completed";
				record.result = result;
			}
			record.finishedAt = Date.now();
			record.progress = void 0;
			this.trim();
			this.notify();
		}, (error) => {
			if (record.status === "running") {
				record.status = "failed";
				const value = error;
				record.error = {
					code: typeof value?.code === "string" ? value.code : "E_PROVIDER_FAILED",
					message: typeof value?.message === "string" ? value.message : String(error)
				};
				appendJobLog(record, `${record.error.code}: ${record.error.message}`);
			}
			record.finishedAt = Date.now();
			record.progress = void 0;
			this.trim();
			this.notify();
			this.notifyFailure(record);
		});
		this.records.set(id, record);
		this.trim();
		this.notify();
		return id;
	}
	/** All visible jobs, newest first. */
	list() {
		return [...this.records.values()].sort((left, right) => right.startedAt - left.startedAt || right.seq - left.seq).map((record) => this.view(record));
	}
	/**
	* Adopt jobs started by another process and refresh already-known foreign
	* jobs from the disk projection. Records owned by this process stay
	* authoritative: disk never rewinds them. A foreign job whose owner is gone
	* is shown as interrupted instead of running forever.
	*/
	syncExternal(views, isAlive = isProcessAlive) {
		let changed = false;
		for (const source of views) {
			if (!source || typeof source.id !== "string" || typeof source.startedAt !== "number" || !JOB_STATUSES.has(source.status)) continue;
			const record = this.records.get(source.id);
			if (record?.owned) continue;
			const status = source.status === "running" && (source.ownerPid === void 0 || !isAlive(source.ownerPid)) ? "interrupted" : source.status;
			if (!record) {
				const external = {
					...source,
					status,
					logTail: validLogTail(source.logTail),
					request: validRequest(source.request),
					controller: new AbortController(),
					promise: Promise.resolve(),
					seq: ++this.seq,
					owned: false
				};
				if (status === "interrupted" && !external.error) external.error = {
					code: "E_JOB_INTERRUPTED",
					message: "owner process is gone before the job finished"
				};
				this.records.set(source.id, external);
				changed = true;
				continue;
			}
			if (record.status === status && record.progress === source.progress && JSON.stringify(record.logTail) === JSON.stringify(validLogTail(source.logTail)) && record.finishedAt === source.finishedAt && JSON.stringify(record.result) === JSON.stringify(source.result) && JSON.stringify(record.error) === JSON.stringify(source.error)) continue;
			record.status = status;
			record.progress = source.progress;
			record.logTail = validLogTail(source.logTail);
			record.result = source.result;
			record.error = status === "interrupted" && !source.error ? {
				code: "E_JOB_INTERRUPTED",
				message: "owner process is gone before the job finished"
			} : source.error;
			record.finishedAt = source.finishedAt;
			changed = true;
		}
		if (changed) this.trim();
		return changed;
	}
	/** One job or `undefined`. */
	get(id) {
		const record = this.records.get(id);
		return record ? this.view(record) : void 0;
	}
	/** Wait for settlement or timeout, then project the job. */
	async wait(id, timeoutMs = 5e3) {
		const record = this.records.get(id);
		if (!record) return void 0;
		let timer;
		try {
			await Promise.race([record.promise, new Promise((resolve) => {
				timer = setTimeout(resolve, timeoutMs);
				timer.unref?.();
			})]);
		} finally {
			if (timer !== void 0) clearTimeout(timer);
		}
		return this.get(id);
	}
	/** Request cancellation; false for unknown, settled or foreign-owned jobs. */
	cancel(id, reason = "cancelled by user") {
		const record = this.records.get(id);
		if (!record || record.status !== "running" || !record.owned) return false;
		record.status = "killed";
		record.progress = void 0;
		appendJobLog(record, `cancelled: ${reason}`);
		record.finishedAt = Date.now();
		record.error = void 0;
		record.result = reason;
		record.controller.abort(reason);
		this.trim();
		this.notify();
		return true;
	}
	/**
	* Abort every running job owned by this process when the plugin unloads or
	* hot-reloads. Interrupted jobs keep their `interrupted`/E_JOB_INTERRUPTED
	* projection when the runner settles late and are not reported as failures.
	* Persistence is intentionally not notified: the parent service stops writing
	* on dispose. Returns the number of jobs interrupted.
	*/
	shutdown(reason = "plugin unloaded") {
		let count = 0;
		for (const record of this.records.values()) {
			if (record.status !== "running" || !record.owned) continue;
			record.status = "interrupted";
			record.progress = void 0;
			record.finishedAt = Date.now();
			record.error = {
				code: "E_JOB_INTERRUPTED",
				message: reason
			};
			appendJobLog(record, `interrupted: ${reason}`);
			record.controller.abort(reason);
			count += 1;
		}
		return count;
	}
	/** Drop settled records beyond the retention bound. */
	trim() {
		const settled = [...this.records.values()].filter((record) => record.status !== "running").sort((left, right) => (right.finishedAt ?? 0) - (left.finishedAt ?? 0) || right.seq - left.seq);
		for (const record of settled.slice(this.retain)) this.records.delete(record.id);
	}
	/** Persist the current projection; a storage failure never fails the job. */
	notify() {
		if (!this.persistence) return;
		try {
			this.persistence.save(this.list());
		} catch {}
	}
	notifyFailure(record) {
		if (!this.onFailure || record.status !== "failed") return;
		try {
			this.onFailure(this.view(record));
		} catch {}
	}
	view(record) {
		return {
			id: record.id,
			kind: record.kind,
			label: record.label,
			status: record.status,
			progress: record.progress,
			logTail: record.logTail ? [...record.logTail] : void 0,
			result: record.result,
			error: record.error,
			startedAt: record.startedAt,
			finishedAt: record.finishedAt,
			ownerPid: record.ownerPid,
			request: record.request
		};
	}
};
// src/version-files.ts
/**
* Read-only import of ecosystem version files.
*
* The parser never writes the source files. It maps common version pins
* (`.nvmrc`, `.python-version`, `.tool-versions`, `global.json`, ...) to the
* runtime families this plugin manages, so a project can be inspected before
* any scope is changed.
*/
/** File formats understood by the importer. */
const VERSION_FILE_FORMATS = [
	"nvm",
	"node-version",
	"python-version",
	"ruby-version",
	"mise",
	"tool-versions",
	"rust-toolchain",
	"global-json",
	"sdkman",
	"java-version",
	"package-json"
];
/** Runtime id aliases used by asdf/mise-style files. */
const TOOL_ALIASES = {
	node: "node",
	nodejs: "node",
	"node.js": "node",
	python: "python",
	python3: "python",
	ruby: "ruby",
	yarn: "yarn",
	go: "go",
	golang: "go",
	rust: "rust",
	java: "java",
	maven: "maven",
	gradle: "gradle",
	dotnet: "dotnet",
	"dotnet-core": "dotnet"
};
/** Files scanned in this order; the first pin per runtime wins. */
const FILE_FORMATS = [
	{
		file: ".nvmrc",
		format: "nvm"
	},
	{
		file: ".node-version",
		format: "node-version"
	},
	{
		file: ".python-version",
		format: "python-version"
	},
	{
		file: ".ruby-version",
		format: "ruby-version"
	},
	{
		file: ".java-version",
		format: "java-version"
	},
	{
		file: ".sdkmanrc",
		format: "sdkman"
	},
	{
		file: "mise.toml",
		format: "mise"
	},
	{
		file: ".mise.toml",
		format: "mise"
	},
	{
		file: ".tool-versions",
		format: "tool-versions"
	},
	{
		file: "rust-toolchain.toml",
		format: "rust-toolchain"
	},
	{
		file: "rust-toolchain",
		format: "rust-toolchain"
	},
	{
		file: "global.json",
		format: "global-json"
	},
	{
		file: "package.json",
		format: "package-json"
	}
];
/** Strip a leading `v` only when it prefixes a numeric version. */
function cleanValue(value) {
	return value.trim().replace(/^v(?=\d)/u, "");
}
/** Extract the numeric core from a vendor-prefixed value such as `temurin-21`. */
function numericVersion(value) {
	return (/(\d+(?:\.\d+){0,2})(?:[-+_].*)?$/u.exec(value) ?? /(\d+(?:\.\d+){0,2})/u.exec(value))?.[1] ?? value;
}
/** Remove a TOML comment while leaving `#` inside quoted strings untouched. */
function stripTomlComment(source) {
	let quote;
	let escaped = false;
	for (let index = 0; index < source.length; index += 1) {
		const char = source[index];
		if (quote) {
			if (quote === "\"" && escaped) {
				escaped = false;
				continue;
			}
			if (quote === "\"" && char === "\\") {
				escaped = true;
				continue;
			}
			if (char === quote) quote = void 0;
			continue;
		}
		if (char === "\"" || char === "'") {
			quote = char;
			continue;
		}
		if (char === "#") return source.slice(0, index);
	}
	return source;
}
/** Track array/inline-table nesting outside quoted strings. */
function tomlDepth(source) {
	let depth = 0;
	let quote;
	let escaped = false;
	for (const char of source) {
		if (quote) {
			if (quote === "\"" && escaped) {
				escaped = false;
				continue;
			}
			if (quote === "\"" && char === "\\") {
				escaped = true;
				continue;
			}
			if (char === quote) quote = void 0;
			continue;
		}
		if (char === "\"" || char === "'") {
			quote = char;
			continue;
		}
		if (char === "[" || char === "{") depth += 1;
		else if (char === "]" || char === "}") depth -= 1;
	}
	return depth;
}
/**
* Split TOML source into logical assignments. Multi-line arrays and inline
* tables stay in one statement, so a version declaration cannot be lost just
* because the project wrapped it.
*/
function tomlStatements(source) {
	const statements = [];
	let buffer = "";
	let start = 1;
	for (const [index, raw] of source.split(/\r?\n/u).entries()) {
		const line = stripTomlComment(raw);
		if (!buffer && !line.trim()) continue;
		if (!buffer) start = index + 1;
		buffer = buffer ? `${buffer}\n${line}` : line;
		if (tomlDepth(buffer) <= 0) {
			if (buffer.trim()) statements.push({
				text: buffer,
				line: start
			});
			buffer = "";
		}
	}
	if (buffer.trim()) statements.push({
		text: buffer,
		line: start
	});
	return statements;
}
/** Find the first `=` outside a quoted TOML key. */
function splitTomlAssignment(source) {
	let quote;
	let escaped = false;
	for (const [index, char] of [...source].entries()) {
		if (quote) {
			if (quote === "\"" && escaped) {
				escaped = false;
				continue;
			}
			if (quote === "\"" && char === "\\") {
				escaped = true;
				continue;
			}
			if (char === quote) quote = void 0;
			continue;
		}
		if (char === "\"" || char === "'") {
			quote = char;
			continue;
		}
		if (char === "=") return {
			key: source.slice(0, index),
			value: source.slice(index + 1)
		};
	}
}
/** Decode the simple quoted-string forms used by version declarations. */
function decodeTomlString(source) {
	if (source.length < 2) return void 0;
	const quote = source[0];
	if (quote !== "\"" && quote !== "'" || source.at(-1) !== quote) return void 0;
	const body = source.slice(1, -1);
	if (quote === "'") return body;
	return body.replace(/\\(["\\])/gu, "$1").replace(/\\n/gu, "\n").replace(/\\t/gu, "	");
}
function unquoteTomlKey(source) {
	return decodeTomlString(source.trim()) ?? source.trim();
}
/** Parse a TOML string array, reporting bare (non-string) entries. */
function parseTomlStringArray(source) {
	const body = source.slice(1, -1);
	const matches = [...body.matchAll(/("(?:\\.|[^"\\])*"|'(?:[^']*)')/gu)].map((match) => decodeTomlString(match[1] ?? "") ?? "");
	if (body.replace(/("(?:\\.|[^"\\])*"|'(?:[^']*)')/gu, "").replace(/[\s,]/gu, "")) return {
		values: matches,
		warning: "版本数组只能包含字符串"
	};
	return { values: matches };
}
/** Parse a mise tool value: string, string array, or `{ version = ... }`. */
function parseMiseValue(source) {
	const value = source.trim();
	const scalar = decodeTomlString(value);
	if (scalar !== void 0) return { versions: [scalar] };
	if (value.startsWith("[")) {
		if (!value.endsWith("]")) return {
			versions: [],
			warning: "版本数组缺少 ]"
		};
		const parsed = parseTomlStringArray(value);
		return {
			versions: parsed.values,
			...parsed.warning ? { warning: parsed.warning } : {}
		};
	}
	if (value.startsWith("{")) {
		if (!value.endsWith("}")) return {
			versions: [],
			warning: "inline table 缺少 }"
		};
		const match = /(?:^|[,{}])\s*version\s*=\s*("(?:\\.|[^"\\])*"|'(?:[^']*)'|\[[^\]]*\])/u.exec(value);
		if (!match) return {
			versions: [],
			warning: "inline table 缺少 version"
		};
		return parseMiseValue(match[1] ?? "");
	}
	return {
		versions: [],
		warning: "值必须是字符串、字符串数组或含 version 的 inline table"
	};
}
/**
* Parse `mise.toml` `[tools]` declarations. Only runtime pins are read; env,
* tasks, settings and unknown namespaced tools stay untouched. A bare tool
* name maps through the same aliases as `.tool-versions`.
*/
function parseMise(file, text) {
	const pins = [];
	const warnings = [];
	let section = "";
	for (const statement of tomlStatements(text)) {
		const trimmed = statement.text.trim();
		if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
			section = trimmed.replace(/^\[+/u, "").replace(/\]+$/u, "").trim();
			continue;
		}
		if (section !== "tools" && !section.startsWith("tools.")) continue;
		const assignment = splitTomlAssignment(statement.text);
		if (!assignment) continue;
		const key = unquoteTomlKey(assignment.key);
		let toolName = key;
		if (section.startsWith("tools.")) {
			if (key !== "version") continue;
			toolName = unquoteTomlKey(section.slice(6));
		}
		const runtimeId = TOOL_ALIASES[toolName.toLowerCase()];
		if (!runtimeId) {
			if (!toolName.includes(":")) warnings.push(`${file}:${statement.line}: 未识别的工具 ${toolName}`);
			continue;
		}
		const parsed = parseMiseValue(assignment.value);
		if (parsed.warning) warnings.push(`${file}:${statement.line}: ${toolName}: ${parsed.warning}`);
		const clean = parsed.versions.map(cleanValue).filter((value) => value && value !== "system");
		if (clean.length === 0) continue;
		pins.push({
			file,
			format: "mise",
			runtimeId,
			raw: clean[0],
			requested: numericVersion(clean[0]),
			alternatives: clean.slice(1),
			line: statement.line
		});
	}
	return {
		pins,
		warnings
	};
}
/** Parse one line-oriented file into pins. */
function parseLines(file, format, text, runtimeId) {
	const pins = [];
	const warnings = [];
	const lines = text.split(/\r?\n/u);
	for (const [index, source] of lines.entries()) {
		const line = source.trim();
		if (!line || line.startsWith("#")) continue;
		if (format === "tool-versions" || format === "sdkman") {
			const parts = line.split(/\s+/u);
			let key;
			let values;
			if (format === "sdkman") {
				const [name, value] = line.split("=", 2);
				if (!name || !value) continue;
				key = name.trim();
				values = [value.trim()];
			} else {
				key = parts.shift() ?? "";
				values = parts;
			}
			const mapped = TOOL_ALIASES[key.toLowerCase()];
			if (!mapped) {
				warnings.push(`${file}:${index + 1}: 未识别的工具 ${key}`);
				continue;
			}
			const clean = values.map(cleanValue).filter((value) => value && value !== "system");
			if (clean.length === 0) continue;
			pins.push({
				file,
				format,
				runtimeId: mapped,
				raw: clean[0],
				requested: numericVersion(clean[0]),
				alternatives: clean.slice(1),
				line: index + 1
			});
			continue;
		}
		const value = cleanValue(line);
		if (!value || value === "system") continue;
		const requested = format === "python-version" || format === "ruby-version" ? numericVersion(value) : runtimeId === "node" && (value === "node" || /^lts(?:\/|$)/iu.test(value)) ? value === "node" ? "latest" : "lts" : value;
		pins.push({
			file,
			format,
			runtimeId: runtimeId ?? "node",
			raw: value,
			requested,
			line: index + 1
		});
	}
	return {
		pins,
		warnings
	};
}
/** Parse a single version file. */
function parseVersionFile(file, format, text) {
	return parseVersionFileText(file, format, text.replace(/^\uFEFF/u, ""));
}
function parseVersionFileText(file, format, text) {
	if (format === "mise") return parseMise(file, text);
	if (format === "package-json") {
		let parsed;
		try {
			parsed = JSON.parse(text);
		} catch {
			return {
				pins: [],
				warnings: [`${file}: JSON 解析失败`]
			};
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {
			pins: [],
			warnings: [`${file}: 顶层必须是 JSON 对象`]
		};
		const root = parsed;
		const pins = [];
		const warnings = [];
		const seen = /* @__PURE__ */ new Set();
		const volta = root.volta;
		if (volta !== void 0 && (!volta || typeof volta !== "object" || Array.isArray(volta))) warnings.push(`${file}: volta 必须是对象`);
		else if (volta && typeof volta === "object") for (const [runtimeId, key] of [
			["node", "node"],
			["npm", "npm"],
			["pnpm", "pnpm"],
			["yarn", "yarn"]
		]) {
			const value = volta[key];
			if (value === void 0) continue;
			if (typeof value !== "string" || !value.trim()) {
				warnings.push(`${file}: volta.${key} 必须是非空字符串`);
				continue;
			}
			const raw = value.trim();
			pins.push({
				file,
				format,
				runtimeId,
				raw,
				requested: cleanValue(raw)
			});
			seen.add(runtimeId);
		}
		const packageManager = root.packageManager;
		if (packageManager !== void 0) {
			if (typeof packageManager !== "string" || !packageManager.trim()) warnings.push(`${file}: packageManager 必须是非空字符串`);
			else {
				const value = packageManager.trim();
				const parsed = /^(@[^@/\s]+\/[^@\s]+|[^@\s]+)@([^+\s]+)(?:\+.*)?$/u.exec(value);
				if (!parsed) warnings.push(`${file}: packageManager 必须是 name@version，实际为 ${value}`);
				else {
					const runtimeId = parsed[1].toLowerCase();
					const raw = parsed[2];
					const current = pins.find((pin) => pin.runtimeId === runtimeId);
					if (current) {
						if (current.requested !== cleanValue(raw)) warnings.push(`${file}: packageManager ${runtimeId}@${raw} 与 Volta 的 ${current.requested} 冲突；保留 Volta`);
					} else {
						pins.push({
							file,
							format,
							runtimeId,
							raw,
							requested: cleanValue(raw)
						});
						seen.add(runtimeId);
					}
				}
			}
		}
		const engines = root.engines;
		if (engines !== void 0) {
			if (!engines || typeof engines !== "object" || Array.isArray(engines)) warnings.push(`${file}: engines 必须是对象`);
			else for (const runtimeId of [
				"node",
				"npm",
				"pnpm"
			]) {
				if (seen.has(runtimeId)) continue;
				const value = engines[runtimeId];
				if (typeof value === "string" && value.trim()) {
					const raw = value.trim();
					pins.push({
						file,
						format,
						runtimeId,
						raw,
						requested: raw,
						range: true
					});
					seen.add(runtimeId);
				} else if (value !== void 0) warnings.push(`${file}: engines.${runtimeId} 必须是字符串`);
			}
		}
		return {
			pins,
			warnings
		};
	}
	if (format === "global-json") try {
		const parsed = JSON.parse(text);
		const value = typeof parsed.sdk?.version === "string" ? parsed.sdk.version.trim() : "";
		if (!value) return {
			pins: [],
			warnings: [`${file}: sdk.version 缺失`]
		};
		return {
			pins: [{
				file,
				format,
				runtimeId: "dotnet",
				raw: value,
				requested: numericVersion(value)
			}],
			warnings: []
		};
	} catch {
		return {
			pins: [],
			warnings: [`${file}: JSON 解析失败`]
		};
	}
	if (format === "rust-toolchain") {
		const value = cleanValue(/^\s*channel\s*=\s*"([^"]+)"/mu.exec(text)?.[1] ?? "");
		if (!value) return {
			pins: [],
			warnings: [`${file}: 未找到 toolchain.channel`]
		};
		return {
			pins: [{
				file,
				format,
				runtimeId: "rust",
				raw: value,
				requested: value
			}],
			warnings: []
		};
	}
	if (format === "ruby-version") return parseLines(file, format, text, "ruby");
	if (format === "nvm" || format === "node-version") return parseLines(file, format, text, "node");
	if (format === "python-version") return parseLines(file, format, text, "python");
	if (format === "java-version") {
		const lines = text.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
		if (lines.length === 0) return {
			pins: [],
			warnings: []
		};
		const value = cleanValue(lines[0]);
		return {
			pins: [{
				file,
				format,
				runtimeId: "java",
				raw: value,
				requested: numericVersion(value)
			}],
			warnings: []
		};
	}
	return parseLines(file, format, text);
}
/** Merge pins by runtime, preserving the first file's precedence. */
function collect(root, entries) {
	const pins = [];
	const warnings = [];
	const seen = /* @__PURE__ */ new Map();
	for (const entry of entries) {
		const parsed = parseVersionFile(entry.file, entry.format, entry.text);
		warnings.push(...parsed.warnings);
		for (const pin of parsed.pins) {
			const first = seen.get(pin.runtimeId);
			if (first) {
				pin.shadowed = true;
				if (first.requested !== pin.requested) warnings.push(`${pin.file}: ${pin.runtimeId} 请求 ${pin.requested}，与 ${first.file} 的 ${first.requested} 冲突；保留前者`);
				pins.push(pin);
				continue;
			}
			seen.set(pin.runtimeId, pin);
			pins.push(pin);
		}
	}
	return {
		root,
		files: entries.map(({ file, format }) => ({
			file,
			format
		})),
		pins,
		warnings
	};
}
/**
* Bounded streaming preview cap. A read-only preview never loads an arbitrarily
* large project file into memory: it streams at most this many bytes. Files
* within the cap parse in full; larger line-oriented files parse their leading
* complete lines, while larger structured (JSON/TOML) documents are skipped
* because a partial parse would be unsafe.
*/
const VERSION_FILE_PREVIEW_BYTES = 262144;
/** Formats whose grammar cannot be parsed safely from a truncated prefix. */
const STRUCTURED_FORMATS = /* @__PURE__ */ new Set([
	"mise",
	"rust-toolchain",
	"global-json",
	"package-json"
]);
/** Stream at most `cap` bytes of one file; constant memory regardless of size. */
async function readBounded(path, cap) {
	const chunks = [];
	let total = 0;
	const stream = createReadStream(path, { highWaterMark: 16384 });
	for await (const chunk of stream) {
		const buffer = chunk;
		if (total + buffer.length >= cap) {
			chunks.push(buffer.subarray(0, cap - total));
			stream.destroy();
			break;
		}
		chunks.push(buffer);
		total += buffer.length;
	}
	return Buffer.concat(chunks).toString("utf8");
}
/** Read every known version file under `root`; missing files are skipped. */
async function scanVersionFiles(root) {
	const entries = [];
	const skipped = [];
	const cap = VERSION_FILE_PREVIEW_BYTES;
	for (const { file, format } of FILE_FORMATS) try {
		const path = join(root, file);
		const info = await stat(path);
		if (!info.isFile()) continue;
		const truncated = info.size > cap;
		if (truncated && STRUCTURED_FORMATS.has(format)) {
			skipped.push(`${file}: 超过 ${Math.round(cap / 1024)} KiB 预览上限，结构化文件无法部分解析，已跳过`);
			continue;
		}
		let text = truncated ? await readBounded(path, cap) : await readFile(path, "utf8");
		if (truncated) {
			const lastBreak = text.lastIndexOf("\n");
			text = lastBreak >= 0 ? text.slice(0, lastBreak + 1) : "";
			skipped.push(`${file}: 超过 ${Math.round(cap / 1024)} KiB 预览上限，仅解析前导完整行`);
		}
		entries.push({
			file,
			format,
			text
		});
	} catch {}
	const result = collect(root, entries);
	result.warnings.unshift(...skipped);
	return result;
}
// src/lockfile.ts
const RUNTIME_LOCK_SCHEMA = "dsh-env-runtime-lock";
const RUNTIME_LOCK_VERSION = 1;
const RUNTIME_LOCK_FILE = "dsh-env.runtime.lock.json";
/** Hard cap applied before parsing a lock file (also used before reading it). */
const MAX_LOCK_BYTES = 2097152;
const ID = /^[a-z0-9][a-z0-9._-]*$/iu;
const VERSION = /^[0-9a-z][0-9a-z._+-]*$/iu;
const SHA256 = /^[a-f0-9]{64}$/iu;
const SHA512 = /^[a-f0-9]{128}$/iu;
function requiredString(value, field) {
	if (typeof value !== "string" || !value.trim()) throw new Error(`${field} must be a non-empty string`);
	return value.trim();
}
function optionalString(value, field) {
	if (value === void 0 || value === null || value === "") return void 0;
	return requiredString(value, field);
}
function optionalDigest(value, field, pattern) {
	const text = optionalString(value, field);
	if (text === void 0) return void 0;
	if (!pattern.test(text)) throw new Error(`${field} must be a hexadecimal digest`);
	return text.toLowerCase();
}
/** Parse and validate one lock document. Throws a plain Error with a precise reason. */
function parseRuntimeLock(text) {
	if (Buffer.byteLength(text, "utf8") > 2097152) throw new Error(`lock file exceeds ${MAX_LOCK_BYTES} bytes`);
	const sourceText = text.replace(/^\uFEFF/u, "");
	let raw;
	try {
		raw = JSON.parse(sourceText);
	} catch {
		throw new Error("lock file is not valid JSON");
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("lock file must be a JSON object");
	const source = raw;
	if (source.schema !== "dsh-env-runtime-lock") throw new Error(`schema must be ${RUNTIME_LOCK_SCHEMA}`);
	if (source.version !== 1) throw new Error(`version must be 1`);
	const generatedAt = requiredString(source.generatedAt, "generatedAt");
	if (!Array.isArray(source.runtimes)) throw new Error("runtimes must be an array");
	const seen = /* @__PURE__ */ new Set();
	const runtimes = source.runtimes.map((item, index) => {
		if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(`runtimes[${index}] must be an object`);
		const row = item;
		const id = requiredString(row.id, `runtimes[${index}].id`);
		if (!ID.test(id)) throw new Error(`runtimes[${index}].id is not a valid runtime id`);
		if (seen.has(id)) throw new Error(`duplicate runtime id: ${id}`);
		seen.add(id);
		const version = requiredString(row.version, `runtimes[${index}].version`);
		if (!VERSION.test(version)) throw new Error(`runtimes[${index}].version contains unsupported characters`);
		const sourceId = optionalString(row.sourceId, `runtimes[${index}].sourceId`);
		const url = optionalString(row.url, `runtimes[${index}].url`);
		if (url !== void 0) {
			if (hasControlCharacters(url)) throw new Error(`runtimes[${index}].url must not contain control characters`);
			let parsed;
			try {
				parsed = new URL(url);
			} catch {
				throw new Error(`runtimes[${index}].url must be an absolute URL`);
			}
			if (parsed.protocol !== "http:" && parsed.protocol !== "https:" || parsed.hostname.length === 0) throw new Error(`runtimes[${index}].url must use http or https`);
		}
		const sha256 = optionalDigest(row.sha256, `runtimes[${index}].sha256`, SHA256);
		const sha512 = optionalDigest(row.sha512, `runtimes[${index}].sha512`, SHA512);
		return {
			id,
			adapter: requiredString(row.adapter, `runtimes[${index}].adapter`),
			version,
			...sourceId ? { sourceId } : {},
			...url ? { url } : {},
			...sha256 ? { sha256 } : {},
			...sha512 ? { sha512 } : {},
			...optionalString(row.installedAt, `runtimes[${index}].installedAt`) ? { installedAt: requiredString(row.installedAt, `runtimes[${index}].installedAt`) } : {}
		};
	});
	return {
		schema: RUNTIME_LOCK_SCHEMA,
		version: 1,
		generatedAt,
		runtimes
	};
}
/** Serialize a lock document in the canonical two-space JSON form. */
function serializeRuntimeLock(lock) {
	return `${JSON.stringify(lock, null, 2)}\n`;
}
// src/service.ts
var EnvRuntimeService = class extends Service {
	config;
	specs;
	doc = {
		version: 1,
		sources: {},
		locks: {}
	};
	/** Canonical configuration seen at load or last successful save. */
	configBaseline;
	docPath;
	loaded;
	locks = /* @__PURE__ */ new Map();
	adapterCache = /* @__PURE__ */ new Map();
	rootCache = /* @__PURE__ */ new Map();
	installedCache = /* @__PURE__ */ new Map();
	locationCache = /* @__PURE__ */ new Map();
	versionPathCache = /* @__PURE__ */ new Map();
	sourceIndex;
	jobs;
	persistenceFailure;
	saveRetryTimer;
	saveRetryAttempts = 0;
	/** Incremented by explicit conflict actions to invalidate queued/in-flight retries. */
	saveRetryEpoch = 0;
	jobsRefreshAt = 0;
	jobsRefresh;
	/** True after the plugin fiber unloaded; blocks timers and late document writes. */
	disposed = false;
	/**
	* Effective data directory. Public so the panel can watch `runtime.json`
	* even when `config.dataDir` is left to the service default.
	*/
	get dataDir() {
		return dirname(this.docPath);
	}
	constructor(ctx, config) {
		super(ctx, "envRuntime");
		this.config = liveConfig(config);
		this.specs = this.config.runtimes.length > 0 ? this.config.runtimes : defaultRuntimes(this.config.dataDir);
		this.docPath = join(this.config.dataDir ?? defaultDataDir(), "runtime.json");
		this.sourceIndex = new SourceIndexStore({
			config: this.config,
			document: () => this.doc,
			lock: (key, task) => this.lock(key, task),
			saveDocument: () => this.saveDoc()
		});
		this.jobs = new RuntimeJobs(20, { save: (views) => {
			this.loaded.then(() => {
				this.doc.jobs = [...views];
				return this.saveDoc();
			}).catch(() => void 0);
		} }, (view) => {
			try {
				const host = this.ctx;
				const core = host.envCore ?? host.get?.("envCore");
				const keys = [view.request?.runtimeId, view.request?.version].filter((value) => typeof value === "string" && value.length > 0);
				core?.recordFailure?.({
					source: "runtime-job",
					op: `job:${view.kind}`,
					code: view.error?.code ?? "E_PROVIDER_FAILED",
					message: view.error?.message ?? `background job ${view.id} failed`,
					...keys.length > 0 ? { keys } : {}
				});
			} catch {}
		});
		this.loaded = this.loadDoc();
		this.loaded.catch(() => void 0);
	}
	/**
	* Release plugin-owned work when the cordis fiber unloads or hot-reloads:
	* cancel the persistence retry timer, interrupt running background jobs and
	* refuse further document writes so a stale service instance cannot overwrite
	* the next instance's runtime.json. Synchronous and idempotent.
	*/
	dispose() {
		if (this.disposed) return;
		this.disposed = true;
		this.cancelSaveRetry();
		this.jobs.shutdown("plugin unloaded");
		this.clearCaches();
	}
	/**
	* Drop read-side caches so a hot-reloaded or unloaded instance stops holding
	* adapter probes, install directories, source indexes and health records.
	* The lock queue is intentionally left alone: it self-cleans once its
	* in-flight promise settles.
	*/
	clearCaches() {
		this.adapterCache.clear();
		this.rootCache.clear();
		this.installedCache.clear();
		this.locationCache.clear();
		this.versionPathCache.clear();
		this.sourceIndex.clear();
	}
	/**
	* Normalize a parsed document the same way for load, disk merge and save.
	* Persisted `envKeyOverrides` that now equal the built-in default are
	* leftovers from an earlier default suggestion (for example an override to
	* `NODE_HOME` from v0.9.64–v0.9.79); dropping them prevents a stale
	* "variable overridden" badge after the R27 default rename.
	*/
	normalizeDoc(parsed) {
		const doc = {
			...parsed,
			locks: parsed.locks ?? {}
		};
		const overrides = doc.envKeyOverrides;
		if (overrides) {
			const kept = Object.entries(overrides).filter(([id, key]) => this.specs.find((spec) => spec.id === id)?.envKey !== key);
			if (kept.length === 0) delete doc.envKeyOverrides;
			else doc.envKeyOverrides = Object.fromEntries(kept);
		}
		return doc;
	}
	async loadDoc() {
		try {
			const text = await readFile(this.docPath, "utf8");
			const parsed = JSON.parse(text);
			if (parsed && parsed.version === 1 && parsed.sources) this.doc = this.normalizeDoc(parsed);
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
		const stored = this.doc.jobs ?? [];
		this.configBaseline = configOf(this.doc);
		this.jobs.restore(stored);
		if (stored.some((job) => job.status === "running")) {
			this.doc.jobs = this.jobs.list();
			this.saveDoc().catch(() => void 0);
		}
	}
	async saveDoc() {
		if (this.disposed) throw new EnvError(ErrorCode.aborted, "runtime service disposed");
		if (this.saveRetryTimer) {
			clearTimeout(this.saveRetryTimer);
			this.saveRetryTimer = void 0;
		}
		const retryEpoch = this.saveRetryEpoch;
		return this.lock("doc-save", async () => {
			let fileLock;
			let configDirty = false;
			try {
				configDirty = this.configBaseline === void 0 || configFingerprint(this.doc) !== canonicalJson(this.configBaseline);
				await mkdir(dirname(this.docPath), { recursive: true });
				fileLock = await acquireFileLock(`${this.docPath}.lock`, {
					timeoutMs: this.config.lockTimeoutMs,
					staleMs: this.config.lockStaleMs,
					retryMs: this.config.lockRetryMs
				});
				const disk = await this.readDiskDoc();
				let nextConfig = configOf(this.doc);
				if (disk) {
					const base = this.configBaseline;
					if (base) {
						const merged = mergeConfig(base, configOf(this.doc), configOf(disk));
						if (merged.conflicts.length > 0) throw new EnvError(ErrorCode.stateInconsistent, `runtime.json configuration changed by another DSH window in overlapping fields (${merged.conflicts.map((field) => field.path).join(", ")}); reopen the panel before saving`, { details: { conflicts: merged.conflicts } });
						nextConfig = merged.value;
					} else nextConfig = configOf(disk);
				}
				await this.persistRuntimeConfig(nextConfig);
			} catch (error) {
				const message = error.message ?? String(error);
				const conflict = error instanceof EnvError && error.code === ErrorCode.stateInconsistent && message.includes("configuration changed");
				const subject = configDirty ? "runtime configuration and job history" : "job history";
				this.persistenceFailure = `${subject} not saved${this.saveRetryAttempts > 0 ? ` after ${this.saveRetryAttempts} retries` : ""}: ${message}`;
				if (!conflict && this.saveRetryEpoch === retryEpoch) this.scheduleSaveRetry(retryEpoch);
				throw error;
			} finally {
				await fileLock?.release();
			}
		});
	}
	/**
	* Persist one already-merged configuration plus the freshest job projection.
	* The caller holds both the in-process `doc-save` lock and the file lock.
	*/
	async persistRuntimeConfig(value) {
		this.doc = {
			...value,
			jobs: this.doc.jobs
		};
		this.doc.jobs = await this.mergeJobsWithDisk(this.doc.jobs ?? []);
		const tmp = `${this.docPath}.tmp-${randomUUID().slice(0, 8)}`;
		try {
			await writeFile(tmp, JSON.stringify(this.doc, null, 2), { mode: 384 });
			await rename(tmp, this.docPath);
		} catch (error) {
			await rm(tmp, { force: true }).catch(() => void 0);
			throw error;
		}
		this.configBaseline = configOf(this.doc);
		this.persistenceFailure = void 0;
		this.saveRetryAttempts = 0;
	}
	/**
	* Resolve a concurrent `runtime.json` edit field by field. The in-memory
	* document still holds the rejected write, so choosing `mine` keeps it while
	* `disk` adopts the other window's value. Missing choices are reported again
	* instead of silently choosing one side.
	*/
	async resolveConfigConflict(choices) {
		await this.loaded;
		this.cancelSaveRetry();
		return this.lock("doc-save", async () => {
			let fileLock;
			try {
				await mkdir(dirname(this.docPath), { recursive: true });
				fileLock = await acquireFileLock(`${this.docPath}.lock`, {
					timeoutMs: this.config.lockTimeoutMs,
					staleMs: this.config.lockStaleMs,
					retryMs: this.config.lockRetryMs
				});
				const disk = await this.readDiskDoc();
				const base = this.configBaseline;
				if (!disk || !base) throw new EnvError(ErrorCode.stateInconsistent, "runtime.json is unavailable; reload the panel before resolving conflicts");
				const merged = mergeConfig(base, configOf(this.doc), configOf(disk), choices);
				if (merged.conflicts.length > 0) throw new EnvError(ErrorCode.stateInconsistent, `runtime.json still has overlapping fields (${merged.conflicts.map((field) => field.path).join(", ")}); choose mine or disk for every field`, { details: { conflicts: merged.conflicts } });
				await this.persistRuntimeConfig(merged.value);
				return { resolved: Object.keys(choices) };
			} finally {
				await fileLock?.release();
			}
		});
	}
	/**
	* Drop the rejected in-memory configuration and adopt the disk document.
	* Used by the panel's "reload configuration" action; job history stays live.
	*/
	async discardConfigChanges() {
		await this.loaded;
		this.cancelSaveRetry();
		await this.lock("doc-save", async () => {
			const disk = await this.readDiskDoc();
			if (!disk) throw new EnvError(ErrorCode.stateInconsistent, "runtime.json is unavailable; there is nothing to reload");
			this.doc = {
				...disk,
				jobs: this.doc.jobs
			};
			this.configBaseline = configOf(this.doc);
			this.persistenceFailure = void 0;
			this.saveRetryAttempts = 0;
		});
	}
	/** Last persistence failure, surfaced through `runtime_job list`. */
	persistenceWarning() {
		return this.persistenceFailure;
	}
	/** Values-free runtime health snapshot consumed by the panel `/health` route. */
	healthSnapshot() {
		const jobs = this.jobs.list();
		const failure = this.persistenceFailure ? sanitizeDiagnosticText(this.persistenceFailure, 240) : void 0;
		return {
			status: failure ? "degraded" : "ok",
			...failure ? { persistenceFailure: failure } : {},
			jobs: {
				total: jobs.length,
				running: jobs.filter((job) => job.status === "running").length,
				failed: jobs.filter((job) => job.status === "failed").length,
				interrupted: jobs.filter((job) => job.status === "interrupted").length
			}
		};
	}
	/** Cancel any pending or in-flight save retry chain before conflict actions. */
	cancelSaveRetry() {
		this.saveRetryEpoch += 1;
		if (this.saveRetryTimer) {
			clearTimeout(this.saveRetryTimer);
			this.saveRetryTimer = void 0;
		}
	}
	/** Retry a transient save failure with bounded exponential backoff. */
	scheduleSaveRetry(epoch) {
		const index = this.saveRetryAttempts;
		if (index >= SAVE_RETRY_DELAYS.length) return;
		const delay = SAVE_RETRY_DELAYS[index];
		this.saveRetryAttempts += 1;
		this.saveRetryTimer = setTimeout(() => {
			this.saveRetryTimer = void 0;
			if (this.saveRetryEpoch !== epoch) return;
			this.saveDoc().catch(() => void 0);
		}, delay);
		this.saveRetryTimer.unref?.();
	}
	/** Read the on-disk document under the save lock; malformed files are absent. */
	async readDiskDoc() {
		try {
			const parsed = JSON.parse(await readFile(this.docPath, "utf8"));
			if (!parsed || parsed.version !== 1 || !parsed.sources) return void 0;
			return this.normalizeDoc(parsed);
		} catch {
			return;
		}
	}
	/**
	* Union this process's job projection with whatever is on disk. A settled
	* record wins over a stale `running` one; otherwise the later `finishedAt`
	* wins. Configuration fields are not merged.
	*/
	async mergeJobsWithDisk(memory) {
		let disk = [];
		try {
			const parsed = JSON.parse(await readFile(this.docPath, "utf8"));
			disk = Array.isArray(parsed.jobs) ? parsed.jobs : [];
		} catch {}
		const byId = /* @__PURE__ */ new Map();
		for (const view of [...disk, ...memory]) {
			if (!view || typeof view.id !== "string") continue;
			const current = byId.get(view.id);
			byId.set(view.id, current ? preferredJob(current, view) : view);
		}
		return [...byId.values()].sort((left, right) => right.startedAt - left.startedAt);
	}
	async runCommand(command, args, options) {
		try {
			const { stdout, stderr } = await execFileAsync$1(command, args, {
				windowsHide: true,
				timeout: options.timeoutMs,
				signal: options.signal,
				maxBuffer: 0xa00000,
				env: sanitizeEnv(process.env)
			});
			return {
				stdout,
				stderr
			};
		} catch (error) {
			const failure = error;
			if (failure.name === "AbortError") throw new EnvError(ErrorCode.aborted, `${command} was cancelled`);
			const detail = `${failure.stderr ?? ""} ${failure.stdout ?? ""} ${failure.message ?? ""}`.trim();
			throw new EnvError(ErrorCode.providerFailed, `${command} failed: ${detail}`);
		}
	}
	/** Candidate adapters for an `auto` runtime, in detection order. */
	preferredAdapters(spec) {
		if (spec.id === "node") return [
			"nvm",
			"fnm",
			"volta"
		];
		if (spec.id === "java") return ["sdkman"];
		if (spec.id === "python") return ["pyenv", "pyenv-win"];
		if (spec.id === "go") return ["gvm"];
		if (spec.id === "rust") return ["rustup"];
		return ["native"];
	}
	/** Concrete adapter for one runtime, resolving `auto` by probing the host. */
	async adapter(spec) {
		const configured = spec.adapter ?? "auto";
		if (configured !== "auto") return configured;
		const cached = this.adapterCache.get(spec.id);
		if (cached) return cached;
		const resolved = (async () => {
			for (const preferred of this.preferredAdapters(spec)) {
				if (preferred === "native") return "native";
				if (await adapterAvailable(preferred, this.runCommand)) return preferred;
			}
			return "native";
		})();
		this.adapterCache.set(spec.id, resolved);
		return resolved;
	}
	/** Root that holds installed versions for the resolved adapter. */
	async root(spec) {
		const kind = await this.adapter(spec);
		if (kind === "native") return spec.root;
		const cached = this.rootCache.get(kind);
		if (cached) return cached;
		const resolved = adapterRoot(kind, this.runCommand);
		this.rootCache.set(kind, resolved);
		return resolved;
	}
	/** Configured runtime families. */
	async list() {
		await this.loaded;
		const rows = [];
		const [sysValues, userValues] = await Promise.all([this.readOsScopeValues("sys"), this.readOsScopeValues("user")]);
		const osValues = {
			sys: sysValues,
			user: userValues
		};
		for (const base of this.allSpecs()) {
			const spec = this.spec(base.id);
			const installed = await this.installedVersions(spec);
			const adapter = await this.adapter(spec);
			const root = await this.root(spec);
			const nativeRoot = resolve(spec.root);
			const nativeInstalled = [...(await this.nativeLocations(spec)).keys()].sort((a, b) => compareVersions(b, a));
			const builtin = this.specs.find((item) => item.id === base.id);
			rows.push({
				...spec,
				adapter,
				adapterSetting: spec.adapter ?? "auto",
				defaultAdapter: builtin?.adapter,
				adapterOverride: this.doc.adapterOverrides?.[spec.id],
				root,
				nativeRoot,
				...adapter === "native" ? {} : { adapterRoot: resolve(root) },
				nativeInstalled,
				defaultRoot: builtin?.root,
				rootOverride: this.doc.rootOverrides?.[spec.id],
				defaultEnvKey: builtin?.envKey,
				envKeyOverride: this.doc.envKeyOverrides?.[spec.id],
				extraRoots: this.doc.extraRoots?.[spec.id] ?? [],
				installed,
				active: await this.active(spec, osValues),
				locked: this.doc.locks?.[spec.id],
				selected: this.isSelected(spec.id),
				custom: (this.doc.custom ?? []).some((item) => item.id === spec.id),
				sources: this.sourceViews(spec)
			});
		}
		return rows;
	}
	allSpecs() {
		return [...this.specs, ...this.doc.custom ?? []];
	}
	isSelected(id) {
		return this.doc.selected === void 0 || this.doc.selected.includes(id);
	}
	/** Runtime ids currently chosen by the user; undefined selection means all. */
	async chosen() {
		await this.loaded;
		return this.doc.selected === void 0 ? this.allSpecs().map((item) => item.id) : [...this.doc.selected];
	}
	/**
	* Replace the user-selected runtime set. Selection only changes what the panel
	* treats as managed; it never installs a missing version.
	*/
	async select(ids) {
		await this.loaded;
		const known = new Set(this.allSpecs().map((item) => item.id));
		const next = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
		for (const id of next) if (!known.has(id)) throw new EnvError(ErrorCode.versionNotFound, `unknown runtime: ${id}`);
		this.doc.selected = next;
		await this.saveDoc();
		return this.list();
	}
	/** Resolve one runtime spec. */
	spec(id) {
		const found = this.allSpecs().find((item) => item.id === id);
		if (!found) throw new EnvError(ErrorCode.versionNotFound, `unknown runtime: ${id}`);
		const builtin = this.specs.some((item) => item.id === id);
		const override = builtin ? this.doc.rootOverrides?.[id] : void 0;
		const envKeyOverride = builtin ? this.doc.envKeyOverrides?.[id] : void 0;
		const adapterOverride = builtin ? this.doc.adapterOverrides?.[id] : void 0;
		const extra = builtin ? this.doc.extraRoots?.[id] ?? [] : [];
		let merged = {
			...found,
			installRoots: [.../* @__PURE__ */ new Set([...found.installRoots ?? [], ...extra])]
		};
		if (override) merged = {
			...merged,
			root: override
		};
		if (envKeyOverride) merged = {
			...merged,
			envKey: envKeyOverride
		};
		if (adapterOverride) merged = {
			...merged,
			adapter: adapterOverride
		};
		return merged;
	}
	/**
	* Persist configuration patches for a built-in family: install root,
	* additional scan roots, home environment variable and adapter mode.
	* Validation happens before the document is touched, so a rejected patch
	* never leaves a half-written runtime.json.
	*/
	async configureRuntime(id, patch) {
		await this.loaded;
		const base = this.specs.find((item) => item.id === id);
		if (!base) throw new EnvError(ErrorCode.valueInvalid, `${id} is a custom runtime; edit its fields with runtime_add`);
		const current = this.spec(id);
		let nextAdapterSetting = current.adapter ?? "auto";
		if ("adapter" in patch) {
			const raw = patch.adapter?.trim() || "";
			if (!raw) nextAdapterSetting = base.adapter ?? "auto";
			else if (!ADAPTER_KINDS.includes(raw)) throw new EnvError(ErrorCode.valueInvalid, `invalid adapter: ${raw}`);
			else nextAdapterSetting = raw;
		}
		let nextEnvKey = current.envKey;
		if ("envKey" in patch) {
			const raw = patch.envKey?.trim() || "";
			if (!raw) nextEnvKey = base.envKey;
			else {
				if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(raw) || raw.toUpperCase() === "PATH") throw new EnvError(ErrorCode.valueInvalid, `invalid envKey: ${raw}`);
				const normalized = WINDOWS ? raw.toLowerCase() : raw;
				if (this.allSpecs().some((other) => {
					if (other.id === id) return false;
					const otherSpec = this.spec(other.id);
					return [otherSpec.envKey, ...(otherSpec.env ?? []).map((item) => item.key)].some((key) => (WINDOWS ? key.toLowerCase() : key) === normalized);
				})) throw new EnvError(ErrorCode.valueInvalid, `envKey conflicts with another runtime variable: ${raw}`);
				nextEnvKey = raw;
			}
		}
		let nextRootOverride = this.doc.rootOverrides?.[id];
		if ("root" in patch) {
			const raw = patch.root?.trim() || "";
			if (!raw) nextRootOverride = void 0;
			else nextRootOverride = resolve(raw);
		}
		const candidate = {
			...current,
			root: nextRootOverride ?? base.root,
			envKey: nextEnvKey,
			adapter: nextAdapterSetting
		};
		this.adapterCache.delete(id);
		const resolved = await this.adapter(candidate);
		this.adapterCache.delete(id);
		if (resolved !== "native") {
			if ("root" in patch && patch.root?.trim()) throw new EnvError(ErrorCode.valueInvalid, `${id} is managed by ${resolved}; its install root belongs to that version manager`);
			nextRootOverride = void 0;
		}
		if ("root" in patch || resolved !== "native") {
			if (!nextRootOverride || resolve(nextRootOverride) === resolve(base.root)) {
				if (this.doc.rootOverrides) delete this.doc.rootOverrides[id];
			} else this.doc.rootOverrides = {
				...this.doc.rootOverrides,
				[id]: nextRootOverride
			};
		}
		if (nextEnvKey === base.envKey) {
			if (this.doc.envKeyOverrides) delete this.doc.envKeyOverrides[id];
		} else this.doc.envKeyOverrides = {
			...this.doc.envKeyOverrides,
			[id]: nextEnvKey
		};
		if (nextAdapterSetting === (base.adapter ?? "auto")) {
			if (this.doc.adapterOverrides) delete this.doc.adapterOverrides[id];
		} else this.doc.adapterOverrides = {
			...this.doc.adapterOverrides,
			[id]: nextAdapterSetting
		};
		for (const key of [
			"rootOverrides",
			"envKeyOverrides",
			"adapterOverrides"
		]) {
			const map = this.doc[key];
			if (map && Object.keys(map).length === 0) delete this.doc[key];
		}
		await this.saveDoc();
		this.invalidateRuntime(id);
		return (await this.list()).find((row) => row.id === id);
	}
	/** Persist an install-root override for a built-in family. */
	async setInstallRoot(id, root) {
		return this.configureRuntime(id, { root });
	}
	/**
	* Add a read-only scan root to one built-in family. This works regardless of
	* the active adapter: versions in the extra root remain visible beside nvm,
	* rustup or other manager-owned installations.
	*/
	async addInstallRoot(id, root) {
		await this.loaded;
		if (!this.specs.find((item) => item.id === id)) throw new EnvError(ErrorCode.valueInvalid, `${id} is a custom runtime; edit its install roots with runtime_add`);
		const spec = this.spec(id);
		const raw = root.trim();
		if (!raw) throw new EnvError(ErrorCode.valueInvalid, "install root cannot be empty");
		const target = resolve(raw);
		if ([...spec.installRoots ?? [], spec.root].map((item) => resolve(item)).some((item) => item === target)) throw new EnvError(ErrorCode.valueInvalid, `${target} is already an install root`);
		const current = this.doc.extraRoots?.[id] ?? [];
		if (current.length >= 8) throw new EnvError(ErrorCode.valueInvalid, "at most 8 extra install roots are allowed");
		this.doc.extraRoots = {
			...this.doc.extraRoots,
			[id]: [...current, target]
		};
		await this.saveDoc();
		this.invalidateRuntime(id);
		return (await this.list()).find((row) => row.id === id);
	}
	/** Remove one user-added scan root; configured roots are never removed. */
	async removeInstallRoot(id, root) {
		await this.loaded;
		const raw = root.trim();
		if (!raw) throw new EnvError(ErrorCode.valueInvalid, "install root cannot be empty");
		const target = resolve(raw);
		const current = this.doc.extraRoots?.[id] ?? [];
		const next = current.filter((item) => resolve(item) !== target);
		if (next.length === current.length) throw new EnvError(ErrorCode.valueInvalid, `${target} is not a user-added install root`);
		if (next.length > 0) this.doc.extraRoots = {
			...this.doc.extraRoots,
			[id]: next
		};
		else if (this.doc.extraRoots) delete this.doc.extraRoots[id];
		await this.saveDoc();
		this.invalidateRuntime(id);
		return (await this.list()).find((row) => row.id === id);
	}
	/** Add or replace a user-defined runtime family without editing plugin code. */
	async addRuntime(spec) {
		await this.loaded;
		if (!spec.id || !/^[a-z][a-z0-9_-]*$/u.test(spec.id)) throw new EnvError(ErrorCode.valueInvalid, `invalid runtime id: ${spec.id}`);
		if (this.specs.some((item) => item.id === spec.id)) throw new EnvError(ErrorCode.valueInvalid, `${spec.id} is a built-in runtime`);
		if (!spec.envKey || !spec.root || !spec.exe) throw new EnvError(ErrorCode.valueInvalid, "envKey, root and exe are required");
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(spec.envKey) || spec.envKey.toUpperCase() === "PATH") throw new EnvError(ErrorCode.valueInvalid, `invalid envKey: ${spec.envKey}`);
		const seenEnv = /* @__PURE__ */ new Set();
		for (const item of spec.env ?? []) {
			const key = item.key.trim();
			if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key)) throw new EnvError(ErrorCode.valueInvalid, `invalid auxiliary env key: ${item.key}`);
			if (key.toUpperCase() === "PATH" || key === spec.envKey) throw new EnvError(ErrorCode.valueInvalid, `auxiliary env key conflicts with a reserved variable: ${key}`);
			const normalized = WINDOWS ? key.toLowerCase() : key;
			if (seenEnv.has(normalized)) throw new EnvError(ErrorCode.valueInvalid, `duplicate auxiliary env key: ${key}`);
			seenEnv.add(normalized);
		}
		if (!Array.isArray(spec.versionArgs) || spec.versionArgs.length === 0) throw new EnvError(ErrorCode.valueInvalid, "versionArgs must not be empty");
		this.doc.custom = [...(this.doc.custom ?? []).filter((item) => item.id !== spec.id), spec];
		if (this.doc.rootOverrides) delete this.doc.rootOverrides[spec.id];
		if (this.doc.envKeyOverrides) delete this.doc.envKeyOverrides[spec.id];
		if (this.doc.adapterOverrides) delete this.doc.adapterOverrides[spec.id];
		if (this.doc.extraRoots) delete this.doc.extraRoots[spec.id];
		await this.saveDoc();
		this.invalidateRuntime(spec.id);
		this.sourceIndex.invalidate(spec.id);
		const adapter = await this.adapter(spec);
		const root = await this.root(spec);
		return {
			...spec,
			adapter,
			adapterSetting: spec.adapter ?? "auto",
			adapterOverride: this.doc.adapterOverrides?.[spec.id],
			root,
			nativeRoot: resolve(spec.root),
			...adapter === "native" ? {} : { adapterRoot: resolve(root) },
			nativeInstalled: [...(await this.nativeLocations(spec)).keys()].sort((a, b) => compareVersions(b, a)),
			rootOverride: this.doc.rootOverrides?.[spec.id],
			envKeyOverride: this.doc.envKeyOverrides?.[spec.id],
			extraRoots: this.doc.extraRoots?.[spec.id] ?? [],
			installed: await this.installedVersions(spec),
			active: await this.active(spec),
			locked: this.doc.locks?.[spec.id],
			selected: this.isSelected(spec.id),
			custom: true,
			sources: this.sourceViews(spec)
		};
	}
	/**
	* Forget one user-defined family. Built-ins belong to Config, and a family
	* with installed versions needs `force` so the caller acknowledges the
	* leftover directories.
	*/
	async removeRuntime(id, options = {}) {
		await this.loaded;
		if (this.specs.some((item) => item.id === id)) throw new EnvError(ErrorCode.valueInvalid, `${id} is a built-in runtime`);
		const spec = this.spec(id);
		const installed = await this.installedVersions(spec).catch(() => []);
		if (installed.length > 0 && options.force !== true) throw new EnvError(ErrorCode.stateInconsistent, `${id} still has ${installed.length} installed version(s); pass force to forget it`);
		this.doc.custom = (this.doc.custom ?? []).filter((item) => item.id !== id);
		if (this.doc.locks) delete this.doc.locks[id];
		if (this.doc.installs) delete this.doc.installs[id];
		if (this.doc.rootOverrides) delete this.doc.rootOverrides[id];
		if (this.doc.envKeyOverrides) delete this.doc.envKeyOverrides[id];
		if (this.doc.adapterOverrides) delete this.doc.adapterOverrides[id];
		if (this.doc.extraRoots) delete this.doc.extraRoots[id];
		delete this.doc.sources[id];
		this.sourceIndex.forgetSequences(id);
		await this.saveDoc();
		this.invalidateRuntime(id);
		this.sourceIndex.invalidate(id);
		this.emit("runtime/removed-family", { runtimeId: id });
		return {
			runtimeId: id,
			removed: true
		};
	}
	sourcesFor(spec) {
		return [...spec.sources, ...this.doc.sources[spec.id] ?? []];
	}
	sourceViews(spec) {
		return [...spec.sources.map((source) => {
			const health = this.sourceIndex.healthByKey(this.sourceIndex.key(spec.id, source));
			return {
				...source,
				builtin: true,
				health,
				score: this.sourceIndex.score(source, health)
			};
		}), ...(this.doc.sources[spec.id] ?? []).map((source) => {
			const health = this.sourceIndex.healthByKey(this.sourceIndex.key(spec.id, source));
			return {
				...source,
				builtin: false,
				health,
				score: this.sourceIndex.score(source, health)
			};
		})];
	}
	/** Aggregate trust/index counters; never carries URLs or key material. */
	metrics() {
		return metricsSnapshot();
	}
	/** Canonical audit export of the counters with a generation timestamp. */
	metricsAudit() {
		return metricsAuditRows();
	}
	/** Effective sources, with built-in rows marked read-only for callers. */
	async sources(runtimeId) {
		await this.loaded;
		return this.sourceViews(this.spec(runtimeId));
	}
	/**
	* Read-only locations of native versions in the primary root and configured
	* extra install roots. A directory only counts when its executable exists, so
	* an empty or partial download never shows up as installed.
	*/
	async nativeLocations(spec, force = false) {
		const cached = this.locationCache.get(spec.id);
		if (!force && cached && Date.now() - cached.at < this.config.runtimeCacheMs) return cached.locations;
		const found = /* @__PURE__ */ new Map();
		const roots = [...new Set([spec.root, ...spec.installRoots ?? []].map((item) => resolve(item)))];
		for (const root of roots) {
			let entries;
			try {
				entries = await readdir(root, { withFileTypes: true });
			} catch {
				continue;
			}
			for (const entry of entries) {
				if (!entry.isDirectory()) continue;
				const dir = join(root, entry.name);
				const binary = join(dir, spec.binSubdir, spec.exe);
				if (!await this.exists(binary)) continue;
				const named = parseVersion(entry.name);
				let version = named;
				let rank = named ? 0 : 3;
				if (!version && spec.probeUnknown === true) {
					const raw = await this.tryVersion(binary, spec.versionArgs, spec.probeHidden !== false);
					const probed = raw ? parseVersion(raw) : void 0;
					if (probed) {
						version = probed;
						rank = 1;
					}
				}
				if (!version) {
					const fromName = parseVersionName(entry.name, spec.id);
					if (!fromName) continue;
					version = fromName;
					rank = 2;
				}
				const existing = found.get(version);
				if (!existing || rank < existing.rank) found.set(version, {
					dir,
					rank
				});
			}
		}
		const locations = new Map([...found].map(([version, entry]) => [version, entry.dir]));
		this.locationCache.set(spec.id, {
			at: Date.now(),
			locations
		});
		return locations;
	}
	/** Installed versions found through the resolved adapter. */
	async installedVersions(spec, force = false) {
		const cached = this.installedCache.get(spec.id);
		if (!force && cached && Date.now() - cached.at < this.config.runtimeCacheMs) return [...cached.versions];
		const kind = await this.adapter(spec);
		const native = [...(await this.nativeLocations(spec, force)).keys()];
		let versions = native;
		if (kind !== "native") try {
			versions = [.../* @__PURE__ */ new Set([...await adapterInstalled(kind, this.runCommand), ...native])];
		} catch {
			versions = native;
		}
		versions = [...versions].sort((a, b) => compareVersions(b, a));
		this.installedCache.set(spec.id, {
			at: Date.now(),
			versions
		});
		return [...versions];
	}
	/** Drop cached installed versions and paths for one family. */
	invalidateRuntime(id) {
		this.installedCache.delete(id);
		this.locationCache.delete(id);
		this.adapterCache.delete(id);
		this.rootCache.delete(id);
		for (const key of this.versionPathCache.keys()) if (key.startsWith(`${id}@`)) this.versionPathCache.delete(key);
	}
	/** Canonical installed id for a requested version. */
	async canonicalVersion(spec, version) {
		const installed = await this.installedVersions(spec);
		return installed.find((item) => item === version) ?? installed.find((item) => item.startsWith(`${version}.`)) ?? installed.find((item) => item.startsWith(`${version}-`)) ?? version;
	}
	/** Version directory of one installed runtime. */
	async versionPath(spec, version) {
		const cacheKey = `${spec.id}@${version}`;
		const cached = this.versionPathCache.get(cacheKey);
		if (cached) return cached;
		const kind = await this.adapter(spec);
		const path = (await this.nativeLocations(spec)).get(version) ?? (kind === "native" ? join(spec.root, version) : await adapterVersionPath(kind, version, this.runCommand));
		this.versionPathCache.set(cacheKey, path);
		return path;
	}
	/** Executable path of one installed version. */
	async binaryPath(spec, version) {
		const kind = await this.adapter(spec);
		const dir = await this.versionPath(spec, version);
		const native = (await this.nativeLocations(spec)).get(version);
		const binSubdir = kind === "native" || native !== void 0 && resolve(native) === resolve(dir) ? spec.binSubdir : adapterBinSubdir(kind);
		return join(dir, binSubdir, spec.exe);
	}
	/** Version encoded in a managed segment, or its parent for `bin` folders. */
	versionOfSegment(segment) {
		const parts = segment.split(/[\\/]/).filter(Boolean);
		const base = parts.pop() ?? segment;
		const parent = parts.pop();
		return parseVersion(base) ?? (parent ? parseVersion(parent) : void 0) ?? base;
	}
	/** Active version: live OS environment first, then recorded scope ledgers. */
	async active(spec, preloaded) {
		if (preloaded) for (const osScope of ["sys", "user"]) {
			const values = preloaded[osScope];
			if (values) {
				const fromOs = await this.versionFromEnvValues(spec, values);
				if (fromOs) return fromOs;
			}
		}
		else for (const osScope of ["sys", "user"]) {
			const fromOs = await this.readOsVersion(spec, osScope);
			if (fromOs) return fromOs;
		}
		const core = this.core();
		for (const scope of [
			"project",
			"session",
			"profile",
			"dshGlobal",
			"sys",
			"user"
		]) try {
			const managed = (await core.ledger(scope)).managed[spec.id];
			if (managed) return this.versionOfSegment(managed);
		} catch {}
	}
	/** Merge installed versions with remote index rows. */
	async versions(id, options = {}) {
		await this.loaded;
		const spec = this.spec(id);
		const kind = await this.adapter(spec);
		const installed = new Set(await this.installedVersions(spec));
		const active = await this.active(spec);
		const root = resolve(spec.root);
		const adapterRoot = kind === "native" ? root : resolve(await this.root(spec));
		const internalPath = (target) => {
			const normalized = resolve(target);
			return [root, adapterRoot].some((base) => normalized === base || normalized.startsWith(`${base}${sep}`));
		};
		const rows = /* @__PURE__ */ new Map();
		for (const version of installed) {
			const path = await this.versionPath(spec, version);
			rows.set(version, {
				version,
				display: version.includes(".") ? `v${version}` : version,
				installed: true,
				path,
				external: !internalPath(path),
				active: active === version
			});
		}
		let warning;
		if (!this.config.offline) {
			if (kind === "pyenv" || kind === "pyenv-win" || kind === "rustup" || kind === "sdkman" || kind === "gvm" || kind === "fnm") try {
				for (const version of await adapterRemote(kind, this.runCommand, this.config.indexTimeoutMs)) {
					if (rows.has(version)) continue;
					rows.set(version, {
						version,
						display: version.includes(".") ? `v${version}` : version,
						installed: false,
						active: active === version
					});
				}
			} catch (error) {
				warning = error.message;
			}
			else {
				const sources = this.sourcesFor(spec);
				if (sources.length === 0) warning = `no source configured for ${id}; showing installed versions only`;
				else {
					const ranked = sources.map((source) => ({
						source,
						score: this.sourceIndex.score(source, this.sourceIndex.healthByKey(this.sourceIndex.key(id, source)))
					})).sort((left, right) => right.score - left.score);
					const results = await Promise.allSettled(ranked.map(({ source }) => this.sourceIndex.indexFor(id, source, void 0, options.force === true)));
					for (const [index, result] of results.entries()) {
						const source = ranked[index].source;
						if (result.status === "rejected") {
							warning ??= result.reason.message;
							continue;
						}
						const health = this.sourceIndex.healthByKey(this.sourceIndex.key(id, source));
						if (health?.stale) warning ??= `索引 ${source.id} 离线，使用缓存：${health.error ?? "unknown"}`;
						for (const entry of result.value) {
							const existing = rows.get(entry.version);
							if (existing?.url) continue;
							rows.set(entry.version, {
								version: entry.version,
								display: `v${entry.version}`,
								url: entry.url,
								sha256: entry.sha256,
								sha512: entry.sha512,
								size: entry.size,
								installed: existing?.installed ?? false,
								path: existing?.path,
								external: existing?.external,
								active: active === entry.version,
								sourceId: source.id,
								lts: entry.lts ?? existing?.lts,
								channel: entry.channel ?? existing?.channel
							});
						}
					}
				}
			}
		}
		const stableOnly = options.prerelease !== true;
		const rowsOut = [...rows.values()].filter((row) => row.installed || !stableOnly || !row.version.includes("-"));
		const nativeInstalled = [...(await this.nativeLocations(spec)).keys()].sort((a, b) => compareVersions(b, a));
		return {
			versions: sortVersions(rowsOut),
			warning,
			adapter: kind,
			root: adapterRoot,
			nativeRoot: root,
			...kind === "native" ? {} : { adapterRoot },
			nativeInstalled
		};
	}
	/**
	* Scan a project's ecosystem version files and resolve each pin against the
	* versions already installed for this plugin. This is read-only: it does not
	* install, activate or edit the source files.
	*/
	async previewVersionFiles(cwd, scope = "project") {
		await this.loaded;
		const root = resolve(cwd);
		let info;
		try {
			info = await stat(root);
		} catch {
			throw new EnvError(ErrorCode.valueInvalid, `project directory not found: ${cwd}`);
		}
		if (!info.isDirectory()) throw new EnvError(ErrorCode.valueInvalid, `project path is not a directory: ${cwd}`);
		const scan = await scanVersionFiles(root);
		const known = new Set(this.allSpecs().map((item) => item.id));
		const rows = [];
		for (const pin of scan.pins) {
			if (!known.has(pin.runtimeId)) {
				rows.push({
					...pin,
					installed: false,
					action: "missing-runtime",
					note: `未配置 ${pin.runtimeId} 运行时族`
				});
				continue;
			}
			const spec = this.spec(pin.runtimeId);
			const installed = await this.installedVersions(spec);
			const resolved = installed.find((version) => version === pin.requested) ?? selectVersion(installed.map((version) => ({ version })), pin.requested)?.row.version;
			const current = await this.current(pin.runtimeId, scope).catch(() => void 0);
			const action = pin.shadowed ? "shadowed" : !resolved ? pin.range ? "range-unmatched" : "install" : current === resolved ? "current" : "use";
			rows.push({
				...pin,
				installed: resolved !== void 0,
				resolved,
				current,
				action,
				note: action === "install" ? `未安装 ${pin.requested}；先运行 runtime_install` : action === "range-unmatched" ? `兼容范围 ${pin.requested} 未匹配已安装版本；不会自动安装范围` : pin.shadowed ? "被更高优先级的文件覆盖" : void 0
			});
		}
		return {
			root,
			scope,
			files: scan.files,
			pins: rows,
			warnings: scan.warnings
		};
	}
	/**
	* Apply the installed pins from {@link previewVersionFiles}. `apply:false`
	* returns the preview unchanged. Missing versions are reported, never
	* installed implicitly; source files are never edited.
	*/
	async applyVersionFiles(cwd, scope, options = {}) {
		const preview = await this.previewVersionFiles(cwd, scope);
		const applied = [];
		const skipped = [];
		if (options.apply !== true) return {
			...preview,
			applied,
			skipped
		};
		const wanted = new Set((options.runtimes ?? []).map((id) => id.trim()).filter(Boolean));
		const done = /* @__PURE__ */ new Set();
		for (const row of preview.pins) {
			if (done.has(row.runtimeId)) {
				if (row.shadowed) skipped.push({
					runtimeId: row.runtimeId,
					requested: row.requested,
					reason: "被更高优先级的文件覆盖"
				});
				continue;
			}
			done.add(row.runtimeId);
			if (wanted.size > 0 && !wanted.has(row.runtimeId)) {
				skipped.push({
					runtimeId: row.runtimeId,
					requested: row.requested,
					reason: "未选择"
				});
				continue;
			}
			if (row.action === "current") {
				skipped.push({
					runtimeId: row.runtimeId,
					requested: row.requested,
					reason: "已是当前版本"
				});
				continue;
			}
			if (row.action !== "use" || !row.resolved) {
				skipped.push({
					runtimeId: row.runtimeId,
					requested: row.requested,
					reason: row.note ?? "不可应用"
				});
				continue;
			}
			try {
				await this.use(row.runtimeId, row.resolved, scope, {
					force: options.force,
					actor: "tool:runtime_import"
				});
				applied.push({
					runtimeId: row.runtimeId,
					version: row.resolved,
					scope
				});
			} catch (error) {
				skipped.push({
					runtimeId: row.runtimeId,
					requested: row.requested,
					reason: error.message
				});
			}
		}
		return {
			...preview,
			applied,
			skipped
		};
	}
	/**
	* Check several runtime families for newer remote versions. Checks run with a
	* small concurrency limit so a panel action does not fan out every index at
	* once, and one failing family never hides the other results.
	*/
	async checkUpdates(options = {}) {
		await this.loaded;
		const requested = [...new Set((options.runtimeIds ?? []).map((id) => id.trim()).filter(Boolean))];
		const ids = requested.length ? requested : this.allSpecs().map((spec) => spec.id);
		const collected = [];
		const warnings = [];
		let cursor = 0;
		const limit = Math.max(1, Math.min(options.concurrency ?? 4, ids.length));
		const worker = async () => {
			while (cursor < ids.length) {
				const index = cursor;
				cursor += 1;
				const id = ids[index];
				try {
					collected.push({
						index,
						row: await this.updateOf(id, options.prerelease === true)
					});
				} catch (error) {
					const message = error.message;
					warnings.push(`${id}: ${message}`);
					collected.push({
						index,
						row: {
							runtimeId: id,
							displayName: id,
							status: "unavailable",
							currentSource: "none",
							warning: message
						}
					});
				}
			}
		};
		await Promise.all(Array.from({ length: limit }, () => worker()));
		const runtimes = collected.sort((left, right) => left.index - right.index).map((row) => row.row);
		return {
			checkedAt: (/* @__PURE__ */ new Date()).toISOString(),
			runtimes,
			warnings
		};
	}
	/**
	* Preview or apply a same-major update. `apply` installs the target when
	* needed, then switches the requested scope; the current version stays
	* installed so the user can switch back at any time. A newer major is
	* reported as `major-available` unless `allowMajor` is set.
	*/
	async update(id, options) {
		await this.loaded;
		const { versions, warning } = await this.versions(id, { prerelease: options.prerelease === true });
		const installed = versions.filter((row) => row.installed).map((row) => row.version).sort((a, b) => compareVersions(b, a));
		const current = await this.current(id, options.scope) ?? versions.find((row) => row.active)?.version ?? installed[0];
		if (!current) throw new EnvError(ErrorCode.versionNotFound, `${id} has no current version; install and select a version before updating`);
		const currentMajor = majorOf(current);
		const sameMajorRow = versions.find((row) => majorOf(row.version) === currentMajor);
		const latestSameMajor = sameMajorRow && compareVersions(sameMajorRow.version, current) > 0 ? sameMajorRow.version : current;
		const latestRow = versions[0];
		const nextMajor = latestRow && majorOf(latestRow.version) !== currentMajor ? latestRow.version : void 0;
		const base = {
			runtimeId: id,
			scope: options.scope,
			current,
			latest: latestSameMajor
		};
		if (this.config.offline) return {
			...base,
			status: "unavailable",
			warning: "offline mode skips remote indexes"
		};
		if (!latestRow || warning && !versions.some((row) => !row.installed)) return {
			...base,
			status: "unavailable",
			warning: warning ?? "no version rows"
		};
		if (currentMajor === void 0) return {
			...base,
			status: "unavailable",
			warning: `cannot parse a major version from ${current}`
		};
		const targetRow = options.allowMajor ? latestRow && compareVersions(latestRow.version, current) > 0 ? latestRow : void 0 : versions.find((row) => majorOf(row.version) === currentMajor && compareVersions(row.version, current) > 0);
		if (!targetRow) return nextMajor ? {
			...base,
			status: "major-available",
			nextMajor,
			warning
		} : {
			...base,
			status: "current",
			warning
		};
		const target = targetRow.version;
		const installedBefore = targetRow.installed === true;
		const resultBase = {
			...base,
			status: options.apply === true ? "updated" : "preview",
			target,
			installed: installedBefore,
			nextMajor,
			warning
		};
		if (options.apply !== true) return resultBase;
		const locked = this.doc.locks?.[id];
		if (locked && locked !== target && options.force !== true) throw new EnvError(ErrorCode.versionLocked, `${id} is locked to ${locked}; update with force or unlock it first`);
		if (!installedBefore) await this.install(id, target, options.sourceId, options.signal, options.onProgress);
		const activation = await this.use(id, target, options.scope, {
			force: options.force,
			actor: "tool:runtime_update"
		});
		return {
			...resultBase,
			installed: true,
			activation
		};
	}
	async updateOf(id, prerelease) {
		const spec = this.spec(id);
		const { versions, warning } = await this.versions(id, { prerelease });
		const active = versions.find((row) => row.active)?.version;
		const installed = versions.filter((row) => row.installed).map((row) => row.version).sort((a, b) => compareVersions(b, a));
		const current = active ?? installed[0];
		const currentSource = active ? "active" : current ? "installed" : "none";
		const latestRow = versions[0];
		const latest = latestRow?.version;
		const currentMajor = majorOf(current);
		const sameMajorRow = versions.find((row) => majorOf(row.version) === currentMajor);
		const latestSameMajor = sameMajorRow && current && compareVersions(sameMajorRow.version, current) > 0 ? sameMajorRow.version : current;
		const nextMajor = latest && majorOf(latest) !== currentMajor ? latest : void 0;
		const base = {
			runtimeId: id,
			displayName: spec.displayName,
			currentSource
		};
		if (this.config.offline) return {
			...base,
			current,
			latest,
			latestSameMajor,
			nextMajor,
			status: "unavailable",
			warning: "offline mode skips remote indexes"
		};
		if (warning && !versions.some((row) => !row.installed)) return {
			...base,
			current,
			latest,
			latestSameMajor,
			nextMajor,
			status: "unavailable",
			warning
		};
		if (!latest) return {
			...base,
			current,
			status: "unavailable",
			warning: warning ?? "no version rows"
		};
		if (!current) return {
			...base,
			latest,
			latestInstalled: latestRow?.installed,
			status: "available",
			warning
		};
		return {
			...base,
			current,
			latest,
			latestSameMajor,
			nextMajor,
			latestInstalled: latestRow?.installed,
			status: compareVersions(latest, current) > 0 ? "update" : "current",
			warning
		};
	}
	lock(key, task) {
		const next = (this.locks.get(key) ?? Promise.resolve()).then(task, task);
		const settled = next.catch(() => void 0).finally(() => {
			if (this.locks.get(key) === settled) this.locks.delete(key);
		});
		this.locks.set(key, settled);
		return next;
	}
	/**
	* Write package-manager launchers after extraction. npm and pnpm tarballs
	* contain Node entry points, not native executables, so the version root
	* needs a small `npm.cmd` / `npm` shim before PATH and binary probes work.
	*/
	/** Prefer the package's own `bin` map when it points at JavaScript entry points. */
	launchersFor(entry, spec) {
		const dynamic = Object.entries(entry.bin ?? {}).filter(([, script]) => /\.(?:c|m)?js$/iu.test(script)).map(([name, script]) => ({
			name,
			script
		}));
		return dynamic.length > 0 ? dynamic : spec.launchers ?? [];
	}
	/** Create command shims that call the package's JavaScript entry points. */
	async materializeLaunchers(target, launchers) {
		if (launchers.length === 0) return;
		const root = resolve(target);
		for (const launcher of launchers) {
			const name = launcher.name.trim();
			const script = launcher.script.trim();
			if (!/^[A-Za-z0-9._-]+$/u.test(name) || !script) throw new EnvError(ErrorCode.valueInvalid, `invalid launcher ${JSON.stringify(launcher)}`);
			const scriptPath = resolve(root, script);
			if (!scriptPath.startsWith(root + (WINDOWS ? "\\" : "/"))) throw new EnvError(ErrorCode.valueInvalid, `launcher script escapes ${target}`);
			if (!await this.exists(scriptPath)) throw new EnvError(ErrorCode.verifyFailed, `launcher script ${scriptPath} is missing`);
			const relative = script.replaceAll("\\", "/");
			if (WINDOWS) await writeFile(join(root, `${name}.cmd`), `@echo off\r\nnode "%~dp0${relative.replaceAll("/", "\\")}" %*\r\n`);
			const shell = `#!/bin/sh\nexec node "$(dirname "$0")/${relative}" "$@"\n`;
			await writeFile(join(root, name), shell);
			if (!WINDOWS) await chmod(join(root, name), 493);
		}
	}
	/** Install one version through its adapter. */
	async install(id, version, sourceId, signal, onProgress, expected) {
		await this.loaded;
		const spec = this.spec(id);
		if (sourceId && expected?.sourceId && sourceId !== expected.sourceId) throw new EnvError(ErrorCode.valueInvalid, `source ${sourceId} does not match lock source ${expected.sourceId}`);
		const wantedSource = sourceId ?? expected?.sourceId;
		const kind = await this.adapter(spec);
		const nativeRoot = resolve(spec.root);
		const adapterRoot = kind === "native" ? nativeRoot : resolve(await this.root(spec));
		const within = (base, target) => {
			const normalized = resolve(target);
			return normalized === base || normalized.startsWith(`${base}${sep}`);
		};
		let requested = kind === "native" ? parseVersion(version) : version.trim();
		if (kind === "native" && !requested) {
			const picked = selectVersion((await this.versions(id, { prerelease: true })).versions, version);
			if (!picked) throw new EnvError(ErrorCode.versionNotFound, `${id} has no version matching ${version}`);
			requested = picked.row.version;
			onProgress?.(`版本 ${version} 解析为 ${requested}（${picked.matchedBy}）`);
		}
		if (!requested || !isSafeVersion(requested)) throw new EnvError(ErrorCode.versionNotFound, `invalid version: ${version}`);
		return this.lock(`${id}@${requested}`, async () => {
			const installed = await this.installedVersions(spec);
			let targetVersion = installed.find((item) => item === requested) ?? installed.find((item) => item.startsWith(`${requested}.`)) ?? installed.find((item) => item.startsWith(`${requested}-`)) ?? requested;
			let existingIsNative = kind === "native";
			let existing;
			const nativeHit = (await this.nativeLocations(spec)).get(targetVersion);
			if (nativeHit) {
				existing = nativeHit;
				existingIsNative = true;
			} else if (kind === "native") {
				existing = join(spec.root, requested);
				existingIsNative = true;
			} else existing = await adapterVersionPath(kind, targetVersion, this.runCommand);
			const tryReuse = async () => {
				if (!await this.exists(existing)) return void 0;
				if (spec.launchers && spec.launchers.length > 0 ? await this.exists(await this.binaryPath(spec, targetVersion)) : true) return {
					runtimeId: id,
					version: targetVersion,
					path: existing,
					bytes: 0,
					source: "installed"
				};
				if (!within(existingIsNative ? nativeRoot : adapterRoot, existing)) throw new EnvError(ErrorCode.stateInconsistent, `${existing} is incomplete but outside the primary install root; refusing to delete it (add/repair that copy yourself, or remove the root)`);
				await removeTree(existing);
			};
			const reused = await tryReuse();
			if (reused) return reused;
			if (this.config.offline) throw new EnvError(ErrorCode.network, "offline mode is enabled");
			if (kind !== "native") {
				onProgress?.(`通过 ${kind} 安装 ${requested}`);
				try {
					const result = await adapterInstall(kind, requested, this.runCommand, {
						timeoutMs: this.config.downloadTimeoutMs,
						signal
					});
					this.invalidateRuntime(id);
					const resolved = await this.canonicalVersion(spec, requested);
					const binary = await this.binaryPath(spec, resolved);
					if (!await this.exists(binary)) throw new EnvError(ErrorCode.verifyFailed, `${kind} reported ${requested} but ${binary} is missing`);
					this.emit("runtime/installed", {
						runtimeId: id,
						version: resolved,
						path: result.path
					});
					this.invalidateRuntime(id);
					return {
						runtimeId: id,
						version: resolved,
						path: result.path,
						bytes: 0,
						source: result.source
					};
				} catch (error) {
					if (signal?.aborted || error instanceof EnvError && error.code === ErrorCode.aborted || this.sourcesFor(spec).length === 0) throw error;
					onProgress?.(`${kind} 安装失败：${error.message}；改用内置下载`);
					const parsed = parseVersion(version);
					if (parsed) targetVersion = parsed;
					else {
						const picked = selectVersion((await this.versions(id, { prerelease: true })).versions, version);
						if (!picked) throw error;
						targetVersion = picked.row.version;
						onProgress?.(`版本 ${version} 解析为 ${targetVersion}（内置下载回退）`);
					}
					existingIsNative = true;
					existing = (await this.nativeLocations(spec)).get(targetVersion) ?? join(spec.root, targetVersion);
					const fallbackReused = await tryReuse();
					if (fallbackReused) return fallbackReused;
				}
			}
			const sources = this.sourcesFor(spec);
			await sweepCache(join(spec.root, ".cache"), {
				maxAgeMs: this.config.partialMaxAgeMs,
				maxBytes: this.config.partialMaxBytes,
				maxTotalBytes: this.config.cacheMaxBytes
			});
			const candidates = (wantedSource ? sources.filter((item) => item.id === wantedSource) : sources).slice().sort((a, b) => this.sourceIndex.score(b, this.sourceIndex.healthByKey(this.sourceIndex.key(id, b))) - this.sourceIndex.score(a, this.sourceIndex.healthByKey(this.sourceIndex.key(id, a))));
			if (candidates.length === 0) throw new EnvError(ErrorCode.versionNotFound, `no source configured for ${id}`);
			const matches = [];
			let signatureError;
			onProgress?.("读取远端版本索引");
			for (const candidate of candidates) try {
				const hit = (await this.sourceIndex.indexFor(id, candidate, signal)).find((item) => item.version === targetVersion);
				if (hit) matches.push({
					source: candidate,
					entry: hit
				});
			} catch (error) {
				if (error instanceof EnvError && error.code === ErrorCode.signatureInvalid) signatureError ??= error;
				onProgress?.(`索引 ${candidate.id} 不可用：${error.message}`);
			}
			if (matches.length === 0) {
				if (signatureError) throw signatureError;
				throw new EnvError(ErrorCode.versionNotFound, `${id} ${targetVersion} is not in ${candidates.map((item) => item.id).join(", ")}`);
			}
			const failures = [];
			let lastError;
			for (const match of matches) {
				const { source, entry } = match;
				const checksumPolicy = source.checksumPolicy && source.checksumPolicy !== "inherit" ? source.checksumPolicy : this.config.checksumPolicy;
				const expectedSha256 = expected?.sha256?.toLowerCase();
				const expectedSha512 = expected?.sha512?.toLowerCase();
				if (expectedSha256 && entry.sha256 && expectedSha256 !== entry.sha256.toLowerCase()) {
					failures.push(`${source.id}: SHA-256 与 lock 不一致`);
					lastError = new EnvError(ErrorCode.checksumMismatch, `${id} ${entry.version} SHA-256 differs from the lock file in source ${source.id}`);
					continue;
				}
				if (expectedSha512 && entry.sha512 && expectedSha512 !== entry.sha512.toLowerCase()) {
					failures.push(`${source.id}: SHA-512 与 lock 不一致`);
					lastError = new EnvError(ErrorCode.checksumMismatch, `${id} ${entry.version} SHA-512 differs from the lock file in source ${source.id}`);
					continue;
				}
				const hasExpected = Boolean(expectedSha256 || expectedSha512);
				if (!entry.sha256 && !entry.sha512 && !hasExpected && checksumPolicy === "require") {
					failures.push(`${source.id}: 缺少 SHA-256/SHA-512`);
					lastError = new EnvError(ErrorCode.checksumRequired, `${id} ${entry.version} has no SHA-256 or SHA-512 in source ${source.id}`);
					continue;
				}
				if (!entry.sha256 && !entry.sha512 && !hasExpected && checksumPolicy === "warn") onProgress?.(`警告：${source.id} 未提供 SHA-256/SHA-512，跳过校验`);
				const verifiedSha256 = expectedSha256 ?? (checksumPolicy === "off" ? void 0 : entry.sha256);
				const verifiedSha512 = expectedSha512 ?? (checksumPolicy === "off" ? void 0 : entry.sha512);
				const archiveName = archiveNameFor(entry.url, `runtime-${targetVersion}`);
				const archive = join(spec.root, ".cache", archiveName);
				try {
					const bytes = await download(entry.url, archive, {
						timeoutMs: this.config.downloadTimeoutMs,
						signal,
						expectedSha256: verifiedSha256,
						expectedSha512: verifiedSha512,
						...source.signature ? { signature: source.signature } : {},
						partialMaxAgeMs: this.config.partialMaxAgeMs,
						partialMaxBytes: this.config.partialMaxBytes,
						maxBytes: this.config.downloadMaxBytes,
						retries: this.config.downloadRetries,
						onProgress: (received, total) => {
							const percent = total ? ` ${Math.round(received / total * 100)}%` : "";
							onProgress?.(`下载 ${archiveName}: ${(received / 1048576).toFixed(1)} MiB${percent}`);
						}
					});
					await mkdir(spec.root, { recursive: true });
					onProgress?.("解压归档");
					await extractArchive(archive, existing);
					onProgress?.("生成命令入口");
					await this.materializeLaunchers(existing, this.launchersFor(entry, spec));
					onProgress?.("校验安装结果");
					await removeFile(archive);
					this.invalidateRuntime(id);
					const binary = await this.binaryPath(spec, targetVersion);
					if (!await this.exists(binary)) throw new EnvError(ErrorCode.verifyFailed, `archive did not contain ${spec.binSubdir}/${spec.exe}`);
					const raw = await this.tryVersion(binary, spec.versionArgs, spec.probeHidden !== false);
					if (raw !== void 0) {
						const reported = parseVersion(raw);
						if (reported && compareVersions(reported, targetVersion) !== 0) throw new EnvError(ErrorCode.verifyFailed, `${spec.id} reports ${reported}, expected ${targetVersion}`);
					} else onProgress?.(`警告：${spec.exe} 无法执行，跳过安装后版本探测`);
					this.emit("runtime/installed", {
						runtimeId: id,
						version: targetVersion,
						path: existing
					});
					this.invalidateRuntime(id);
					await this.recordInstall(id, targetVersion, {
						sourceId: source.id,
						adapter: "native",
						url: entry.url,
						sha256: expectedSha256 ?? entry.sha256,
						sha512: expectedSha512 ?? entry.sha512,
						installedAt: (/* @__PURE__ */ new Date()).toISOString()
					}, onProgress);
					return {
						runtimeId: id,
						version: targetVersion,
						path: existing,
						bytes,
						source: source.id
					};
				} catch (error) {
					lastError = error;
					failures.push(`${source.id}: ${error.message}`);
					await removeFile(archive).catch((cleanup) => {
						failures.push(`${source.id}: 清理归档失败：${cleanup.message}`);
					});
					if (within(nativeRoot, existing)) await removeTree(existing);
					if (isFatalTransferError(error, signal?.aborted === true)) break;
					onProgress?.(`源 ${source.id} 失败，尝试下一个源`);
				}
			}
			const detail = failures.length > 0 ? ` (${failures.join("; ")})` : "";
			if (lastError instanceof EnvError) throw new EnvError(lastError.code, `${id} ${targetVersion} 安装失败${detail}`);
			throw new EnvError(ErrorCode.network, `${id} ${targetVersion} 安装失败${detail}`);
		});
	}
	/** Start an install in the background and return a pollable job id. */
	installBackground(id, version, sourceId) {
		this.loaded;
		this.spec(id);
		return this.jobs.start("install", `安装 ${id} ${version}`, (context) => this.install(id, version, sourceId, context.signal, context.progress), {
			runtimeId: id,
			version,
			sourceId
		});
	}
	/**
	* Lazily pull foreign job history from disk. Reads are throttled and never
	* awaited by the caller: a poll renders the current projection and the next
	* poll sees the refreshed one. Refreshing never writes, so two hosts cannot
	* ping-pong saves just by looking at the job list.
	*/
	refreshJobsFromDisk() {
		const now = Date.now();
		if (this.jobsRefresh || now - this.jobsRefreshAt < 500) return;
		this.jobsRefreshAt = now;
		this.jobsRefresh = this.loaded.then(() => this.readDiskDoc()).then((disk) => {
			if (disk?.jobs) this.jobs.syncExternal(disk.jobs);
		}).catch(() => void 0).finally(() => {
			this.jobsRefresh = void 0;
		});
	}
	/** Background jobs, newest first. */
	jobList() {
		this.refreshJobsFromDisk();
		return this.jobs.list();
	}
	/** One background job projection. */
	jobGet(id) {
		this.refreshJobsFromDisk();
		return this.jobs.get(id);
	}
	/** Cancel one background job. */
	jobCancel(id, reason) {
		return this.jobs.cancel(id, reason);
	}
	/**
	* Start a fresh install job from the recorded request of a failed or
	* interrupted job. Completed, running and request-less jobs are rejected:
	* retrying them would either duplicate work or guess parameters.
	*/
	jobRetry(id) {
		const job = this.jobs.get(id);
		if (!job) throw new EnvError(ErrorCode.valueInvalid, `unknown job: ${id}`);
		if (job.status !== "failed" && job.status !== "interrupted") throw new EnvError(ErrorCode.valueInvalid, `job ${id} is ${job.status}; only failed or interrupted jobs can be retried`);
		if (!job.request) throw new EnvError(ErrorCode.valueInvalid, `job ${id} has no install request to replay`);
		return this.installBackground(job.request.runtimeId, job.request.version, job.request.sourceId);
	}
	/** Remove one installed version. */
	async remove(id, version, options = {}) {
		await this.loaded;
		const spec = this.spec(id);
		const kind = await this.adapter(spec);
		const requested = kind === "native" ? parseVersion(version) : version.trim();
		if (!requested || !isSafeVersion(requested)) throw new EnvError(ErrorCode.versionNotFound, `invalid version: ${version}`);
		const normalized = await this.canonicalVersion(spec, requested);
		const target = await this.versionPath(spec, normalized);
		const targetPath = resolve(target);
		const within = (base) => targetPath === base || targetPath.startsWith(`${base}${sep}`);
		const nativeRoot = resolve(spec.root);
		const adapterRoot = kind === "native" ? nativeRoot : resolve(await this.root(spec));
		const internalRoots = [.../* @__PURE__ */ new Set([nativeRoot, adapterRoot])];
		const owner = [.../* @__PURE__ */ new Set([...internalRoots, ...(spec.installRoots ?? []).map((item) => resolve(item))])].find((item) => within(item));
		if (!owner) throw new EnvError(ErrorCode.valueInvalid, `refusing to remove path outside ${internalRoots.join(" or ")}`);
		if (!internalRoots.includes(owner) && options.allowExternal !== true) throw new EnvError(ErrorCode.valueInvalid, `${targetPath} is an external install under ${owner}; pass allowExternal to remove it`);
		if (this.doc.locks?.[id] === normalized) throw new EnvError(ErrorCode.versionLocked, `${id} ${normalized} is locked; unlock it before removing it`);
		if (await this.active(spec) === normalized) throw new EnvError(ErrorCode.providerFailed, `${id} ${normalized} is active; switch to another version first`);
		if (!await this.exists(target)) throw new EnvError(ErrorCode.versionNotFound, `${id} ${normalized} is not installed`);
		if (kind === "native" || within(nativeRoot)) await removeTree(target);
		else {
			await adapterRemove(kind, normalized, this.runCommand, this.config.downloadTimeoutMs);
			if (await this.exists(target)) throw new EnvError(ErrorCode.verifyFailed, `${id} ${normalized} is still present`);
		}
		this.emit("runtime/removed", {
			runtimeId: id,
			version: normalized
		});
		this.invalidateRuntime(id);
		this.sourceIndex.invalidate(id);
		if (this.doc.installs?.[id]?.[normalized]) {
			delete this.doc.installs[id][normalized];
			await this.saveDoc().catch(() => {});
		}
	}
	/** Point a scope at one installed version. */
	async use(id, version, scope, options = {}) {
		await this.loaded;
		const spec = this.spec(id);
		const kind = await this.adapter(spec);
		const requested = kind === "native" ? parseVersion(version) : version.trim();
		if (!requested || !isSafeVersion(requested)) throw new EnvError(ErrorCode.versionNotFound, `invalid version: ${version}`);
		const normalized = await this.canonicalVersion(spec, requested);
		const locked = this.doc.locks?.[id];
		if (locked && locked !== normalized && options.force !== true) throw new EnvError(ErrorCode.versionLocked, `${id} is locked to ${locked}; switch with force or unlock it first`);
		const target = await this.versionPath(spec, normalized);
		const binary = await this.binaryPath(spec, normalized);
		if (!await this.exists(binary)) throw new EnvError(ErrorCode.versionNotFound, `${id} ${normalized} is not installed`);
		const extra = {
			...this.runtimeEnv(spec, target, normalized),
			...adapterEnvPatch(kind, normalized)
		};
		const result = await this.activate(spec, scope, {
			home: target,
			segment: dirname(binary),
			version: normalized,
			actor: options.actor ?? "tool:runtime_use",
			kind,
			extra,
			verifyVersion: options.verify,
			dryRun: options.dryRun
		});
		this.emit("runtime/activated", {
			runtimeId: id,
			version: normalized,
			scope,
			path: target,
			verified: result.verified
		});
		return result;
	}
	/**
	* Point a scope at a directory discovered outside the install root, for
	* example a JDK that `PATH` already exposes. The directory itself becomes the
	* managed PATH segment; the home variable points at its parent when the user
	* picked a `bin` folder.
	*/
	async usePath(id, dir, scope, options = {}) {
		await this.loaded;
		const spec = this.spec(id);
		const kind = await this.adapter(spec);
		const target = resolve(dir);
		if (!await this.isDirectory(target)) throw new EnvError(ErrorCode.versionNotFound, `directory not found: ${target}`);
		const hits = await matchExecutables(target, [spec], WINDOWS);
		if (hits.length === 0) throw new EnvError(ErrorCode.versionNotFound, `${target} does not contain ${spec.exe}`);
		const binSubdir = kind === "native" ? spec.binSubdir : adapterBinSubdir(kind);
		const binName = binSubdir ? basename(binSubdir) : "";
		const home = options.home?.trim() || (binName && normalizeSegment(basename(target), WINDOWS) === normalizeSegment(binName, WINDOWS) ? dirname(target) : target);
		const folder = folderVersion(home);
		const reported = await this.tryVersion(join(target, hits[0].exe), spec.versionArgs, spec.probeHidden !== false);
		const version = folder ?? reported ?? basename(target);
		const folderParsed = folder ? parseVersion(folder) : void 0;
		const reportedParsed = reported ? parseVersion(reported) : void 0;
		const mismatch = Boolean(folderParsed && reportedParsed && compareVersions(folderParsed, reportedParsed) !== 0);
		const locked = this.doc.locks?.[id];
		if (locked && options.force !== true) {
			const pinned = parseVersion(locked);
			const current = parseVersion(version);
			if (!pinned || !current || compareVersions(pinned, current) !== 0) throw new EnvError(ErrorCode.versionLocked, `${id} is locked to ${locked}; switch with force or unlock it first`);
		}
		const result = await this.activate(spec, scope, {
			home,
			segment: target,
			version,
			actor: "tool:runtime_use_path",
			kind,
			extra: this.runtimeEnv(spec, home, version),
			verifyVersion: options.verify,
			dryRun: options.dryRun === true
		});
		if (mismatch) result.warnings.push(`目录名给出 ${folder}，但 ${spec.exe} 报告 ${reported}；记录采用目录版本 ${version}`);
		if (result.dryRun !== true) this.emit("runtime/activated", {
			runtimeId: id,
			version,
			scope,
			path: target,
			source: "path",
			verified: result.verified
		});
		return result;
	}
	/** Render auxiliary variables declared by the runtime spec. */
	runtimeEnv(spec, home, version) {
		const out = {};
		for (const item of spec.env ?? []) {
			const key = item.key.trim();
			if (!key) continue;
			out[key] = item.value.replaceAll("{home}", home).replaceAll("{version}", version);
		}
		return out;
	}
	/**
	* Transactional activation shared by `use` and `usePath`: reconcile PATH,
	* write the home variable, push user/sys scopes to the OS, then read back the
	* resolved state and run the binary. A mismatch rolls the revision back.
	*/
	async activate(spec, scope, options) {
		const core = this.core();
		const scopeKind = scope.split(":", 1)[0];
		const osScope = scopeKind === "user" || scopeKind === "sys" ? scopeKind : void 0;
		const osPathBefore = osScope ? await this.readScopeOsPath(osScope) : void 0;
		const resolved = await core.resolve(scope);
		const currentPath = this.mergePathBaseline(resolved.values[keyId("PATH")]?.value ?? "", osPathBefore);
		const ledger = await core.ledger(scope);
		const extra = options.extra;
		const env = this.activationEnv(resolved.values, ledger.managed, spec, options.home, extra);
		const ownPaths = this.managedSegments({ [spec.id]: ledger.managed[spec.id] ?? options.home }, env);
		const chosen = await this.pathSegmentsFor(spec, options.kind, options.home, options.segment, env);
		const next = this.composePath(currentPath, chosen.segments, ownPaths, env);
		const ordered = this.orderPath(next, spec, ledger.managed, env);
		const keys = [
			"PATH",
			spec.envKey,
			...Object.keys(extra)
		];
		const warnings = [];
		warnings.push(...chosen.warnings);
		if (WINDOWS && ordered.length > 8191) warnings.push(`PATH 长度 ${ordered.length} 字符，可能超过系统写入上限，建议先清理重复目录`);
		const plan = await core.planBatch(scope, {
			PATH: ordered,
			[spec.envKey]: options.home,
			...extra
		}, {
			actor: options.actor,
			managed: { [spec.id]: options.home },
			order: [spec.id]
		});
		if (options.dryRun === true) return {
			scope: plan.scope,
			revision: plan.baseRevision,
			applied: 0,
			skipped: plan.ops.length,
			diff: plan.diff,
			verified: false,
			warnings,
			planId: plan.id,
			dryRun: true
		};
		const before = await this.snapshotRefs(scope);
		const result = await core.apply(plan.id, options.actor);
		try {
			const sync = await this.syncScopeKeys(scope, keys, { allowPathShrink: false });
			if (sync && sync.written === false && sync.reason) warnings.push(`系统环境未写入：${sync.reason}`);
		} catch (error) {
			const notes = await this.undoActivation(scope, before, keys, osPathBefore);
			throw this.withNotes(error, notes);
		}
		let reported;
		try {
			const verification = await this.verifyActivation(spec, scope, {
				...options,
				segments: chosen.segments,
				expectedPath: ordered
			});
			reported = verification.reported;
			warnings.push(...verification.warnings);
		} catch (error) {
			const notes = await this.undoActivation(scope, before, keys, osPathBefore);
			throw this.withNotes(error, notes);
		}
		return {
			...result,
			verified: reported !== void 0,
			reported,
			warnings
		};
	}
	/** Append rollback notes to an error without losing its code. */
	withNotes(error, notes) {
		if (notes.length === 0) return error;
		if (error instanceof EnvError) return new EnvError(error.code, `${error.message}；${notes.join("；")}`);
		if (error instanceof Error) {
			error.message = `${error.message}；${notes.join("；")}`;
			return error;
		}
		return error;
	}
	/** Best-effort rollback and OS resync; every failure becomes a visible note. */
	async undoActivation(scope, before, keys, osPathBefore) {
		const core = this.core();
		const notes = [];
		const ref = await this.newestSnapshot(scope, before);
		if (!ref) {
			notes.push("没有可用快照，未回滚");
			return notes;
		}
		try {
			await core.rollback?.(ref);
			notes.push(`已回滚到快照 ${ref}`);
		} catch (error) {
			notes.push(`回滚到 ${ref} 失败：${error.message}`);
		}
		await this.syncScopeKeys(scope, keys, { allowPathShrink: false }).catch((error) => {
			notes.push(`回滚后同步系统环境失败：${error.message}`);
		});
		const scopeKind = scope.split(":", 1)[0];
		if ((scopeKind === "user" || scopeKind === "sys") && osPathBefore !== void 0) try {
			if ((await syncSystemScope(this.systemTarget(), scope, [{
				key: "PATH",
				value: osPathBefore,
				strategy: "replace",
				allowPathShrink: true
			}]))?.written) notes.push("已恢复操作前的操作系统 PATH");
		} catch (error) {
			notes.push(`恢复操作前系统 PATH 失败：${error.message}`);
		}
		return notes;
	}
	/** PATH computation delegates to the pure activation-path helpers. */
	managedSegments(managed, env) {
		return managedSegments(this.allSpecs(), managed, env);
	}
	companionSegments(managed, env) {
		return companionSegments(this.allSpecs(), managed, env);
	}
	exeSubdir(spec, kind) {
		return exeSubdir(spec, kind);
	}
	activationEnv(values, managed, spec, home, extra) {
		return activationEnv(this.allSpecs(), values, managed, spec, home, extra);
	}
	composePath(current, next, own, env) {
		return composePath(current, next, own, env);
	}
	orderPath(current, spec, managed, env) {
		return orderPath(this.allSpecs(), current, spec, managed, env);
	}
	/**
	* PATH segments to write for one activation. The primary segment keeps the
	* variable reference (`%JAVA_HOME%\bin`) and must expand to the executable
	* directory; secondary segments (Rust `CARGO_HOME/bin`, Python `Scripts`)
	* are kept only when their variables resolve and the directory exists.
	*/
	async pathSegmentsFor(spec, kind, home, segment, env) {
		const sub = this.exeSubdir(spec, kind);
		const templates = (spec.pathSegments ?? []).map((item) => item.trim()).filter(Boolean);
		const primaryWarning = (rendered, expanded) => `PATH 模板 ${rendered} 解析为 ${expanded}，与目标 ${segment} 不一致，改用字面路径`;
		if (templates.length === 0) {
			const rendered = renderPathSegment(spec.envKey, sub, WINDOWS, spec.pathTemplate);
			const expanded = expandPathValue(rendered, env, WINDOWS);
			if (normalizeSegment(expanded, WINDOWS) === normalizeSegment(segment, WINDOWS)) return {
				segments: [rendered],
				warnings: []
			};
			return {
				segments: [segment],
				warnings: [primaryWarning(rendered, expanded)]
			};
		}
		const segments = [];
		const warnings = [];
		const seen = /* @__PURE__ */ new Set();
		for (const [index, template] of templates.entries()) {
			const rendered = renderPathSegment(spec.envKey, sub, WINDOWS, template);
			const expanded = expandPathValue(rendered, env, WINDOWS);
			if (WINDOWS ? /%[A-Za-z_][A-Za-z0-9_]*%/u.test(expanded) : /\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*/u.test(expanded)) {
				if (index === 0) {
					segments.push(segment);
					seen.add(normalizeSegment(segment, WINDOWS));
					warnings.push(primaryWarning(rendered, expanded));
				} else warnings.push(`PATH 段 ${rendered} 的变量未定义，已跳过`);
				continue;
			}
			const key = normalizeSegment(expanded, WINDOWS);
			if (!key || seen.has(key)) continue;
			if (index === 0) {
				if (key !== normalizeSegment(segment, WINDOWS)) {
					segments.push(segment);
					seen.add(normalizeSegment(segment, WINDOWS));
					warnings.push(primaryWarning(rendered, expanded));
				} else {
					segments.push(rendered);
					seen.add(key);
				}
				continue;
			}
			if (!await this.exists(expanded)) {
				warnings.push(`PATH 段 ${rendered} 目录不存在，已跳过`);
				continue;
			}
			segments.push(rendered);
			seen.add(key);
		}
		if (segments.length === 0) segments.push(segment);
		return {
			segments,
			warnings
		};
	}
	/** Push changed keys of a user or sys scope into the operating system. */
	async syncScopeKeys(scope, keys, syncOptions = {}) {
		const kindOfScope = scope.split(":", 1)[0];
		if (kindOfScope !== "user" && kindOfScope !== "sys") return void 0;
		const system = this.systemTarget();
		if (!system) return void 0;
		const raw = await this.core().rawEntries(scope);
		const byKey = new Map(Object.values(raw).map((entry) => [keyId(entry.key), entry]));
		const changes = keys.map((key) => {
			const entry = byKey.get(keyId(key));
			if (!entry) return { key };
			const strategy = entry.strategy === "prepend" || entry.strategy === "append" || entry.strategy === "mask" ? entry.strategy : "replace";
			return {
				key: entry.key,
				value: entry.value,
				strategy,
				...keyId(key) === "PATH" && strategy === "replace" && syncOptions.allowPathShrink === true ? { allowPathShrink: true } : {}
			};
		});
		return syncSystemScope(system, scope, changes);
	}
	async snapshotRefs(scope) {
		const core = this.core();
		if (typeof core.snapshots !== "function") return [];
		try {
			return (await core.snapshots(scope)).map((row) => row.ref);
		} catch {
			return [];
		}
	}
	/** Snapshot created by the last apply, or the newest one when nothing is new. */
	async newestSnapshot(scope, before) {
		const after = await this.snapshotRefs(scope);
		if (after.length === 0) return void 0;
		if (before.length === 0) return after[0];
		return after.find((ref) => !before.includes(ref)) ?? after[0];
	}
	/**
	* Verify an activation from the plugin's own resolved state: the target
	* directory must be the first PATH segment that provides the executable, the
	* home variable must read back, and the binary must report the expected
	* version. Failures are raised so the caller can roll back.
	*/
	async verifyActivation(spec, scope, options) {
		const core = this.core();
		if (typeof core.snapshots !== "function") return { warnings: ["核心未暴露快照能力，跳过写后校验"] };
		const warnings = [];
		const resolved = await core.resolve(scope);
		const ledger = await core.ledger(scope).catch(() => ({ managed: {} }));
		const env = this.activationEnv(resolved.values, ledger.managed, spec, options.home, options.extra ?? {});
		const path = resolved.values[keyId("PATH")]?.value ?? "";
		const wanted = normalizeSegment(options.segment, WINDOWS);
		let winner;
		for (const segment of splitPath(path, WINDOWS)) {
			const dir = expandPathValue(cleanPathSegment(segment), env, WINDOWS);
			if (normalizeSegment(dir, WINDOWS) === wanted) {
				winner = dir;
				break;
			}
			if ((await matchExecutables(dir, [spec], WINDOWS)).length > 0) {
				winner = dir;
				break;
			}
		}
		if (!winner) warnings.push(`PATH 中没有找到 ${spec.exe}，跳过优先级校验`);
		else if (normalizeSegment(winner, WINDOWS) !== wanted) throw new EnvError(ErrorCode.verifyFailed, `${spec.id}: PATH 首位仍是 ${winner}，切换未生效`);
		const homeValue = resolved.values[keyId(spec.envKey)]?.value;
		if (homeValue === void 0) throw new EnvError(ErrorCode.verifyFailed, `${spec.envKey} 写入后未读回`);
		if (normalizeSegment(homeValue, WINDOWS) !== normalizeSegment(options.home, WINDOWS)) throw new EnvError(ErrorCode.verifyFailed, `${spec.envKey} 回读为 ${homeValue}，期望 ${options.home}`);
		for (const [key, expected] of Object.entries(options.extra ?? {})) {
			const actual = resolved.values[keyId(key)]?.value;
			if (actual === void 0) throw new EnvError(ErrorCode.verifyFailed, `${key} 写入后未读回`);
			if (normalizeSegment(actual, WINDOWS) !== normalizeSegment(expected, WINDOWS)) throw new EnvError(ErrorCode.verifyFailed, `${key} 回读为 ${actual}，期望 ${expected}`);
		}
		const expectedPath = options.expectedPath ?? joinPath(options.segments ?? [options.segment], WINDOWS);
		const actualSegments = splitPath(path, WINDOWS).map((segment) => normalizeSegment(expandPathValue(cleanPathSegment(segment), env, WINDOWS), WINDOWS));
		const expectedSegments = splitPath(expectedPath, WINDOWS).map((segment) => normalizeSegment(expandPathValue(cleanPathSegment(segment), env, WINDOWS), WINDOWS));
		if (actualSegments.length !== expectedSegments.length || actualSegments.some((segment, index) => segment !== expectedSegments[index])) throw new EnvError(ErrorCode.verifyFailed, `${spec.id}: PATH 前 ${expectedSegments.length} 段为 ${actualSegments.join(" ; ") || "(空)"}，期望 ${expectedSegments.join(" ; ")}`);
		if (options.verifyVersion === false) return { warnings };
		const binary = join(options.segment, spec.exe);
		if (!await this.exists(binary)) {
			warnings.push(`未找到 ${binary}，跳过版本校验`);
			return { warnings };
		}
		const raw = await this.tryVersion(binary, spec.versionArgs, spec.probeHidden !== false);
		if (raw === void 0) {
			warnings.push(`${spec.exe} 无法执行，跳过版本校验`);
			return { warnings };
		}
		const reported = parseVersion(raw);
		if (!reported) {
			warnings.push(`无法从输出识别版本：${raw.slice(0, 120)}`);
			return { warnings };
		}
		const expected = parseVersion(options.version);
		if (expected && compareVersions(expected, reported) !== 0) throw new EnvError(ErrorCode.verifyFailed, `${spec.id} 报告 ${reported}，期望 ${expected}`);
		return {
			reported,
			warnings
		};
	}
	async tryVersion(binary, args, hidden = true) {
		try {
			return await runVersionCommand(binary, args, this.config.probeTimeoutMs, { hidden });
		} catch {
			return;
		}
	}
	/** Read the selected PATH scopes plus manual roots and probe every segment. */
	async pathProbe(options = {}) {
		await this.loaded;
		const settings = this.pathSettingsNow();
		const sources = this.normalizeSources(options.sources ?? settings.sources);
		const roots = (options.roots ?? settings.roots).slice(0, 64);
		const specs = options.runtimeIds && options.runtimeIds.length > 0 ? options.runtimeIds.map((id) => this.spec(id)) : this.allSpecs();
		const read = await this.readPathScopes(sources, options.scope);
		const managed = await this.core().ledger(options.scope ?? "user").then((ledger) => ledger.managed).catch(() => ({}));
		const result = await probePath({
			paths: read.values,
			manualRoots: roots,
			specs,
			verify: options.verify ?? settings.verify,
			timeoutMs: options.timeoutMs ?? this.config.probeTimeoutMs,
			budgetMs: options.budgetMs ?? this.config.probeBudgetMs,
			maxVerifyRuns: options.maxVerifyRuns,
			env: read.env,
			managed,
			companions: this.companionSegments(managed, read.env),
			windows: WINDOWS,
			runner: options.runner
		});
		result.warnings.unshift(...read.warnings);
		return result;
	}
	/** Manual PATH selection persisted in `runtime.json`. */
	async pathSettings() {
		await this.loaded;
		return this.pathSettingsNow();
	}
	pathSettingsNow() {
		const stored = this.doc.pathScan;
		const sources = (stored?.sources ?? ["process", "user"]).filter((item) => PATH_SCOPES.includes(item));
		return {
			sources: sources.length > 0 ? [...new Set(sources)] : ["process", "user"],
			roots: [...new Set((stored?.roots ?? []).map((root) => root.trim()).filter(Boolean).slice(0, 64))],
			verify: stored?.verify !== false
		};
	}
	normalizeSources(sources) {
		if (sources.length === 0) return ["process", "user"];
		const next = [];
		for (const source of sources) {
			if (!PATH_SCOPES.includes(source)) throw new EnvError(ErrorCode.valueInvalid, `unknown PATH scope: ${source}`);
			next.push(source);
		}
		return [...new Set(next)];
	}
	/** Trim, absolutize and dedupe manual roots; the list stays bounded. */
	cleanRoots(roots) {
		const kept = [];
		for (const root of roots) {
			const text = root.trim();
			if (!text) continue;
			const dir = resolve(text);
			const key = normalizeSegment(dir, WINDOWS);
			if (kept.some((item) => normalizeSegment(item, WINDOWS) === key)) continue;
			if (kept.length >= 64) throw new EnvError(ErrorCode.valueInvalid, `manual directories are capped at 64; remove one first`);
			kept.push(dir);
		}
		return kept;
	}
	/**
	* Update the manual probe selection. `addRoot` and `removeRoot` mutate the
	* directory list, everything else replaces the given field.
	*/
	async setPathSettings(patch = {}) {
		await this.loaded;
		const current = this.pathSettingsNow();
		const next = {
			sources: patch.sources ? this.normalizeSources(patch.sources) : current.sources,
			roots: patch.roots ? this.cleanRoots(patch.roots) : [...current.roots],
			verify: patch.verify ?? current.verify
		};
		if (patch.addRoot?.trim()) {
			const dir = resolve(patch.addRoot.trim());
			if (!await this.isDirectory(dir)) throw new EnvError(ErrorCode.valueInvalid, `manual root is not a directory: ${dir}`);
			next.roots = this.cleanRoots([...next.roots, dir]);
		}
		if (patch.removeRoot?.trim()) {
			const dir = patch.removeRoot.trim();
			next.roots = next.roots.filter((root) => normalizeSegment(root, WINDOWS) !== normalizeSegment(dir, WINDOWS));
		}
		this.doc.pathScan = {
			sources: next.sources,
			roots: next.roots,
			verify: next.verify
		};
		await this.saveDoc();
		this.emit("runtime/path-settings", next);
		return next;
	}
	systemTarget() {
		return this.ctx.get?.("envSystem");
	}
	/** Read one writable OS domain without caching; undefined when unavailable. */
	async readOsScopeValues(scope) {
		const system = this.systemTarget();
		if (!system) return void 0;
		if (scope === "sys" && !WINDOWS) return void 0;
		const capabilities = system.capabilities?.();
		if (capabilities?.reads && !capabilities.reads.includes(scope)) return void 0;
		try {
			return await system.read(scope);
		} catch {
			return;
		}
	}
	/** Live OS PATH of one scope, when the host exposes the system provider. */
	async readScopeOsPath(scope) {
		const values = await this.readOsScopeValues(scope);
		if (!values) return void 0;
		const key = Object.keys(values).find((name) => keyId(name, WINDOWS) === keyId("PATH", WINDOWS));
		return key === void 0 ? void 0 : values[key];
	}
	/**
	* Union a plugin PATH with the live OS PATH. Plugin order stays first so
	* runtime ordering still works, while OS-only entries are appended once.
	*/
	mergePathBaseline(pluginPath, osPath) {
		if (!osPath) return pluginPath;
		if (!pluginPath) return osPath;
		const merged = splitPath(pluginPath, WINDOWS);
		const seen = new Set(merged.map((segment) => normalizeSegment(segment, WINDOWS)));
		for (const segment of splitPath(osPath, WINDOWS)) {
			const id = normalizeSegment(segment, WINDOWS);
			if (!id || seen.has(id)) continue;
			seen.add(id);
			merged.push(segment);
		}
		return joinPath(merged, WINDOWS);
	}
	/**
	* Infer a runtime version from real OS environment values: the family env
	* key first, then PATH entries under a configured runtime root or named after
	* the family. This is what makes the panel report the version the system
	* environment actually exposes instead of a stale plugin ledger.
	*/
	async versionFromEnvValues(spec, values) {
		const envEntry = Object.entries(values).find(([key]) => keyId(key, WINDOWS) === keyId(spec.envKey, WINDOWS));
		if (envEntry) {
			const raw = envEntry[1].trim();
			const base = raw.split(/[\\/]/).filter(Boolean).pop() ?? "";
			const parsed = parseVersion(raw) ?? parseVersionName(base, spec.id) ?? parseVersion(this.versionOfSegment(raw));
			if (parsed) return parsed;
		}
		const pathEntry = Object.entries(values).find(([key]) => keyId(key, WINDOWS) === keyId("PATH", WINDOWS));
		if (!pathEntry) return void 0;
		const roots = [];
		for (const root of [spec.root, ...spec.installRoots ?? []]) if (root) roots.push(normalizeSegment(resolve(root), WINDOWS));
		try {
			roots.push(normalizeSegment(resolve(await this.root(spec)), WINDOWS));
		} catch {}
		const family = runtimeFamilyPattern(spec);
		for (const rawSegment of splitPath(pathEntry[1], WINDOWS)) {
			const segment = expandPathValue(rawSegment, values, WINDOWS);
			if (!segment) continue;
			const parts = segment.split(/[\\/]/).filter(Boolean);
			const base = parts.pop() ?? "";
			const parent = parts.pop() ?? "";
			const version = parseVersion(base) ?? parseVersionName(base, spec.id) ?? (parent ? parseVersion(parent) ?? parseVersionName(parent, spec.id) : void 0);
			if (!version) continue;
			const normalized = normalizeSegment(segment, WINDOWS);
			const underRoot = roots.some((root) => normalized === root || normalized.startsWith(`${root}${WINDOWS ? "\\" : "/"}`));
			const named = [base, parent].some((part) => family.test(part));
			if (underRoot || named) return version;
		}
	}
	async readOsVersion(spec, scope) {
		const values = await this.readOsScopeValues(scope);
		if (!values) return void 0;
		return this.versionFromEnvValues(spec, values);
	}
	/** Read the chosen PATH scopes without writing anything. */
	async readPathScopes(sources, scope) {
		const warnings = [];
		const maps = {};
		const system = this.systemTarget();
		if (system) for (const scope of ["sys", "user"]) try {
			maps[scope] = await system.read(scope);
		} catch (error) {
			warnings.push(`${scope}: ${error.message}`);
		}
		const env = {};
		for (const source of ["sys", "user"]) Object.assign(env, maps[source] ?? {});
		Object.assign(env, process.env);
		if (scope) {
			const resolved = await this.core().resolve(scope).catch(() => void 0);
			for (const [key, entry] of Object.entries(resolved?.values ?? {})) if (entry?.value !== void 0) env[key] = entry.value;
		}
		const values = [];
		for (const source of sources) {
			if (source === "process") {
				values.push({
					source,
					value: process.env.PATH ?? process.env.Path
				});
				continue;
			}
			const map = maps[source];
			if (map) {
				const key = Object.keys(map).find((name) => keyId(name) === "PATH");
				values.push({
					source,
					value: key ? map[key] : void 0,
					available: true,
					reason: key ? void 0 : `${source} 作用域没有 PATH 变量`
				});
				continue;
			}
			if (!WINDOWS && source === "user") {
				let path;
				try {
					path = (await this.core().resolve("user")).values[keyId("PATH")]?.value;
				} catch {
					path = void 0;
				}
				values.push({
					source,
					value: path,
					available: Boolean(path),
					reason: path ? void 0 : "用户作用域没有 PATH 记录"
				});
				continue;
			}
			values.push({
				source,
				available: false,
				reason: WINDOWS ? "未组合 envSystem，无法读取该作用域" : "该平台不支持系统级 PATH"
			});
		}
		return {
			values,
			env,
			warnings
		};
	}
	/**
	* Merge root installs, manual roots and PATH hits into one version table.
	* Rows carry their origin, the reported version and whether they win on PATH.
	*/
	async scanVersions(id, options = {}) {
		await this.loaded;
		const spec = this.spec(id);
		const kind = await this.adapter(spec);
		const settings = this.pathSettingsNow();
		const binSubdir = kind === "native" ? spec.binSubdir : adapterBinSubdir(kind);
		const sources = this.normalizeSources(options.sources ?? settings.sources);
		const includePath = options.includePath !== false;
		const extraRoots = [...settings.roots, ...spec.installRoots ?? []];
		const probe = await this.pathProbe({
			runtimeIds: [id],
			sources,
			roots: extraRoots,
			verify: options.verify ?? settings.verify,
			scope: options.scope
		});
		const warnings = [...probe.warnings];
		const verifyDeadline = Date.now() + this.config.probeBudgetMs;
		let verifySkipped = 0;
		const rows = [];
		for (const version of await this.installedVersions(spec)) {
			const path = await this.versionPath(spec, version);
			rows.push({
				version,
				display: version.includes(".") ? `v${version}` : version,
				path,
				origins: ["root"],
				verified: false,
				active: false
			});
		}
		for (const root of extraRoots) {
			if (parseVersion(folderVersion(root) ?? "")) continue;
			for (const name of await this.safeReaddir(root)) {
				const dir = join(root, name);
				const version = folderVersion(dir);
				if (!version) continue;
				if ((await probeDirectory(dir, [spec], {
					verify: false,
					windows: WINDOWS
				})).hits.length === 0) continue;
				rows.push({
					version,
					display: version.includes(".") ? `v${version}` : version,
					path: dir,
					origins: ["manual"],
					verified: false,
					active: false
				});
			}
		}
		if (includePath) for (const segment of probe.segments) {
			if (segment.duplicate || segment.companion) continue;
			for (const hit of segment.hits) {
				if (hit.runtimeId !== id) continue;
				const detected = hit.version ?? folderVersion(segment.dir);
				rows.push({
					version: detected ?? "",
					display: detected ? detected.includes(".") ? `v${detected}` : detected : "未知版本",
					path: segment.dir,
					origins: [segment.source === "manual" ? "manual" : "path"],
					verified: hit.verified,
					reported: hit.version,
					pathIndex: segment.source === "manual" ? void 0 : segment.index,
					active: false
				});
			}
		}
		const merged = /* @__PURE__ */ new Map();
		for (const row of rows) {
			const key = normalizeSegment(row.path, WINDOWS);
			const existing = merged.get(key);
			if (!existing) {
				merged.set(key, row);
				continue;
			}
			for (const origin of row.origins) if (!existing.origins.includes(origin)) existing.origins.push(origin);
			existing.verified ||= row.verified;
			existing.reported ??= row.reported;
			existing.pathIndex ??= row.pathIndex;
			if (!existing.version.includes(".") && row.version.includes(".")) {
				existing.version = row.version;
				existing.display = row.display;
			}
		}
		const mergedRows = [...merged.values()];
		const activeSegment = probe.segments.find((segment) => segment.source !== "manual" && !segment.duplicate && !segment.companion && segment.hits.some((hit) => hit.runtimeId === id && !hit.shadowed));
		const activePath = activeSegment?.dir;
		const activeVersion = activeSegment?.hits.find((hit) => hit.runtimeId === id)?.version;
		for (const row of mergedRows) {
			const exeDir = row.origins.includes("path") ? row.path : exeDirOf(row.path, binSubdir);
			row.active = Boolean(activePath && normalizeSegment(exeDir, WINDOWS) === normalizeSegment(activePath, WINDOWS));
			if (options.verify === false) continue;
			if (row.verified) continue;
			if (Date.now() >= verifyDeadline) {
				verifySkipped += 1;
				continue;
			}
			const candidates = row.origins.includes("path") ? [row.path] : [exeDirOf(row.path, binSubdir), row.path];
			let hit;
			for (const dir of new Set(candidates)) {
				hit = (await probeDirectory(dir, [spec], {
					verify: true,
					timeoutMs: this.config.probeTimeoutMs,
					windows: WINDOWS
				})).hits[0];
				if (hit) break;
			}
			if (!hit) {
				row.error = `缺少 ${spec.exe}`;
				continue;
			}
			row.verified = hit.verified;
			row.reported = hit.version;
			if (hit.error) row.error = hit.error;
			const expected = parseVersion(row.version);
			const reported = hit.version ? parseVersion(hit.version) : void 0;
			if (expected && reported) {
				row.matches = compareVersions(expected, reported) === 0;
				if (!row.matches) warnings.push(`${id} ${row.path}：目录版本 ${row.version} 与可执行文件报告的 ${hit.version} 不一致`);
			}
		}
		if (verifySkipped > 0) warnings.push(`版本校验已超时，${verifySkipped} 个版本仅按目录名推断`);
		mergedRows.sort((left, right) => compareVersions(right.version, left.version));
		let activeRow = mergedRows.find((row) => row.active);
		if (!activeRow) {
			const chosen = await this.current(id, options.scope ?? "user").catch(() => void 0);
			const wanted = chosen ? parseVersion(chosen) : void 0;
			if (wanted) {
				activeRow = mergedRows.find((row) => {
					const value = parseVersion(row.version);
					return Boolean(value && compareVersions(value, wanted) === 0);
				});
				if (activeRow) activeRow.active = true;
			}
		}
		return {
			runtimeId: id,
			root: await this.root(spec),
			activePath,
			activeVersion: activeRow?.version || activeVersion || void 0,
			rows: mergedRows,
			conflicts: probe.conflicts,
			warnings
		};
	}
	/** Directory that wins for one runtime on the effective PATH. */
	async resolveOnPath(id, options = {}) {
		await this.loaded;
		const spec = this.spec(id);
		const probe = await this.pathProbe({
			runtimeIds: [id],
			sources: options.sources,
			roots: [],
			verify: options.verify !== false,
			scope: options.scope
		});
		const segment = probe.segments.find((row) => !row.duplicate && !row.companion && row.hits.some((hit) => hit.runtimeId === id && !hit.shadowed));
		if (segment) {
			const hit = segment.hits.find((row) => row.runtimeId === id);
			return {
				runtimeId: id,
				dir: segment.dir,
				exePath: join(segment.dir, hit.exe),
				version: hit.version,
				verified: hit.verified,
				source: "path",
				segmentIndex: segment.index,
				warnings: probe.warnings
			};
		}
		const home = await this.core().resolve(options.scope ?? "user").then((view) => view.values[keyId(spec.envKey)]?.value).catch(() => void 0);
		if (home) {
			const dir = await this.isDirectory(join(home, spec.binSubdir || "")) ? join(home, spec.binSubdir || "") : home;
			const hits = await matchExecutables(dir, [spec], WINDOWS);
			if (hits.length > 0) return {
				runtimeId: id,
				dir,
				exePath: join(dir, hits[0].exe),
				version: folderVersion(home) ?? parseVersion(home),
				verified: false,
				source: "env",
				warnings: probe.warnings
			};
		}
		return {
			runtimeId: id,
			verified: false,
			warnings: probe.warnings
		};
	}
	async safeReaddir(dir) {
		try {
			return await readdir(dir);
		} catch {
			return [];
		}
	}
	async isDirectory(path) {
		try {
			return (await stat(path)).isDirectory();
		} catch {
			return false;
		}
	}
	/** Detect the version that a binary reports. */
	async detect(id) {
		await this.loaded;
		const spec = this.spec(id);
		for (const version of await this.installedVersions(spec)) {
			const binary = await this.binaryPath(spec, version);
			if (!await this.exists(binary)) continue;
			try {
				const needsShell = WINDOWS && /\.(cmd|bat)$/i.test(binary);
				const command = needsShell ? process.env.ComSpec ?? "cmd.exe" : binary;
				const args = needsShell ? [
					"/d",
					"/s",
					"/c",
					`"${binary}" ${spec.versionArgs.map((arg) => `"${arg}"`).join(" ")}`
				] : spec.versionArgs;
				const { stdout, stderr } = await execFileAsync$1(command, args, {
					windowsHide: spec.probeHidden !== false,
					timeout: this.config.probeTimeoutMs,
					env: sanitizeEnv(process.env)
				});
				const raw = `${stdout} ${stderr}`.trim();
				const detected = parseVersion(raw);
				if (detected) return {
					version: detected,
					path: binary,
					raw
				};
			} catch {}
		}
		const onPath = await this.resolveOnPath(id, {
			verify: true,
			scope: "user"
		}).catch(() => void 0);
		if (onPath?.dir && onPath.version) return {
			version: onPath.version,
			path: onPath.exePath ?? onPath.dir,
			raw: onPath.version
		};
		const fromEnv = process.env[spec.envKey];
		if (fromEnv) {
			const detected = parseVersion(fromEnv);
			if (detected) return {
				version: detected,
				path: fromEnv,
				raw: fromEnv
			};
		}
	}
	/** Current version of a scope: live OS env for user/sys, then ledger/env key. */
	async currentWithOs(id, scope, preloaded) {
		const spec = this.spec(id);
		const scopeKind = scope.split(":", 1)[0];
		if (scopeKind === "user" || scopeKind === "sys") {
			const values = preloaded ?? await this.readOsScopeValues(scopeKind);
			if (values) {
				const fromOs = await this.versionFromEnvValues(spec, values);
				if (fromOs) return fromOs;
			}
		}
		const core = this.core();
		const managed = (await core.ledger(scope)).managed[id];
		if (managed) return this.versionOfSegment(managed);
		const value = (await core.resolve(scope)).values[keyId(spec.envKey)]?.value;
		return value ? parseVersion(value) ?? value : void 0;
	}
	/** Current version of a scope: live OS env for user/sys, then ledger/env key. */
	async current(id, scope) {
		return this.currentWithOs(id, scope);
	}
	/** Resolve several runtime ids in one scope while reading the OS env once. */
	async currentMany(ids, scope) {
		const scopeKind = scope.split(":", 1)[0];
		const preloaded = scopeKind === "user" || scopeKind === "sys" ? await this.readOsScopeValues(scopeKind) : void 0;
		const values = {};
		for (const id of ids) values[id] = await this.currentWithOs(id, scope, preloaded);
		return values;
	}
	/** Pin one runtime to an installed version; pass null to unlock. */
	async lockVersion(id, version) {
		await this.loaded;
		const spec = this.spec(id);
		const kind = await this.adapter(spec);
		if (version === null) {
			if (this.doc.locks) delete this.doc.locks[id];
			await this.saveDoc();
			this.emit("runtime/locked", {
				runtimeId: id,
				locked: null
			});
			return { runtimeId: id };
		}
		const requested = kind === "native" ? parseVersion(version) : version.trim();
		if (!requested || !isSafeVersion(requested)) throw new EnvError(ErrorCode.versionNotFound, `invalid version: ${version}`);
		const normalized = await this.canonicalVersion(spec, requested);
		if (!(await this.installedVersions(spec)).includes(normalized)) throw new EnvError(ErrorCode.versionNotFound, `${id} ${normalized} is not installed`);
		this.doc.locks ??= {};
		this.doc.locks[id] = normalized;
		await this.saveDoc();
		this.emit("runtime/locked", {
			runtimeId: id,
			locked: normalized
		});
		return {
			runtimeId: id,
			locked: normalized
		};
	}
	/** Current locks of every runtime. */
	async listLocks() {
		await this.loaded;
		return { ...this.doc.locks };
	}
	/** Resolve the portable lock path for a project directory. */
	lockPath(cwd, file) {
		const root = resolve(cwd);
		return file?.trim() ? resolve(root, file.trim()) : join(root, RUNTIME_LOCK_FILE);
	}
	/** Read and parse a lock file; a missing file is a normal preview state. */
	async readRuntimeLock(file) {
		let text;
		try {
			const info = await stat(file);
			if (!info.isFile()) throw new EnvError(ErrorCode.valueInvalid, `${file}: lock file is not a regular file`);
			if (info.size > 2097152) throw new EnvError(ErrorCode.valueInvalid, `${file}: lock file exceeds ${MAX_LOCK_BYTES} bytes`);
			text = await readFile(file, "utf8");
		} catch (error) {
			if (error instanceof EnvError) throw error;
			if (error.code === "ENOENT") return {
				found: false,
				warnings: [`lock file not found: ${file}`]
			};
			throw error;
		}
		try {
			return {
				found: true,
				lock: parseRuntimeLock(text),
				warnings: []
			};
		} catch (error) {
			throw new EnvError(ErrorCode.valueInvalid, `${file}: ${error.message}`);
		}
	}
	/** Persist install provenance; failure is a warning, never an install failure. */
	async recordInstall(id, version, record, onProgress) {
		this.doc.installs ??= {};
		this.doc.installs[id] ??= {};
		this.doc.installs[id][version] = {
			...record,
			...record.sha256 ? { sha256: record.sha256.toLowerCase() } : {},
			...record.sha512 ? { sha512: record.sha512.toLowerCase() } : {}
		};
		try {
			await this.saveDoc();
		} catch (error) {
			onProgress?.(`警告：安装来源写入失败，lock 导出将缺少校验和：${error.message}`);
		}
	}
	/** Compare a lock entry with the recorded local install. */
	lockChecksum(entry, record) {
		if (!entry.sha256 && !entry.sha512) return "missing";
		if (!record || !record.sha256 && !record.sha512) return "unknown";
		const checks = [];
		if (entry.sha256 && record.sha256) checks.push(entry.sha256 === record.sha256);
		if (entry.sha512 && record.sha512) checks.push(entry.sha512 === record.sha512);
		if (checks.length === 0) return "unknown";
		return checks.every(Boolean) ? "match" : "mismatch";
	}
	/**
	* Export a portable lock for the versions currently selected in one scope.
	* Checksums come from the install provenance, so the result stays usable
	* offline; missing provenance is reported instead of silently fabricated.
	*/
	async exportRuntimeLock(options) {
		await this.loaded;
		const file = this.lockPath(options.cwd, options.file);
		const scope = options.scope?.trim() || "project";
		const requested = [...new Set((options.runtimes ?? []).map((id) => id.trim()).filter(Boolean))];
		const ids = requested.length ? requested : await this.chosen();
		const warnings = [];
		const runtimes = [];
		for (const id of ids) {
			let spec;
			try {
				spec = this.spec(id);
			} catch (error) {
				warnings.push(`${id}: ${error.message}`);
				continue;
			}
			const current = await this.current(id, scope).catch(() => void 0);
			if (!current) {
				warnings.push(`${id}: ${scope} 没有当前版本，已跳过`);
				continue;
			}
			if (!(await this.installedVersions(spec)).includes(current)) {
				warnings.push(`${id} ${current}: 当前版本不在安装目录，已跳过`);
				continue;
			}
			const record = this.doc.installs?.[id]?.[current];
			const adapter = await this.adapter(spec).catch(() => record?.adapter ?? (spec.adapter === "auto" ? "native" : spec.adapter) ?? "native");
			runtimes.push({
				id,
				adapter,
				version: current,
				...record?.sourceId ? { sourceId: record.sourceId } : {},
				...record?.url ? { url: record.url } : {},
				...record?.sha256 ? { sha256: record.sha256 } : {},
				...record?.sha512 ? { sha512: record.sha512 } : {},
				...record?.installedAt ? { installedAt: record.installedAt } : {}
			});
			if (!record?.sourceId) warnings.push(`${id} ${current}: 缺少安装来源`);
			if (!record?.sha256 && !record?.sha512) warnings.push(`${id} ${current}: 缺少校验和，lock 无法证明归档完整性`);
		}
		const lock = {
			schema: "dsh-env-runtime-lock",
			version: 1,
			generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
			runtimes
		};
		let written = false;
		if (options.write === true) {
			let same = false;
			let existing;
			try {
				existing = parseRuntimeLock(await readFile(file, "utf8"));
			} catch {}
			if (existing && JSON.stringify(existing.runtimes) === JSON.stringify(lock.runtimes)) lock.generatedAt = existing.generatedAt;
			const text = serializeRuntimeLock(lock);
			if (existing) same = serializeRuntimeLock(existing) === text;
			if (!same) {
				await mkdir(dirname(file), { recursive: true });
				const tmp = `${file}.tmp-${randomUUID().slice(0, 8)}`;
				await writeFile(tmp, text, { mode: 384 });
				await rename(tmp, file);
				written = true;
			}
		}
		return {
			file,
			lock,
			written,
			warnings
		};
	}
	/** Resolve one lock entry against installed versions and the install ledger. */
	async lockRow(entry, scope) {
		let spec;
		try {
			spec = this.spec(entry.id);
		} catch (error) {
			return {
				...entry,
				installed: false,
				checksum: "unknown",
				action: "missing-runtime",
				note: error.message
			};
		}
		const isInstalled = (await this.installedVersions(spec)).includes(entry.version);
		const current = await this.current(entry.id, scope).catch(() => void 0);
		const record = this.doc.installs?.[entry.id]?.[entry.version];
		const checksum = this.lockChecksum(entry, record);
		let action;
		if (checksum === "mismatch") action = "checksum-mismatch";
		else if (!isInstalled) action = "install";
		else if (current !== entry.version) action = "switch";
		else action = "ok";
		return {
			...entry,
			installed: isInstalled,
			...current ? { current } : {},
			checksum,
			action,
			...action === "checksum-mismatch" ? { note: "本地安装记录与 lock 校验和不一致" } : {},
			...action === "install" ? { note: `未安装 ${entry.version}` } : {},
			...action === "switch" ? { note: `当前为 ${current ?? "未设置"}` } : {}
		};
	}
	/** Verify a lock file without changing any runtime or scope. */
	async verifyRuntimeLock(options) {
		await this.loaded;
		const file = this.lockPath(options.cwd, options.file);
		const read = await this.readRuntimeLock(file);
		if (!read.found || !read.lock) return {
			file,
			found: false,
			runtimes: [],
			warnings: read.warnings
		};
		const scope = options.scope?.trim() || "project";
		const runtimes = [];
		const warnings = [...read.warnings];
		for (const entry of read.lock.runtimes) {
			const row = await this.lockRow(entry, scope);
			runtimes.push(row);
			if (row.checksum === "missing") warnings.push(`${entry.id}: lock 未包含校验和`);
			if (row.checksum === "unknown") warnings.push(`${entry.id}: 本地没有校验和记录，无法验证归档`);
			if (row.action === "missing-runtime") warnings.push(`${entry.id}: 未配置该运行时族`);
			if (row.action === "checksum-mismatch") warnings.push(`${entry.id}: 本地安装记录与 lock 校验和不一致`);
		}
		return {
			file,
			found: true,
			lock: read.lock,
			runtimes,
			warnings
		};
	}
	/**
	* Apply a lock file. `apply:false` is a preview. Exact installs use the
	* recorded source and checksum; `strict` refuses any row that cannot be
	* verified before the first write.
	*/
	async applyRuntimeLock(options) {
		const verification = await this.verifyRuntimeLock(options);
		const applied = [];
		const skipped = [];
		if (options.apply !== true) return {
			...verification,
			applied,
			skipped
		};
		const scope = options.scope?.trim() || "project";
		if (options.strict === true) {
			const blocked = verification.runtimes.filter((row) => row.action === "missing-runtime" || row.action === "checksum-mismatch" || row.checksum === "unknown" || row.checksum === "missing");
			if (blocked.length > 0) {
				const mismatch = blocked.some((row) => row.action === "checksum-mismatch");
				const detail = blocked.map((row) => `${row.id} ${row.version} (${row.action}/${row.checksum})`).join(", ");
				throw new EnvError(mismatch ? ErrorCode.checksumMismatch : ErrorCode.verifyFailed, `strict lock verification refused: ${detail}`);
			}
		}
		for (const row of verification.runtimes) {
			if (row.action === "checksum-mismatch" || row.action === "missing-runtime") {
				skipped.push({
					runtimeId: row.id,
					version: row.version,
					reason: row.note ?? row.action
				});
				continue;
			}
			if (row.action === "ok") {
				skipped.push({
					runtimeId: row.id,
					version: row.version,
					reason: "已是目标版本"
				});
				continue;
			}
			let installedNow = row.installed;
			if (row.action === "install") {
				let installSource = row.sourceId;
				if (installSource) {
					let configured = false;
					try {
						configured = this.sourcesFor(this.spec(row.id)).some((source) => source.id === installSource);
					} catch {}
					if (!configured) {
						if (!row.sha256 && !row.sha512) {
							skipped.push({
								runtimeId: row.id,
								version: row.version,
								reason: `目标机没有源 ${installSource}，且 lock 没有校验和，无法安全回退`
							});
							continue;
						}
						verification.warnings.push(`${row.id} ${row.version}: 目标机没有源 ${installSource}，改按 lock 校验和尝试其他源`);
						installSource = void 0;
					}
				}
				try {
					await this.install(row.id, row.version, installSource, void 0, void 0, {
						...installSource ? { sourceId: installSource } : {},
						...row.sha256 ? { sha256: row.sha256 } : {},
						...row.sha512 ? { sha512: row.sha512 } : {}
					});
					installedNow = true;
				} catch (error) {
					skipped.push({
						runtimeId: row.id,
						version: row.version,
						reason: error.message
					});
					continue;
				}
			}
			try {
				await this.use(row.id, row.version, scope, {
					force: options.force === true,
					actor: "tool:runtime_lockfile"
				});
				applied.push({
					runtimeId: row.id,
					version: row.version,
					scope,
					installed: installedNow
				});
			} catch (error) {
				skipped.push({
					runtimeId: row.id,
					version: row.version,
					reason: error.message
				});
			}
		}
		return {
			...verification,
			applied,
			skipped
		};
	}
	/** Add a custom source and persist it. */
	async addSource(runtimeId, source) {
		await this.loaded;
		const next = normalizeSourceInput(runtimeId, source, this.spec(runtimeId).sources);
		const userSources = this.doc.sources[runtimeId] ?? [];
		this.doc.sources[runtimeId] = [...userSources.filter((item) => item.id !== source.id), next];
		await this.saveDoc();
		this.sourceIndex.invalidate(runtimeId);
		this.emit("runtime/source-added", {
			runtimeId,
			source: next
		});
		return next;
	}
	/** Remove one user-added source; built-in sources must be changed in Config. */
	async removeSource(runtimeId, sourceId) {
		await this.loaded;
		if (this.spec(runtimeId).sources.some((item) => item.id === sourceId)) throw new EnvError(ErrorCode.valueInvalid, `source ${sourceId} is built into ${runtimeId}; change it in Config`);
		const current = this.doc.sources[runtimeId] ?? [];
		const next = current.filter((item) => item.id !== sourceId);
		if (next.length === current.length) throw new EnvError(ErrorCode.valueInvalid, `source ${sourceId} not found for ${runtimeId}`);
		if (next.length > 0) this.doc.sources[runtimeId] = next;
		else delete this.doc.sources[runtimeId];
		this.sourceIndex.forgetSequences(runtimeId, sourceId);
		await this.saveDoc();
		this.sourceIndex.invalidate(runtimeId);
		this.emit("runtime/source-removed", {
			runtimeId,
			sourceId
		});
		return {
			runtimeId,
			sourceId,
			removed: true
		};
	}
	/**
	* Probe every source of one runtime and record each successful index
	* round-trip latency (EMA) for the latency-aware source score.
	*/
	async testSources(runtimeId, sourceId) {
		await this.loaded;
		const spec = this.spec(runtimeId);
		const sources = this.sourcesFor(spec).filter((item) => !sourceId || item.id === sourceId);
		const rows = [];
		for (const source of sources) rows.push(await this.sourceIndex.probe(runtimeId, source));
		return rows;
	}
	core() {
		const core = this.ctx.envCore;
		if (!core) throw new EnvError(ErrorCode.stateInconsistent, "envCore service is not available");
		return core;
	}
	async exists(path) {
		try {
			await stat(path);
			return true;
		} catch {
			return false;
		}
	}
	emit(name, payload) {
		try {
			this.ctx.emit?.(name, payload);
		} catch {}
	}
};
// src/index.ts
/** Plugin name used in logs. */
const name = "dsh-env-runtime";
/** The runtime manager writes through the engine. */
const inject = ["envCore"];
/** Mount the runtime manager service. */
function apply(ctx, config) {
	configureSettings(ctx, "dsh-env-runtime: settings page");
	const service = new EnvRuntimeService(ctx, config);
	ctx.effect(() => () => {
		service.dispose();
	}, "dsh-env-runtime: lifecycle");
}
export { ADAPTER_COMMAND_ENV_KEYS, ADAPTER_IDS, ADAPTER_KINDS, Config, EnvRuntimeService, INDEX_MANIFEST_SCHEMA, INDEX_MANIFEST_VERSION, MANIFEST_MAX_VALIDITY_MS, MAX_HTML_INDEX_ANCHORS, MAX_SIGNATURE_KEYS, MAX_SOURCE_INDEX_BYTES, MAX_SOURCE_INDEX_ROWS, MAX_SOURCE_SIGNATURE_BYTES, METRIC_NAMES, PATH_SCOPES, REMOVE_RETRIES, REMOVE_RETRY_DELAY_MS, RUNTIME_LOCK_FILE, RUNTIME_LOCK_SCHEMA, RUNTIME_LOCK_VERSION, RuntimeJobs, SOURCE_FORMATS, SOURCE_SIGNATURE_ALGORITHMS, SOURCE_SIGNATURE_FORMATS, VERSION_FILE_FORMATS, VERSION_FILE_PREVIEW_BYTES, activeSignatureKeys, apply, assertContainedSymlinks, assertSafeEntryName, cleanPathSegment, compareVersions, download, exeDirOf, exeNames, exeSubdirOf, expandPathValue, extractArchive, fetchIndex, folderVersion, indexManifestMessage, inject, isDiskFullError, isFatalTransferError, isSourceFormat, localWriteError, matchExecutables, metricsAuditRows, metricsSnapshot, name, parseIndex, parseRuntimeLock, parseSignaturePublicKey, parseVersion, parseVersionFile, parseVersionName, partialPath, pipeResponseToFile, probeDirectory, probePath, publishPartial, recordMetric, removeFile, removeTree, renderPathSegment, resetMetrics, runVersionCommand, scanVersionFiles, selectVersion, serializeRuntimeLock, sha256File, signatureKeyList, signatureUrlFor, sortVersions, sweepCache, sweepPartials, symlinkEscapes, verifySourceSignature, verifySourceSignatureBytes };
