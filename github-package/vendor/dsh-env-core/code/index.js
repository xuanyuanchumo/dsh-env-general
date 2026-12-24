import { HarnessError } from "@deepseek-ai/dsh-llm";
import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import { existsSync, readFileSync, rmSync, statSync, watch } from "node:fs";
import Schema from "@deepseek-ai/schemastery";
import { appendFile, mkdir, open, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute as isAbsolute$1, join, relative, resolve, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { Service } from "@deepseek-ai/cordis";
import { execFile } from "node:child_process";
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
// src/errors.ts
/** Stable failure codes of dsh-env-general. */
const ErrorCode = {
	scopeNotFound: "E_SCOPE_NOT_FOUND",
	scopeNotWritable: "E_SCOPE_NOT_WRITABLE",
	conflictRevision: "E_CONFLICT_REVISION",
	strategyInvalid: "E_STRATEGY_INVALID",
	valueInvalid: "E_VALUE_INVALID",
	unsafeWrite: "E_UNSAFE_WRITE",
	planExpired: "E_PLAN_EXPIRED",
	secretUnavailable: "E_SECRET_UNAVAILABLE",
	referenceCycle: "E_REFERENCE_CYCLE",
	elevationRequired: "E_ELEVATION_REQUIRED",
	providerFailed: "E_PROVIDER_FAILED",
	verifyFailed: "E_VERIFY_FAILED",
	checksumMismatch: "E_CHECKSUM_MISMATCH",
	checksumRequired: "E_CHECKSUM_REQUIRED",
	signatureInvalid: "E_SIGNATURE_INVALID",
	archiveUnsafe: "E_ARCHIVE_UNSAFE",
	network: "E_NETWORK",
	versionNotFound: "E_VERSION_NOT_FOUND",
	versionLocked: "E_VERSION_LOCKED",
	diskFull: "E_DISK_FULL",
	journalGap: "E_JOURNAL_GAP",
	stateInconsistent: "E_STATE_INCONSISTENT",
	stateLocked: "E_STATE_LOCKED",
	snapshotMissing: "E_SNAPSHOT_MISSING",
	fsRemoveFailed: "E_FS_REMOVE_FAILED",
	fsWrite: "E_FS_WRITE_FAILED",
	hostIncompatible: "E_HOST_INCOMPATIBLE",
	aborted: "E_ABORTED"
};
/** Error type shared by every dsh-env-general package. */
var EnvError = class extends HarnessError {
	/** Structured, non-secret context for UI or callers that must decide. */
	details;
	constructor(code, message, options) {
		super(message, code, options);
		this.name = "EnvError";
		if (options?.details !== void 0) this.details = options.details;
	}
};
/** True when the value is an EnvError carrying a stable code. */
function isEnvError(value) {
	return value instanceof EnvError;
}
// src/session.ts
/**
* The host can run several sessions in one process. Project activation is a
* session-local pointer even though the project scopes themselves are shared;
* this storage lets the tool layer tell the service which session is calling
* without adding a session parameter to every public method.
*/
const sessions = new AsyncLocalStorage();
/** Run one operation with the calling session attached, if the host supplied one. */
function runWithSession(session, run) {
	return session ? sessions.run(session, run) : run();
}
/** Session attached to the current asynchronous operation, if any. */
function currentSession() {
	return sessions.getStore();
}
// src/live-config.ts
function isVolatile(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) && typeof value.get === "function";
}
/**
* Return a read-through view of a plugin config.
*
* Every property access resolves volatile leaves to their current snapshot.
* The proxy is cached per source object, so nested objects keep identity while
* the values below them remain live. Config objects contain only data; class
* instances and functions are intentionally not re-wrapped.
*/
function liveConfig(config) {
	const wrapped = /* @__PURE__ */ new WeakMap();
	const wrap = (value) => {
		if (isVolatile(value)) return wrap(value.get());
		if (value === null || typeof value !== "object") return value;
		const known = wrapped.get(value);
		if (known) return known;
		const proxy = new Proxy(value, { get(target, key, receiver) {
			return wrap(Reflect.get(target, key, receiver));
		} });
		wrapped.set(value, proxy);
		return proxy;
	};
	return wrap(config);
}
/**
* Ask the host to project this plugin's volatile config fields into a settings
* page. Registration is optional: CLI/headless hosts and older DSH builds do
* not expose `ctx.settings`, and a missing settings page must never prevent
* the plugin from loading. The effect owns the registration so hot reload
* releases the namespace before the next mount claims it.
*/
function configureSettings(ctx, label) {
	const host = ctx;
	const settings = host?.get?.("settings", false);
	if (typeof settings?.configure !== "function") return;
	const register = () => {
		try {
			const dispose = settings.configure({ auto: true });
			return typeof dispose === "function" ? dispose : () => {};
		} catch {
			return () => {};
		}
	};
	if (typeof host?.effect === "function") try {
		host.effect(register, label);
		return;
	} catch {}
	register();
}
function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}
/**
* Profile entry id owned by the calling plugin context. The host exposes the
* entry on the fiber; older embeddings may only carry `options.id`.
*/
function ownSettingsNamespace(ctx) {
	const fiber = ctx?.fiber;
	const optionId = fiber?.entry?.options?.id;
	if (typeof optionId === "string" && optionId.length > 0) return optionId;
	const entryId = fiber?.entry?.id;
	if (typeof entryId !== "string" || entryId.length === 0) return void 0;
	const separator = entryId.lastIndexOf(":");
	return separator >= 0 ? entryId.slice(separator + 1) : entryId;
}
/**
* Persist selected volatile fields of this plugin through DSH settings.
*
* The host `ctx.settings` service is optional: headless and older hosts may
* not expose it. A missing service, an unexposed namespace (nested include) or
* a plugin without volatile fields returns a structured reason instead of
* throwing, so a settings-page convenience never breaks a tool call. A stale
* revision is retried once with the fresh descriptor.
*/
async function updateOwnVolatileSettings(ctx, patch) {
	const keys = Object.keys(patch).filter((key) => patch[key] !== void 0);
	if (keys.length === 0) return {
		updated: false,
		reason: "empty_patch"
	};
	const settings = ctx?.get?.("settings", false);
	if (typeof settings?.mutate !== "function" || typeof settings.describe !== "function") return {
		updated: false,
		reason: "host_settings_unavailable"
	};
	const namespace = ownSettingsNamespace(ctx);
	if (!namespace) return {
		updated: false,
		reason: "namespace_unavailable"
	};
	let descriptor;
	try {
		descriptor = settings.describe().find((row) => row?.ns === namespace);
	} catch (error) {
		return {
			updated: false,
			namespace,
			reason: "settings_describe_failed",
			message: messageOf(error)
		};
	}
	if (!descriptor) return {
		updated: false,
		namespace,
		reason: "namespace_not_exposed"
	};
	const ops = keys.map((key) => ({
		op: "set",
		path: [key],
		value: patch[key]
	}));
	const revisionOf = (row) => typeof row?.revision === "number" ? row.revision : void 0;
	try {
		await settings.mutate(namespace, ops, revisionOf(descriptor));
		return {
			updated: true,
			namespace
		};
	} catch (error) {
		const message = messageOf(error);
		if (!(error?.code === "SETTINGS_CONFLICT" || /changed since it was read/u.test(message))) return {
			updated: false,
			namespace,
			reason: "settings_write_failed",
			message
		};
		try {
			const fresh = settings.describe().find((row) => row?.ns === namespace);
			await settings.mutate(namespace, ops, revisionOf(fresh));
			return {
				updated: true,
				namespace,
				reason: "revision_refreshed"
			};
		} catch (retryError) {
			return {
				updated: false,
				namespace,
				reason: "settings_conflict",
				conflict: true,
				message: messageOf(retryError)
			};
		}
	}
}
// src/host-contract.ts
/**
* Host capability contract.
*
* A plugin can only rely on the host surface it can observe. Version ranges are
* a proxy for that surface: they are useful for install-time refusal below a
* tested floor, but an upper bound would make every future host release a
* deliberate re-release of this plugin even when nothing it uses changed.
*
* This module therefore describes *capabilities*, not versions. The declared
* `engines.dsh` range keeps the floor and leaves the upper bound open; the
* report below tells the user which host tier is running, which optional
* services are absent, and what that costs. Behaviour never branches on the
* version number — only on the probes — so an unlisted 0.4.x host keeps
* working while the report says it is unverified.
*
* @module dsh-env-core/host-contract
*/
/** Hosts this release executed against in CI or on a real desktop. */
const VERIFIED_HOSTS = [
	"0.2.3-alpha.4",
	"0.3.0-rc.1",
	"0.3.0-rc.2",
	"0.3.0-rc.4"
];
/** Host minor lines covered by the forward matrix without execution. */
const FORWARD_HOST_LINES = [{
	major: 0,
	minor: 3
}];
/** Lowest host version the plugin declares support for. */
const HOST_FLOOR = "0.2.3-alpha.2";
/** Environment keys a host may use to publish its exact version. */
const VERSION_ENV_KEYS = [
	"DSH_VERSION",
	"DSH_HOST_VERSION",
	"DSH_CLI_VERSION"
];
/** Packages whose manifest version identifies the running host when resolvable. */
const VERSION_PACKAGES = ["@deepseek-ai/dsh-app-boot/package.json", "@deepseek-ai/dsh/package.json"];
function isRecord$2(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
/**
* Read the exact host version without importing host code.
*
* Order: explicit environment keys, then a resolvable host manifest. Desktop
* builds bundle their packages, and CLI profiles may not carry them, so an
* absent answer is normal and only makes the tier `unverified`.
*/
function readHostVersion(env = process.env, resolve = (name) => createRequire(import.meta.url).resolve(name)) {
	for (const key of VERSION_ENV_KEYS) {
		const value = env[key]?.trim();
		if (value && isVersionLike(value)) return value;
	}
	for (const name of VERSION_PACKAGES) try {
		const manifest = JSON.parse(readFileSync(resolve(name), "utf8"));
		if (typeof manifest.version === "string" && isVersionLike(manifest.version)) return manifest.version;
	} catch {}
}
/** Whether a string looks like a SemVer release or prerelease. */
function isVersionLike(value) {
	return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.test(value);
}
/** Numeric major/minor of one version, or undefined when unparsable. */
function lineOf(version) {
	const match = /^(\d+)\.(\d+)\./u.exec(version);
	if (!match) return void 0;
	return {
		major: Number(match[1]),
		minor: Number(match[2])
	};
}
/** Classify an exact host version into the compatibility tier. */
function hostTierOf(version) {
	if (!version) return "unverified";
	if (VERIFIED_HOSTS.includes(version)) return "verified";
	const line = lineOf(version);
	if (line && FORWARD_HOST_LINES.some((item) => item.major === line.major && item.minor === line.minor)) return "forward";
	return "unverified";
}
/** Read one optional service without letting a throwing getter escape. */
function serviceOf(host, name) {
	try {
		return host.get?.(name, false);
	} catch {
		return;
	}
}
/**
* Probe the host surface.
*
* @param ctx Cordis context of the mounting plugin.
* @param options Required capability ids beyond the always-required Cordis
*   primitives, plus an injectable version reader for tests.
* @returns The report; never throws, so a probe can run on every call.
*/
function probeHostContract(ctx, options = {}) {
	const host = isRecord$2(ctx) ? ctx : {};
	const required = /* @__PURE__ */ new Set(["cordis", ...options.required ?? []]);
	const version = readHostVersion(options.env, options.resolve);
	const storage = serviceOf(host, "storage");
	const settings = serviceOf(host, "settings");
	const credentials = serviceOf(host, "credentials");
	const approval = serviceOf(host, "approval");
	const directory = serviceOf(host, "workingDirectory");
	const tools = serviceOf(host, "tools");
	const launchEnvironment = serviceOf(host, "launchEnvironment");
	const capabilities = [
		{
			id: "cordis",
			required: required.has("cordis"),
			ok: typeof host.get === "function" && typeof host.effect === "function" && typeof host.on === "function",
			detail: "ctx.get / ctx.effect / ctx.on"
		},
		{
			id: "storage",
			required: required.has("storage"),
			ok: typeof storage?.backend?.get === "function",
			detail: "ctx.storage.backend.get(name)"
		},
		{
			id: "settings",
			required: required.has("settings"),
			ok: typeof settings?.configure === "function",
			detail: "ctx.settings.configure({ auto: true })"
		},
		{
			id: "credentials",
			required: required.has("credentials"),
			ok: typeof credentials?.resolve === "function" && typeof credentials.set === "function" && typeof credentials.unset === "function",
			detail: "ctx.credentials resolve/set/unset"
		},
		{
			id: "approval",
			required: required.has("approval"),
			ok: typeof approval?.request === "function",
			detail: "ctx.approval.request({ agent, toolName, reason })"
		},
		{
			id: "workingDirectory",
			required: required.has("workingDirectory"),
			ok: typeof directory?.get === "function",
			detail: "ctx.workingDirectory.get(session)"
		},
		{
			id: "tools",
			required: required.has("tools"),
			ok: typeof tools?.register === "function",
			detail: "ctx.tools.register(definition)"
		},
		{
			id: "launchEnvironment",
			required: required.has("launchEnvironment"),
			ok: typeof launchEnvironment?.get === "function" || typeof launchEnvironment?.getFrom === "function",
			detail: "ctx.launchEnvironment get/getFrom"
		}
	];
	const missing = capabilities.filter((row) => row.required && !row.ok).map((row) => row.id);
	const degraded = capabilities.filter((row) => !row.required && !row.ok).map((row) => row.id);
	const tier = hostTierOf(version);
	const notes = [];
	if (!version) notes.push("宿主版本不可见；按能力探测运行，未声明具体版本。");
	else if (tier === "unverified") notes.push(`宿主 ${version} 不在实测矩阵内；按能力探测继续运行，缺失能力会列在 degraded。`);
	if (degraded.length > 0) notes.push(`可选能力缺失：${degraded.join(", ")}；相关功能会以明确错误降级。`);
	return {
		...version === void 0 ? {} : { version },
		tier,
		capabilities,
		missing,
		degraded,
		notes,
		checkedAt: (options.now ?? (() => /* @__PURE__ */ new Date()))().toISOString()
	};
}
/** One-line summary for logs and health payloads. */
function hostContractSummary(report) {
	const version = report.version ?? "unknown";
	const degraded = report.degraded.length === 0 ? "" : `; degraded ${report.degraded.join(",")}`;
	return `host ${version} (${report.tier})${degraded}`;
}
/**
* Stop mounting when a required capability is missing.
*
* Only required rows throw: an absent optional service must degrade instead.
* The message names the probe and the remedy so a future host rename is
* diagnosed in one line instead of an obscure constructor failure.
*/
function assertHostContract(report) {
	if (report.missing.length === 0) return;
	const detail = report.capabilities.filter((row) => row.required && !row.ok).map((row) => `${row.id} (${row.detail})`).join("; ");
	throw new EnvError(ErrorCode.hostIncompatible, `dsh-env requires host capabilities that are missing: ${detail}. The running host may be newer than this plugin; update dsh-env-general or report the host version.`, { details: report });
}
// src/path.ts
/** PATH helpers shared by the engine and the system writers. */
/** True when running on Windows. */
function isWindowsPlatform() {
	return process.platform === "win32";
}
/** Canonical key used for comparisons. Windows names are case-insensitive. */
function keyId(key, windows = isWindowsPlatform()) {
	return windows ? key.toUpperCase() : key;
}
/** True when the key denotes PATH on this platform. */
function isPathKey(key, windows = isWindowsPlatform()) {
	return keyId(key, windows) === "PATH";
}
/** Split a PATH value into segments, dropping empty segments. */
function splitPath(value, windows = isWindowsPlatform()) {
	const sep = windows ? ";" : ":";
	return value.split(sep).map((part) => part.trim()).filter((part) => part.length > 0);
}
/** Join segments into one PATH value. */
function joinPath(segments, windows = isWindowsPlatform()) {
	return segments.join(windows ? ";" : ":");
}
/** Normalize one segment for equality checks: quotes, trailing separators, case. */
function normalizeSegment(segment, windows = isWindowsPlatform()) {
	let value = segment.trim();
	if (windows && value.length > 1 && value.startsWith("\"") && value.endsWith("\"")) value = value.slice(1, -1).trim();
	while (value.length > 1 && (value.endsWith("\\") || value.endsWith("/"))) value = value.slice(0, -1);
	return windows ? value.toLowerCase() : value;
}
/** Reconcile a PATH value with the segments this plugin owns. */
function reconcilePath(current, nextManaged, previousManaged, position = "prepend", windows = isWindowsPlatform()) {
	const currentSegments = splitPath(current, windows);
	const unwanted = new Set(previousManaged.map((s) => normalizeSegment(s, windows)));
	const nextKeys = new Set(nextManaged.map((s) => normalizeSegment(s, windows)));
	const kept = currentSegments.filter((segment) => {
		const key = normalizeSegment(segment, windows);
		return !unwanted.has(key) && !nextKeys.has(key);
	});
	const added = [];
	const managedClean = [];
	for (const segment of nextManaged) {
		const key = normalizeSegment(segment, windows);
		if (managedClean.some((s) => normalizeSegment(s, windows) === key)) continue;
		managedClean.push(segment);
		if (!currentSegments.some((s) => normalizeSegment(s, windows) === key)) added.push(segment);
	}
	const segments = position === "prepend" ? [...managedClean, ...kept] : [...kept, ...managedClean];
	const removed = currentSegments.filter((segment) => {
		const key = normalizeSegment(segment, windows);
		return unwanted.has(key) && !nextKeys.has(key);
	});
	return {
		value: joinPath(segments, windows),
		segments,
		removed,
		added
	};
}
/** Render segments for display without leaking unrelated values. */
function previewPath(value, windows = isWindowsPlatform()) {
	const segments = splitPath(value, windows);
	if (segments.length <= 6) return value;
	return `${segments.slice(0, 6).join(windows ? ";" : ":")}${windows ? ";" : ":"}…`;
}
// src/service-contract.ts
/** True for the session layer and every `session:<name>` node. */
function isSessionScope(id) {
	return id === "session" || id.startsWith("session:");
}
/** Build the per-layer view used by the provenance panel. */
function buildLayerChain(layers, key, reveal) {
	const wanted = keyId(key);
	const rows = layers.map(({ scope, entries }) => {
		let best;
		for (const entry of Object.values(entries)) {
			if (keyId(entry.key) !== wanted) continue;
			if (!best || entry.priority > best.priority || entry.priority === best.priority && entry.updatedAt > best.updatedAt) best = entry;
		}
		return {
			scope,
			entry: best
		};
	});
	let lastMask = -1;
	let lastPathReplace = -1;
	for (let index = 0; index < rows.length; index += 1) {
		const entry = rows[index]?.entry;
		if (entry?.strategy === "mask") lastMask = index;
		if (wanted === "PATH" && entry?.strategy === "replace") lastPathReplace = index;
	}
	const isPath = wanted === "PATH";
	const lastReset = Math.max(lastMask, lastPathReplace);
	let winner = -1;
	if (!isPath) for (let index = lastMask + 1; index < rows.length; index += 1) {
		const entry = rows[index]?.entry;
		if (entry && entry.strategy !== "mask") winner = index;
	}
	return rows.map(({ scope, entry }, index) => {
		if (!entry) return {
			scope,
			present: false,
			masked: false,
			state: "absent"
		};
		const masked = entry.kind === "secret" && !reveal;
		const state = entry.strategy === "mask" ? "masked" : index < lastReset ? "shadowed" : isPath ? entry.strategy === "replace" ? "winner" : "composed" : index === winner ? "winner" : "shadowed";
		return {
			scope,
			present: true,
			kind: entry.kind,
			masked,
			value: masked ? "****" : entry.value,
			strategy: entry.strategy,
			priority: entry.priority,
			updatedAt: entry.updatedAt,
			updatedBy: entry.updatedBy,
			state
		};
	});
}
/**
* Shared change marker written after every durable commit. Hosts that keep the
* state in a KV unit leave no `state.json` on disk; the panel still needs one
* backend-agnostic file whose metadata says "re-read your models".
*/
const CHANGE_MARKER = ".dsh-env-change.json";
/** Schemastery schema of {@link Config}. */
const Config = Schema.object({
	dataDir: Schema.string(),
	storageBackend: Schema.string().default("json"),
	defaultProjectFile: Schema.string().default(".dshenv.toml"),
	planTtlMs: Schema.natural().default(6e5).volatile().description("Plan lifetime in milliseconds"),
	maxSnapshots: Schema.natural().default(5).volatile().description("Snapshot files kept per scope"),
	journalLimit: Schema.natural().default(1e3).volatile().description("Journal records kept in memory"),
	journalMaxSegments: Schema.natural().default(50).volatile().description("Archived journal segments kept on disk"),
	journalRetentionDays: Schema.natural().default(30).volatile().description("Journal archive retention in days (0 disables the age check)"),
	journalFsync: Schema.boolean().default(false),
	auditArchive: Schema.boolean().default(true).volatile().description("Append journal records to an independent monthly audit archive"),
	allowSystemWrite: Schema.boolean().default(false),
	activeProfile: Schema.string().volatile().description("Named profile inserted into scope chains"),
	activeSession: Schema.string().volatile().description("Named session inserted into project chains"),
	autoProjectActivation: Schema.boolean().default(true),
	singleWriter: Schema.boolean().default(true)
});
const TRACE_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/u;
const LOG_FILE_PATTERN = /^logs\/plugin-\d{4}-\d{2}-\d{2}\.ndjson$/u;
const FAILURE_FILE_PATTERN = /^audit\/failures-\d{4}-\d{2}\.ndjson$/u;
/** Generate a short, log-safe trace id. */
function createTraceId() {
	return randomUUID().replace(/-/gu, "").slice(0, 16);
}
/** Return a valid supplied trace id or a fresh one. */
function normalizeTraceId(value) {
	return typeof value === "string" && TRACE_PATTERN.test(value) ? value : createTraceId();
}
/** True for a syntactically valid trace id. */
function isTraceId(value) {
	return typeof value === "string" && TRACE_PATTERN.test(value);
}
/**
* Normalize free text for logs: collapse control characters and newlines,
* mask common credential shapes, and enforce a hard character bound.
*/
function sanitizeDiagnosticText(value, max = 240) {
	const limit = Math.max(24, Math.trunc(max));
	let text = typeof value === "string" ? value : String(value ?? "");
	let scrubbed = "";
	for (const char of text) {
		const code = char.codePointAt(0) ?? 0;
		scrubbed += code === 127 || code === 8232 || code === 8233 || code < 32 && code !== 9 && code !== 10 && code !== 13 ? " " : char;
	}
	text = scrubbed;
	text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/giu, "Bearer [redacted]");
	text = text.replace(/(^|[^A-Za-z0-9_.-])((?:[A-Za-z0-9_.-]*[_.-])?(?:authorization|token|secret|password|passwd|secret[_-]?key|(?:api|access|private)[_-]?key(?:[_-]?id)?|cookie|credential))(["']?\s*[:=]\s*)(?!Bearer \[redacted\])(?:Bearer\s+[A-Za-z0-9._~+/=-]+|"[^"]*"|'[^']*'|[^\s,;]+)/giu, "$1$2$3[redacted]");
	text = text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/giu, "$1[redacted]@");
	text = text.replace(/\s+/gu, " ").trim();
	if (text.length > limit) text = `${text.slice(0, limit - 3)}...`;
	return text;
}
function safeField(value, fallback, max) {
	const text = sanitizeDiagnosticText(value, max);
	return text.length > 0 ? text : fallback;
}
function optionalField(value, max) {
	if (value === void 0 || value === null) return void 0;
	const text = sanitizeDiagnosticText(value, max);
	return text.length > 0 ? text : void 0;
}
function safeKeys(keys) {
	if (!keys || keys.length === 0) return void 0;
	const out = [];
	for (const key of keys.slice(0, 20)) {
		const cleaned = optionalField(key, 80);
		if (cleaned !== void 0 && !out.includes(cleaned)) out.push(cleaned);
	}
	return out.length > 0 ? out : void 0;
}
/** One diagnostic entry after normalization, omitting empty optional fields. */
function normalizeEntry(input, ts) {
	const entry = {
		ts,
		level: input.level === "error" || input.level === "info" ? input.level : "warn",
		event: safeField(input.event, "event", 80)
	};
	const source = optionalField(input.source, 40);
	const op = optionalField(input.op, 120);
	const traceId = typeof input.traceId === "string" && TRACE_PATTERN.test(input.traceId) ? input.traceId : void 0;
	const code = optionalField(input.code, 64);
	const scope = optionalField(input.scope, 80);
	const keys = safeKeys(input.keys);
	const message = optionalField(input.message, 240);
	if (source) entry.source = source;
	if (op) entry.op = op;
	if (traceId) entry.traceId = traceId;
	if (code) entry.code = code;
	if (scope) entry.scope = scope;
	if (keys) entry.keys = keys;
	if (message) entry.message = message;
	return entry;
}
// src/diagnostics.ts
/**
* Bounded, redacted runtime diagnostics for dsh-env-general.
*
* Two append-only streams complement the state journal:
* - `logs/plugin-YYYY-MM-DD.ndjson`: operator-facing plugin diagnostic events.
* - `audit/failures-YYYY-MM.ndjson`: rejected/failed operations with stable
*   codes and trace ids, never variable values.
*
* Memory and disk queues are bounded. Write failures are reported through a
* small error ring and retried with backoff; they never throw into business
* calls. `dispose()` clears retry timers and awaits only the in-flight append
* so plugin teardown stays fast.
* @module dsh-env-core/diagnostics
*/
/**
* File-backed sink rooted at the plugin data directory. Paths are constant
* internal names validated segment-by-segment; new files are created 0600
* (0700 parent directory) and `durable` adds an fsync for journal-grade disks.
*/
var FileDiagnosticSink = class {
	root;
	constructor(root) {
		this.root = root;
	}
	resolve(name) {
		const parts = name.split("/");
		if (parts.length === 0 || parts.some((part) => part.length === 0 || part === "." || part === ".." || !/^[A-Za-z0-9._-]+$/u.test(part))) throw new Error("invalid diagnostic path");
		return join(this.root, ...parts);
	}
	async append(name, text, options = {}) {
		const file = this.resolve(name);
		await mkdir(dirname(file), {
			recursive: true,
			mode: 448
		});
		const handle = await open(file, "a", 384);
		try {
			await handle.writeFile(text, "utf8");
			if (options.durable === true) await handle.sync();
		} finally {
			await handle.close();
		}
	}
	async list(prefix) {
		const clean = prefix.replace(/\/+$/u, "");
		const dir = this.resolve(clean);
		try {
			return (await readdir(dir)).filter((name) => /^[A-Za-z0-9._-]+$/u.test(name)).map((name) => `${clean}/${name}`);
		} catch (error) {
			if (error.code === "ENOENT") return [];
			throw error;
		}
	}
	async delete(name) {
		await unlink(this.resolve(name));
	}
};
/**
* In-memory rings plus bounded asynchronous append queues for logs and failure
* audit. Storage is injected through `getBlobs()` because the engine may
* switch from the file store to a host KV backend during initialization.
*/
var CoreDiagnostics = class {
	options;
	logs = [];
	failures = [];
	logErrors = [];
	failureErrors = [];
	queue = [];
	writeChain = Promise.resolve();
	retryTimer;
	retryAttempt = 0;
	disposed = false;
	dropped = 0;
	now;
	getSink;
	constructor(options = {}) {
		this.options = options;
		this.now = options.now ?? (() => /* @__PURE__ */ new Date());
		this.getSink = options.getSink;
	}
	timestamp() {
		const date = this.now();
		return Number.isNaN(date.getTime()) ? (/* @__PURE__ */ new Date()).toISOString() : date.toISOString();
	}
	dayName() {
		return `logs/plugin-${this.timestamp().slice(0, 10)}.ndjson`;
	}
	monthName() {
		return `audit/failures-${this.timestamp().slice(0, 7)}.ndjson`;
	}
	clearRetry() {
		if (this.retryTimer !== void 0) {
			clearTimeout(this.retryTimer);
			this.retryTimer = void 0;
		}
	}
	scheduleWrite() {
		this.writeChain = this.writeChain.then(() => this.flushQueue());
	}
	enqueue(item) {
		if (this.disposed) return;
		this.queue.push(item);
		const overflow = this.queue.length - 200;
		if (overflow > 0) {
			this.queue.splice(0, overflow);
			this.dropped += overflow;
		}
		this.scheduleWrite();
	}
	/** Record one diagnostic event in memory and schedule a bounded append. */
	record(input) {
		const entry = normalizeEntry(input, this.timestamp());
		this.logs.push(entry);
		if (this.logs.length > 200) this.logs.shift();
		try {
			this.options.onEntry?.(entry);
		} catch {}
		this.enqueue({
			name: this.dayName(),
			line: `${JSON.stringify(entry)}\n`
		});
		return { ...entry };
	}
	/**
	* Record one failed/rejected operation. Values are never accepted here:
	* callers pass only metadata, stable code, sanitized message and keys.
	*/
	recordFailure(input) {
		const traceId = normalizeTraceId(input.traceId);
		const record = {
			ts: this.timestamp(),
			traceId,
			source: safeField(input.source, "core", 40),
			op: safeField(input.op, "operation", 120),
			code: safeField(input.code, "E_PROVIDER_FAILED", 64),
			message: safeField(input.message, "operation failed", 240)
		};
		const scope = optionalField(input.scope, 80);
		const keys = safeKeys(input.keys);
		if (scope) record.scope = scope;
		if (keys) record.keys = keys;
		this.failures.push(record);
		if (this.failures.length > 50) this.failures.shift();
		this.record({
			level: input.level ?? "warn",
			event: "failure",
			source: record.source,
			op: record.op,
			traceId: record.traceId,
			code: record.code,
			scope: record.scope,
			keys: record.keys,
			message: record.message
		});
		this.enqueue({
			name: this.monthName(),
			line: `${JSON.stringify(record)}\n`
		});
		return {
			...record,
			...record.keys ? { keys: [...record.keys] } : {}
		};
	}
	/** Recent in-memory diagnostic entries, oldest first. */
	recentLogs(limit = 20) {
		const count = Math.max(1, Math.min(200, Math.trunc(limit)));
		return this.logs.slice(-count).map((entry) => ({
			...entry,
			...entry.keys ? { keys: [...entry.keys] } : {}
		}));
	}
	/** Recent in-memory failure audit records, oldest first. */
	recentFailures(limit = 20) {
		const count = Math.max(1, Math.min(50, Math.trunc(limit)));
		return this.failures.slice(-count).map((record) => ({
			...record,
			...record.keys ? { keys: [...record.keys] } : {}
		}));
	}
	/** Compact health projection for `/health` and diagnostics tools. */
	summary() {
		let available = false;
		try {
			available = typeof this.getSink?.()?.append === "function";
		} catch (error) {
			this.pushError("logs/", safeField(error instanceof Error ? error.message : String(error), "diagnostic sink failed", 180));
		}
		const lastFailure = this.failures.at(-1);
		return {
			recentFailures: this.failures.length,
			...lastFailure ? { lastFailure: {
				...lastFailure,
				...lastFailure.keys ? { keys: [...lastFailure.keys] } : {}
			} } : {},
			dropped: this.dropped,
			logPersistence: {
				available,
				errors: this.logErrors.length,
				...this.logErrors.length > 0 ? { lastError: this.logErrors.at(-1) } : {},
				recentErrors: [...this.logErrors]
			},
			failureAudit: {
				available,
				errors: this.failureErrors.length,
				...this.failureErrors.length > 0 ? { lastError: this.failureErrors.at(-1) } : {},
				recentErrors: [...this.failureErrors]
			}
		};
	}
	pushError(name, message) {
		const sink = name.startsWith("audit/failures-") ? this.failureErrors : this.logErrors;
		sink.push(message);
		if (sink.length > 10) sink.shift();
	}
	scheduleRetry() {
		if (this.disposed || this.retryTimer !== void 0) return;
		const delay = Math.min(6e4, 1e3 * 2 ** Math.min(this.retryAttempt, 5));
		this.retryAttempt += 1;
		this.retryTimer = setTimeout(() => {
			this.retryTimer = void 0;
			if (this.disposed) return;
			this.scheduleWrite();
		}, delay);
		this.retryTimer.unref?.();
	}
	/**
	* Flush one bounded batch. Unexpected sink failures (for example a sink
	* getter that throws) are contained so the write chain never rejects.
	*/
	async flushQueue() {
		try {
			await this.flushQueueStep();
		} catch (error) {
			const message = safeField(error instanceof Error ? error.message : String(error), "diagnostic append failed", 180);
			this.pushError("logs/", message);
			this.scheduleRetry();
		}
	}
	/** Flush at most one bounded batch, requeueing failed lines for retry. */
	async flushQueueStep() {
		if (this.disposed || this.queue.length === 0) return;
		const sink = this.getSink?.();
		const append = sink?.append?.bind(sink);
		if (!append) {
			this.queue.length = 0;
			return;
		}
		const batch = this.queue.splice(0, 100);
		const groups = [];
		for (const item of batch) {
			const last = groups.at(-1);
			if (last && last.name === item.name) last.items.push(item);
			else groups.push({
				name: item.name,
				items: [item]
			});
		}
		for (let index = 0; index < groups.length; index += 1) {
			const group = groups[index];
			try {
				await append(group.name, group.items.map((item) => item.line).join(""), { durable: this.options.durable === true });
			} catch (error) {
				const message = safeField(error instanceof Error ? error.message : String(error), "diagnostic append failed", 180);
				this.pushError(group.name, message);
				const remaining = [...group.items];
				for (let next = index + 1; next < groups.length; next += 1) remaining.push(...groups[next].items);
				const combined = [...remaining, ...this.queue];
				const overflow = combined.length - 200;
				if (overflow > 0) {
					combined.splice(0, overflow);
					this.dropped += overflow;
				}
				this.queue = combined;
				this.scheduleRetry();
				return;
			}
		}
		this.retryAttempt = 0;
		this.clearRetry();
		if (this.queue.length > 0 && !this.disposed) this.scheduleWrite();
	}
	/** Wait for the current append chain; useful for tests and orderly shutdown. */
	async flush() {
		await this.writeChain;
	}
	/** Keep the newest daily log files and delete older ones (best effort). */
	async pruneLogs(keep = 7) {
		const sink = this.getSink?.();
		if (!sink?.delete) return;
		try {
			const files = (await sink.list("logs")).filter((name) => LOG_FILE_PATTERN.test(name)).sort();
			for (const name of files.slice(0, Math.max(0, files.length - Math.max(1, keep)))) await sink.delete(name);
		} catch (error) {
			this.pushError("logs/", safeField(error instanceof Error ? error.message : String(error), "log prune failed", 180));
		}
	}
	/** Keep the newest monthly failure audit files and delete older ones (best effort). */
	async pruneFailures(keep = 12) {
		const sink = this.getSink?.();
		if (!sink?.delete) return;
		try {
			const files = (await sink.list("audit")).filter((name) => FAILURE_FILE_PATTERN.test(name)).sort();
			for (const name of files.slice(0, Math.max(0, files.length - Math.max(1, keep)))) await sink.delete(name);
		} catch (error) {
			this.pushError("audit/failures-prune", safeField(error instanceof Error ? error.message : String(error), "audit prune failed", 180));
		}
	}
	/**
	* Stop accepting new writes, cancel retry timers, and wait for an in-flight
	* append without blocking host teardown on optional diagnostic I/O.
	*/
	async dispose() {
		this.disposed = true;
		this.clearRetry();
		await this.writeChain;
	}
};
// src/serial.ts
/**
* Minimal promise queue used to serialize state commits. JavaScript is
* single-threaded, but an `await` inside a commit lets a second caller read the
* same plan before the first one removes it. One queue per service keeps the
* revision, journal and snapshot writes in one order without blocking reads.
*/
var SerialQueue = class {
	tail = Promise.resolve();
	run(task) {
		const next = this.tail.then(task, task);
		this.tail = next.then(() => void 0, () => void 0);
		return next;
	}
};
// src/scopes.ts
/** Fixed precedence of scope kinds; later layers win. */
const SCOPE_ORDER = [
	"sys",
	"user",
	"dshGlobal",
	"profile",
	"session",
	"project"
];
/** Root scopes every state starts with; parents form the precedence chain. */
const ROOT_SCOPES = [
	{
		id: "sys",
		kind: "sys",
		label: "System",
		readOnly: true
	},
	{
		id: "user",
		kind: "user",
		label: "User",
		parent: "sys"
	},
	{
		id: "dshGlobal",
		kind: "dshGlobal",
		label: "DSH global",
		parent: "user"
	}
];
/** Split a scope id into kind and name. */
function parseScopeId(id) {
	const trimmed = id.trim();
	const idx = trimmed.indexOf(":");
	if (idx === -1) {
		if (SCOPE_ORDER.includes(trimmed)) return { kind: trimmed };
		throw new EnvError(ErrorCode.scopeNotFound, `unknown scope: ${id}`);
	}
	const kind = trimmed.slice(0, idx);
	const name = trimmed.slice(idx + 1);
	if (!SCOPE_ORDER.includes(kind) || name.length === 0) throw new EnvError(ErrorCode.scopeNotFound, `unknown scope: ${id}`);
	return {
		kind,
		name
	};
}
/** Canonical form of a scope id. */
function normalizeScopeId(id) {
	const { kind, name } = parseScopeId(id);
	return name === void 0 ? kind : `${kind}:${name}`;
}
/** Rank of a scope kind inside the precedence order. */
function scopeRank(kind) {
	const rank = SCOPE_ORDER.indexOf(kind);
	if (rank < 0) throw new EnvError(ErrorCode.scopeNotFound, `unknown scope kind: ${kind}`);
	return rank;
}
/** Build a fresh root state. */
function createState() {
	const scopes = {};
	const entries = {};
	const revisions = {};
	const ledgers = {};
	for (const node of ROOT_SCOPES) {
		scopes[node.id] = { ...node };
		entries[node.id] = {};
		revisions[node.id] = 0;
		ledgers[node.id] = {
			managed: {},
			order: []
		};
	}
	return {
		version: 1,
		scopes,
		entries,
		revisions,
		ledgers,
		snapshots: {},
		plans: {},
		journal: [],
		journalSegments: {},
		seq: 0
	};
}
/** Ensure a scope exists, creating it below its kind parent. */
function ensureScope(state, id) {
	const scopeId = normalizeScopeId(id);
	const existing = state.scopes[scopeId];
	if (existing) return existing;
	const { kind, name } = parseScopeId(scopeId);
	let parent;
	for (let i = scopeRank(kind) - 1; i >= 0; i -= 1) {
		const candidate = SCOPE_ORDER[i];
		if (candidate === void 0) continue;
		if (state.scopes[candidate]) {
			parent = candidate;
			break;
		}
	}
	const node = {
		id: scopeId,
		kind,
		label: name ?? kind,
		parent,
		readOnly: kind === "sys"
	};
	state.scopes[scopeId] = node;
	state.entries[scopeId] = {};
	state.revisions[scopeId] = 0;
	state.ledgers[scopeId] = {
		managed: {},
		order: []
	};
	return node;
}
/**
* Resolve the UI-facing `project` alias to the project activated from the
* nearest `.dshenv.toml`. A named scope stays addressable as `project:<name>`;
* without an active project the bare scope remains the generic fallback.
*/
function resolveScopeId(state, id, activeProject = state.activeProject) {
	const normalized = normalizeScopeId(id);
	if (normalized === "project" && activeProject?.scope) return normalizeScopeId(activeProject.scope);
	return normalized;
}
/** Accept `desktop` or `profile:desktop` for an active scope name. */
function qualify(kind, value) {
	const trimmed = value.trim();
	return trimmed.includes(":") ? trimmed : `${kind}:${trimmed}`;
}
/** Ordered ancestry from the weakest existing root to the scope itself. */
function scopeChain(state, id, active = {}) {
	const target = ensureScope(state, normalizeScopeId(id));
	const chain = [target];
	let cursor = target.parent;
	const seen = /* @__PURE__ */ new Set([target.id]);
	while (cursor) {
		if (seen.has(cursor)) break;
		seen.add(cursor);
		const node = state.scopes[cursor];
		if (!node) break;
		chain.push(node);
		cursor = node.parent;
	}
	const ordered = chain.reverse();
	const insert = (kind, value) => {
		if (!value) return;
		const node = ensureScope(state, qualify(kind, value));
		if (ordered.some((item) => item.id === node.id)) return;
		const rank = scopeRank(kind);
		const index = ordered.findIndex((item) => scopeRank(item.kind) >= rank);
		if (index < 0) ordered.push(node);
		else ordered.splice(index, 0, node);
	};
	const targetRank = scopeRank(target.kind);
	if (targetRank > scopeRank("profile") || target.id === "profile") insert("profile", active.profile);
	if (targetRank > scopeRank("session") || target.id === "session") insert("session", active.session);
	return ordered;
}
// src/plan.ts
const KEY_RE$1 = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_VALUE_BYTES = 32767;
/** Strategies the merge model understands. */
const STRATEGIES = [
	"replace",
	"prepend",
	"append",
	"mask"
];
/** Entry kinds the merge model understands. */
const ENV_KINDS = [
	"string",
	"path",
	"secret",
	"ref"
];
/** True when a stored value can be used as a merge strategy. */
function isStrategy(value) {
	return typeof value === "string" && STRATEGIES.includes(value);
}
/** True when a stored value can be used as an entry kind. */
function isEnvKind(value) {
	return typeof value === "string" && ENV_KINDS.includes(value);
}
/** True when `key` is a portable environment variable name. */
function isValidKey(key) {
	return typeof key === "string" && KEY_RE$1.test(key);
}
/** True when `value` fits the single-line environment contract. */
function isValidValue(value) {
	return typeof value === "string" && !value.includes("\0") && Buffer.byteLength(value, "utf8") <= MAX_VALUE_BYTES;
}
/** Validate and normalize an entry key. */
function validateKey(key) {
	if (!isValidKey(key)) throw new EnvError(ErrorCode.valueInvalid, `invalid environment variable name: ${key}`);
	return key;
}
/** Validate a value against size and NUL constraints. */
function validateValue(value) {
	if (typeof value !== "string") throw new EnvError(ErrorCode.valueInvalid, "value must be a string");
	if (value.includes("\0")) throw new EnvError(ErrorCode.valueInvalid, "value must not contain NUL");
	if (Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES) throw new EnvError(ErrorCode.valueInvalid, `value exceeds ${MAX_VALUE_BYTES} bytes`);
	return value;
}
/**
* Build one entry from user input.
*
* Validation happens here, at the single write boundary, so a malformed
* strategy/kind can never reach `resolveLayers`: an unknown strategy would
* otherwise make every read of that scope throw and poison the whole scope.
*/
function createEntry(key, value, options = {}) {
	const normalizedKey = validateKey(key);
	const normalizedValue = validateValue(value);
	const strategy = options.strategy ?? "replace";
	const kind = options.kind ?? "string";
	if (!isStrategy(strategy)) throw new EnvError(ErrorCode.strategyInvalid, `unknown strategy ${JSON.stringify(String(strategy))}; use ${STRATEGIES.join(", ")}`);
	if (!isEnvKind(kind)) throw new EnvError(ErrorCode.valueInvalid, `unknown entry kind ${JSON.stringify(String(kind))}; use ${ENV_KINDS.join(", ")}`);
	if ((strategy === "prepend" || strategy === "append") && keyId(normalizedKey) !== "PATH") throw new EnvError(ErrorCode.strategyInvalid, `strategy ${strategy} is only valid for PATH; use replace or mask for ${normalizedKey}`);
	const priority = options.priority ?? 0;
	if (!Number.isSafeInteger(priority)) throw new EnvError(ErrorCode.valueInvalid, `priority must be a safe integer, got ${priority}`);
	return {
		key: normalizedKey,
		value: normalizedValue,
		kind,
		strategy,
		priority,
		updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
		updatedBy: options.actor ?? "tool"
	};
}
/** Apply plan operations to one scope's entries, returning a new map. */
function applyOps(entries, ops) {
	const next = { ...entries };
	for (const op of ops) if (op.op === "set") {
		for (const key of Object.keys(next)) if (key !== op.entry.key && keyId(key) === keyId(op.entry.key)) delete next[key];
		next[op.entry.key] = op.entry;
	} else if (op.exact) delete next[op.key];
	else for (const key of Object.keys(next)) if (keyId(key) === keyId(op.key)) delete next[key];
	return next;
}
function isSecret(value) {
	return value?.secret === true || value?.kind === "secret";
}
/** Compare two resolved value maps. */
function diffValues(before, after) {
	const keys = /* @__PURE__ */ new Set([...before.keys(), ...after.keys()]);
	const items = [];
	for (const id of [...keys].sort()) {
		const a = before.get(id);
		const b = after.get(id);
		if (a && !b) items.push({
			key: a.key,
			action: "remove",
			before: isSecret(a) ? "****" : a.value,
			masked: isSecret(a)
		});
		else if (!a && b) items.push({
			key: b.key,
			action: "add",
			after: isSecret(b) ? "****" : b.value,
			masked: isSecret(b)
		});
		else if (a && b) {
			const masked = isSecret(a) || isSecret(b);
			const before = masked ? "****" : a.value;
			const after = masked ? "****" : b.value;
			items.push(a.value === b.value ? {
				key: b.key,
				action: "unchanged",
				before,
				after,
				masked
			} : {
				key: b.key,
				action: "update",
				before,
				after,
				masked
			});
		}
	}
	return items;
}
/** Create an immutable plan for a scope. `now` lets callers share one clock. */
function createPlan(state, scope, ops, diff, actor, ttlMs = 6e5, ledger, now = /* @__PURE__ */ new Date()) {
	return {
		id: randomUUID().replace(/-/g, "").slice(0, 22),
		scope,
		baseRevision: state.revisions[scope] ?? 0,
		createdAt: now.toISOString(),
		expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
		ops,
		diff,
		actor,
		...ledger ? { ledger } : {}
	};
}
// src/store-normalize.ts
const EPOCH = (/* @__PURE__ */ new Date(0)).toISOString();
function isRecord$1(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
/**
* Lenient counterpart of `createEntry` for documents written by older versions
* or edited by hand. Unknown enum values are coerced instead of rejected so a
* single bad field cannot make every read of the scope throw; the write path
* stays strict.
*/
function sanitizeEntry(raw, fallbackKey) {
	if (!isRecord$1(raw)) return void 0;
	const key = isValidKey(raw.key) ? raw.key : isValidKey(fallbackKey) ? fallbackKey : void 0;
	if (!key) return void 0;
	let value;
	if (typeof raw.value === "string") value = raw.value;
	else if (raw.value === void 0 || raw.value === null) value = "";
	else value = String(raw.value);
	if (!isValidValue(value)) return void 0;
	const kind = isEnvKind(raw.kind) ? raw.kind : "string";
	let strategy = isStrategy(raw.strategy) ? raw.strategy : "replace";
	if ((strategy === "prepend" || strategy === "append") && keyId(key) !== "PATH") strategy = "replace";
	const priority = typeof raw.priority === "number" && Number.isSafeInteger(raw.priority) ? raw.priority : 0;
	if (raw.key === key && raw.value === value && raw.kind === kind && raw.strategy === strategy && raw.priority === priority && typeof raw.updatedAt === "string" && (raw.updatedBy === void 0 || typeof raw.updatedBy === "string")) return raw;
	const updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt : EPOCH;
	const updatedBy = typeof raw.updatedBy === "string" ? raw.updatedBy : void 0;
	return {
		key,
		value,
		kind,
		strategy,
		priority,
		updatedAt,
		...updatedBy === void 0 ? {} : { updatedBy }
	};
}
function sanitizeEntries(raw, fallback) {
	const result = { ...fallback };
	if (!isRecord$1(raw)) return result;
	for (const [scopeId, bucket] of Object.entries(raw)) {
		if (!isRecord$1(bucket)) continue;
		const entries = {};
		for (const [mapKey, value] of Object.entries(bucket)) {
			const entry = sanitizeEntry(value, mapKey);
			if (entry) entries[entry.key] = entry;
		}
		result[scopeId] = entries;
	}
	return result;
}
function stringArray(value) {
	return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}
/** Nearest existing weaker root of one scope kind. */
function nearestParent(kind, id, nodes) {
	for (let index = scopeRank(kind) - 1; index >= 0; index -= 1) {
		const candidate = SCOPE_ORDER[index];
		if (candidate && candidate !== id && nodes[candidate]) return candidate;
	}
}
/** Build a scope node from its id when the document omitted the node. */
function defaultNode(id, nodes) {
	let parsed;
	try {
		parsed = parseScopeId(id);
	} catch {
		return;
	}
	const parent = nearestParent(parsed.kind, id, nodes);
	return {
		id,
		kind: parsed.kind,
		label: parsed.name ?? parsed.kind,
		...parent === void 0 ? {} : { parent },
		readOnly: parsed.kind === "sys"
	};
}
function sanitizeNode(id, raw, fallback, nodes) {
	const base = fallback ?? defaultNode(id, nodes);
	if (!base) return void 0;
	if (!isRecord$1(raw)) return { ...base };
	const label = typeof raw.label === "string" && raw.label.length > 0 ? raw.label : base.label;
	const parent = typeof raw.parent === "string" && raw.parent !== id ? raw.parent : base.parent;
	const origin = typeof raw.origin === "string" ? raw.origin : base.origin;
	const globs = raw.globs === void 0 ? base.globs : stringArray(raw.globs);
	const managed = raw.managed === void 0 ? base.managed : stringArray(raw.managed);
	return {
		id,
		kind: base.kind,
		...label === void 0 ? {} : { label },
		...parent === void 0 ? {} : { parent },
		readOnly: base.kind === "sys" ? true : raw.readOnly === true,
		...origin === void 0 ? {} : { origin },
		...globs === void 0 ? {} : { globs },
		...managed === void 0 ? {} : { managed }
	};
}
function sanitizeLedger(raw, fallback) {
	if (!isRecord$1(raw)) return fallback;
	const managed = {};
	if (isRecord$1(raw.managed)) {
		for (const [id, segment] of Object.entries(raw.managed)) if (typeof segment === "string") managed[id] = segment;
	}
	return {
		managed,
		order: stringArray(raw.order)
	};
}
function sanitizeSnapshot(raw) {
	if (!isRecord$1(raw)) return void 0;
	if (typeof raw.ref !== "string" || typeof raw.scope !== "string") return void 0;
	if (typeof raw.createdAt !== "string") return void 0;
	const revision = typeof raw.revision === "number" && Number.isSafeInteger(raw.revision) ? raw.revision : 0;
	let entries;
	if (isRecord$1(raw.entries)) {
		entries = {};
		for (const [key, value] of Object.entries(raw.entries)) {
			const entry = sanitizeEntry(value, key);
			if (entry) entries[entry.key] = entry;
		}
	}
	const reason = raw.reason === "apply" || raw.reason === "rollback" || raw.reason === "external" ? raw.reason : void 0;
	return {
		ref: raw.ref,
		scope: raw.scope,
		revision,
		createdAt: raw.createdAt,
		...typeof raw.digest === "string" ? { digest: raw.digest } : {},
		...typeof raw.keyCount === "number" && Number.isSafeInteger(raw.keyCount) ? { keyCount: raw.keyCount } : {},
		...entries === void 0 ? {} : { entries },
		...isRecord$1(raw.ledger) ? { ledger: sanitizeLedger(raw.ledger, {
			managed: {},
			order: []
		}) } : {},
		...reason === void 0 ? {} : { reason }
	};
}
function sanitizeSegments(raw) {
	const result = {};
	if (!isRecord$1(raw)) return result;
	for (const [id, value] of Object.entries(raw)) {
		if (!isRecord$1(value)) continue;
		if (typeof value.from !== "number" || typeof value.to !== "number") continue;
		result[id] = {
			id: typeof value.id === "string" ? value.id : id,
			from: value.from,
			to: value.to,
			...typeof value.count === "number" && Number.isSafeInteger(value.count) ? { count: value.count } : {},
			...typeof value.file === "string" ? { file: value.file } : {},
			...Array.isArray(value.records) ? { records: value.records.filter((row) => isRecord$1(row) && typeof row.seq === "number" && Number.isSafeInteger(row.seq)) } : {}
		};
	}
	return result;
}
/**
* Keep only plans that still have the fields `prunePlans` and `apply` read.
* A hand-edited or partially written plan must not crash the first load.
*/
function sanitizePlans(raw) {
	const result = {};
	if (!isRecord$1(raw)) return result;
	for (const [id, plan] of Object.entries(raw)) {
		if (!isRecord$1(plan)) continue;
		if (typeof plan.id !== "string" || typeof plan.scope !== "string" || typeof plan.createdAt !== "string" || typeof plan.expiresAt !== "string" || !Array.isArray(plan.ops) || !Array.isArray(plan.diff)) continue;
		result[id] = {
			...plan,
			id: plan.id,
			scope: plan.scope,
			baseRevision: typeof plan.baseRevision === "number" && Number.isSafeInteger(plan.baseRevision) ? plan.baseRevision : 0,
			createdAt: plan.createdAt,
			expiresAt: plan.expiresAt,
			ops: plan.ops,
			diff: plan.diff,
			actor: typeof plan.actor === "string" ? plan.actor : "unknown"
		};
	}
	return result;
}
/** Normalize a parsed state so older documents keep loading. */
function normalizeState(raw) {
	const base = createState();
	if (!raw || typeof raw !== "object") return base;
	const input = raw;
	const scopes = {};
	const inputScopes = isRecord$1(input.scopes) ? input.scopes : {};
	for (const id of Object.keys({
		...base.scopes,
		...inputScopes
	})) {
		const sanitized = sanitizeNode(id, inputScopes[id], base.scopes[id], scopes);
		if (sanitized) scopes[id] = sanitized;
	}
	const inputEntries = isRecord$1(input.entries) ? input.entries : {};
	for (const id of Object.keys(inputEntries)) if (!scopes[id]) {
		const created = defaultNode(id, scopes);
		if (created) scopes[id] = created;
	}
	for (const node of Object.values(scopes)) {
		if (node.parent && !scopes[node.parent]) {
			const parent = nearestParent(node.kind, node.id, scopes);
			if (parent) node.parent = parent;
			else delete node.parent;
		}
		if (node.parent === node.id) delete node.parent;
	}
	if (scopes.sys) scopes.sys = {
		...scopes.sys,
		readOnly: true
	};
	const entries = sanitizeEntries(inputEntries, base.entries);
	const revisions = { ...base.revisions };
	if (isRecord$1(input.revisions)) for (const [id, revision] of Object.entries(input.revisions)) revisions[id] = typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0 ? revision : 0;
	const ledgers = { ...base.ledgers };
	if (isRecord$1(input.ledgers)) for (const [id, ledger] of Object.entries(input.ledgers)) ledgers[id] = sanitizeLedger(ledger, {
		managed: {},
		order: []
	});
	for (const id of Object.keys(scopes)) {
		entries[id] ??= {};
		revisions[id] ??= 0;
		ledgers[id] ??= {
			managed: {},
			order: []
		};
	}
	for (const id of Object.keys(entries)) {
		if (!scopes[id]) {
			delete entries[id];
			continue;
		}
		revisions[id] ??= 0;
		ledgers[id] ??= {
			managed: {},
			order: []
		};
	}
	const snapshots = {};
	if (isRecord$1(input.snapshots)) for (const [ref, snapshot] of Object.entries(input.snapshots)) {
		const sanitized = sanitizeSnapshot(snapshot);
		if (sanitized) snapshots[sanitized.ref || ref] = sanitized;
	}
	const journal = Array.isArray(input.journal) ? input.journal.filter(isRecord$1) : [];
	const highestSeq = journal.reduce((max, record) => isRecord$1(record) && typeof record.seq === "number" && Number.isSafeInteger(record.seq) ? Math.max(max, record.seq) : max, 0);
	const seq = typeof input.seq === "number" && Number.isSafeInteger(input.seq) && input.seq >= highestSeq ? input.seq : highestSeq;
	return {
		version: 1,
		scopes,
		entries,
		revisions,
		ledgers,
		snapshots,
		plans: sanitizePlans(input.plans),
		journal,
		journalSegments: sanitizeSegments(input.journalSegments),
		seq,
		activeProject: input.activeProject && typeof input.activeProject === "object" && typeof input.activeProject.scope === "string" && typeof input.activeProject.file === "string" && typeof input.activeProject.cwd === "string" && typeof input.activeProject.activatedAt === "string" ? {
			scope: input.activeProject.scope,
			file: input.activeProject.file,
			cwd: input.activeProject.cwd,
			activatedAt: input.activeProject.activatedAt
		} : void 0
	};
}
// src/store.ts
/**
* Flush one file with `fsync`. Directory handles are not syncable on Windows,
* so callers skip that half there and keep the file flush.
*/
async function syncFile(path) {
	const handle = await open(path, "r+");
	try {
		await handle.sync();
	} finally {
		await handle.close();
	}
}
/**
* Flush a directory entry after rename. Windows cannot flush a directory
* handle and returns `EPERM`; that is treated as an unsupported platform
* capability rather than a failed write.
*/
async function syncDirectory(path) {
	let handle;
	try {
		handle = await open(path, "r");
		await handle.sync();
	} catch (error) {
		const code = error.code;
		if (!code || ![
			"EACCES",
			"EBADF",
			"EINVAL",
			"EISDIR",
			"ENOTSUP",
			"EPERM"
		].includes(code)) throw error;
	} finally {
		await handle?.close();
	}
}
/** Write one string through an exclusive temporary file and an atomic rename. */
async function writeDurableFile(file, data, durable) {
	await mkdir(dirname(file), {
		recursive: true,
		mode: 448
	});
	const tmp = `${file}.tmp-${randomUUID().slice(0, 8)}`;
	try {
		await writeFile(tmp, data, { mode: 384 });
		if (durable) await syncFile(tmp);
		await rename(tmp, file);
		if (durable) await syncDirectory(dirname(file));
	} catch (error) {
		try {
			await rm(tmp, { force: true });
		} catch {}
		throw error;
	}
}
/** In-memory blobs for tests and previews. */
var MemoryBlobStore = class {
	entries = /* @__PURE__ */ new Map();
	async put(name, data) {
		this.entries.set(name, data);
	}
	async append(name, data) {
		this.entries.set(name, `${this.entries.get(name) ?? ""}${data}`);
	}
	async get(name) {
		return this.entries.get(name);
	}
	async delete(name) {
		this.entries.delete(name);
	}
	async list(prefix) {
		const head = `${prefix}/`;
		return [...this.entries.keys()].filter((name) => name.startsWith(head));
	}
};
/** Atomic files under `<data>/snapshots` and `<data>/journal`. */
var FileBlobStore = class {
	root;
	constructor(root) {
		this.root = root;
	}
	pathFor(name) {
		const parts = name.split("/");
		if (parts.some((part) => !part || part.includes("..") || part.includes("\\"))) throw new Error(`unsafe blob name: ${name}`);
		return join(this.root, ...parts);
	}
	async put(name, data, options = {}) {
		await writeDurableFile(this.pathFor(name), data, options.durable === true);
	}
	async append(name, data, options = {}) {
		const path = this.pathFor(name);
		await mkdir(dirname(path), {
			recursive: true,
			mode: 448
		});
		await appendFile(path, data, { mode: 384 });
		if (options.durable === true) await syncFile(path);
	}
	async get(name) {
		try {
			return await readFile(this.pathFor(name), "utf8");
		} catch (error) {
			if (error.code === "ENOENT") return void 0;
			throw error;
		}
	}
	async delete(name) {
		await rm(this.pathFor(name), { force: true });
	}
	async list(prefix) {
		try {
			return (await readdir(join(this.root, prefix))).filter((name) => !name.endsWith(".tmp") && !name.includes(".tmp-")).map((name) => `${prefix}/${name}`);
		} catch (error) {
			if (error.code === "ENOENT") return [];
			throw error;
		}
	}
};
/** Default data directory. */
function defaultDataDir() {
	const home = process.env.DSH_HOME?.trim();
	return join(home && home.length > 0 ? home : join(homedir(), ".dsh"), "env");
}
/** In-memory store used by tests and previews. */
var MemoryStateStore = class {
	state;
	blobs = new MemoryBlobStore();
	constructor(initial) {
		this.state = initial ?? createState();
	}
	async load() {
		return structuredClone(this.state);
	}
	async save(state) {
		this.state = structuredClone(state);
	}
};
/** Single-document JSON store with atomic replace. */
var FileStateStore = class {
	file;
	fsync;
	writes = Promise.resolve();
	blobs;
	constructor(dataDir = defaultDataDir(), options = {}) {
		this.file = join(dataDir, "state.json");
		this.fsync = options.fsync === true;
		this.blobs = new FileBlobStore(dataDir);
	}
	get path() {
		return this.file;
	}
	async load() {
		try {
			const text = await readFile(this.file, "utf8");
			return normalizeState(JSON.parse(text));
		} catch (error) {
			if (error.code === "ENOENT") return createState();
			throw error;
		}
	}
	async save(state) {
		const text = JSON.stringify(state, null, 2);
		const write = this.writes.then(() => writeDurableFile(this.file, text, this.fsync));
		this.writes = write.catch(() => void 0);
		await write;
	}
};
/** KV-backed store used when the host registers a storage backend. */
var KvStateStore = class {
	unit;
	blobs;
	constructor(unit, dataDir = defaultDataDir()) {
		this.unit = unit;
		this.blobs = new FileBlobStore(dataDir);
	}
	async load() {
		return normalizeState((await this.unit.loadAll()).tables.state?.main);
	}
	async save(state) {
		await this.unit.putRecord("state", "main", state);
	}
	async close() {
		await this.unit.close();
	}
};
/** Open the JSON storage unit when the host exposes `ctx.storage`. */
async function openKvStore(storage, backendName = "json", dataDir = defaultDataDir()) {
	try {
		const backend = storage.backend.get(backendName);
		if (!backend.kv) return void 0;
		return new KvStateStore(await backend.kv.open({
			name: "env_state",
			version: 1,
			tables: ["state"],
			hasGlobal: false,
			layout: "single"
		}), dataDir);
	} catch {
		return;
	}
}
// src/core-service-base.ts
var CoreServiceBase = class extends Service {
	config;
	store;
	blobs;
	/** Effective data directory. Public so the panel can watch the same files. */
	dataDir;
	state;
	now;
	initialized = false;
	initPromise;
	projectWatches = /* @__PURE__ */ new Map();
	/**
	* Session-local project pointers. `state.activeProject` remains the last
	* activation for the panel and for callers without a session, but a tool
	* call must never resolve `project` through another session's pointer.
	*/
	sessionProjects = /* @__PURE__ */ new WeakMap();
	/**
	* Live sessions by durable id, used by stateless panel HTTP requests. A
	* `WeakRef` keeps a closed session collectable while its activation still
	* owns a shared watcher or the panel hint.
	*/
	sessionRefs = /* @__PURE__ */ new Map();
	/**
	* Panel-only sessions that have no host object yet (or anymore). The stub
	* is kept stable so two panel requests for the same session share one
	* project pointer. The cap bounds memory from arbitrary header values.
	*/
	sessionStubs = /* @__PURE__ */ new Map();
	/** Session that wrote the current global panel hint; not persisted. */
	activeProjectOwner;
	journalChecked = false;
	journalDeletes = [];
	/** Serialized append-only audit writes; serialization prevents interleaving. */
	auditWrites = Promise.resolve();
	/** Highest journal sequence confirmed present in the audit archive. */
	auditArchivedSeq = 0;
	/** Records not yet confirmed archived; kept in seq order for prefix retries. */
	auditPending = [];
	/** True once the startup watermark scan completed (or append is unavailable). */
	auditRestored = false;
	auditRetryTimer;
	auditRetryAttempt = 0;
	auditDisposed = false;
	auditRetryMs;
	/** Recent archive failures; advisory and bounded to avoid unbounded memory. */
	auditErrors = [];
	/** Session-only human opt-in for machine-wide writes; never persisted. */
	machineWrite = false;
	/** Commits that mutate the state document run one at a time. */
	commits = new SerialQueue();
	/** Cross-process single-writer lease; absent for injected stores and opt-out. */
	ownerLease;
	/** True when the service owns the medium and may emit the change marker. */
	ownsStore;
	/** Bounded operational diagnostics and append-only failure audit. */
	diagnostics;
	diagnosticSink;
	initState = "starting";
	initError;
	markerWarned = false;
	constructor(ctx, config, deps = {}) {
		super(ctx, "envCore");
		this.config = liveConfig(config);
		this.now = deps.now ?? (() => /* @__PURE__ */ new Date());
		this.auditRetryMs = typeof deps.auditRetryMs === "number" && Number.isFinite(deps.auditRetryMs) ? Math.max(1, Math.min(6e4, Math.trunc(deps.auditRetryMs))) : 5e3;
		this.ownsStore = deps.store === void 0;
		const dataDir = config.dataDir ?? defaultDataDir();
		this.dataDir = dataDir;
		this.store = deps.store ?? new FileStateStore(dataDir, { fsync: config.journalFsync });
		this.blobs = this.store.blobs;
		this.diagnosticSink = deps.store !== void 0 && deps.persistDiagnostics !== true ? void 0 : new FileDiagnosticSink(this.dataDir);
		this.diagnostics = new CoreDiagnostics({
			now: this.now,
			getSink: () => this.diagnosticSink,
			durable: config.journalFsync === true,
			onEntry: (entry) => this.forwardDiagnostic(entry)
		});
		this.initPromise = this.init(deps.store !== void 0, config.storageBackend);
	}
	/** Mirror normalized diagnostic events to the optional host logger. */
	forwardDiagnostic(entry) {
		const logger = this.ctx.logger;
		const write = entry.level === "error" ? logger?.error : entry.level === "warn" ? logger?.warn : logger?.info;
		if (typeof write !== "function") return;
		const parts = [`dsh-env: ${entry.event}`];
		if (entry.code) parts.push(`[${entry.code}]`);
		if (entry.traceId) parts.push(`trace=${entry.traceId}`);
		const head = parts.join(" ");
		write.call(logger, entry.message ? `${head}: ${entry.message}` : head);
	}
	get entries() {
		return this.state.entries;
	}
};
// src/core-service-facade.ts
const CORE_SERVICE_DELEGATES = {
	lifecycle: [
		["init", "init"],
		["prunePlans", "prunePlans"],
		["purgeSessions", "purgeSessions"],
		["ready", "ready"],
		["healthSnapshot", "healthSnapshot"],
		["recordDiagnostic", "recordDiagnostic"],
		["recordFailure", "recordFailure"],
		["recentDiagnostics", "recentDiagnostics"],
		["recentFailures", "recentFailures"],
		["flushDiagnostics", "flushDiagnostics"],
		["machineWriteAllowed", "machineWriteAllowed"],
		["machineWriteEnabled", "machineWriteEnabled"],
		["setMachineWriteEnabled", "setMachineWriteEnabled"],
		["stamp", "stamp"],
		["persistableState", "persistableState"],
		["persist", "persist"],
		["dispose", "dispose"],
		["scopeId", "scopeId"]
	],
	projectWatch: [
		["activeScopes", "activeScopes"],
		["rememberSession", "rememberSession"],
		["sessionFor", "sessionFor"],
		["runInSession", "runInSession"],
		["liveWatchOwners", "liveWatchOwners"],
		["addWatchOwner", "addWatchOwner"],
		["releaseWatchOwner", "releaseWatchOwner"],
		["closeWatchIfUnowned", "closeWatchIfUnowned"],
		["activeProject", "activeProject"],
		["scopeInUse", "scopeInUse"],
		["isDescendantPath", "isDescendantPath"],
		["watchRootForRelease", "watchRootForRelease"],
		["releaseSubsumedWatches", "releaseSubsumedWatches"],
		["sameProjectRoot", "sameProjectRoot"],
		["refreshProject", "refreshProject"]
	],
	project: [
		["bindProject", "bindProject"],
		["projects", "projects"],
		["removeProject", "removeProject"],
		["removeProjectEntries", "removeProjectEntries"],
		["projectFor", "projectFor"],
		["discoverProject", "discoverProject"],
		["previewProjectActivation", "previewProjectActivation"],
		["currentProject", "currentProject"]
	],
	projectActivation: [
		["activateProject", "activateProject"],
		["watchProject", "watchProject"],
		["unwatchProject", "unwatchProject"],
		["deactivateProject", "deactivateProject"],
		["syncProjectDirectory", "syncProjectDirectory"]
	],
	values: [
		["revision", "revision"],
		["listScopes", "listScopes"],
		["resolve", "resolveService"],
		["list", "list"],
		["count", "count"],
		["toView", "toView"],
		["get", "get"],
		["layerChain", "layerChain"],
		["layersFor", "layersFor"],
		["diffFor", "diffFor"],
		["savePlan", "savePlan"],
		["snapshots", "snapshots"],
		["ledger", "ledger"],
		["diagnose", "diagnose"],
		["hostContract", "hostContract"],
		["export", "exportService"],
		["rawEntries", "rawEntries"],
		["resolvedMap", "resolvedMap"]
	],
	plans: [
		["discardPlan", "discardPlan"],
		["planSet", "planSet"],
		["planUnset", "planUnset"],
		["preview", "preview"],
		["planBatch", "planBatch"],
		["planOps", "planOps"],
		["importEnv", "importEnv"],
		["fixIssues", "fixIssues"],
		["planPath", "planPath"],
		["getPlan", "getPlan"]
	],
	journal: [
		["allJournal", "allJournal"],
		["validateJournal", "validateJournal"],
		["appendJournal", "appendJournal"],
		["queueAuditArchive", "queueAuditArchive"],
		["collectAuditPending", "collectAuditPending"],
		["acknowledgeAuditPending", "acknowledgeAuditPending"],
		["flushAuditArchive", "flushAuditArchive"],
		["recordAuditError", "recordAuditError"],
		["clearAuditRetry", "clearAuditRetry"],
		["scheduleAuditRetry", "scheduleAuditRetry"],
		["restoreAuditArchive", "restoreAuditArchive"],
		["auditArchiveErrors", "auditArchiveErrors"],
		["segmentJournal", "segmentJournal"],
		["pruneJournalSegments", "pruneJournalSegments"],
		["flushJournal", "flushJournal"],
		["deleteJournalFiles", "deleteJournalFiles"],
		["journal", "journal"],
		["recordReveal", "recordReveal"]
	],
	snapshots: [
		["snapshotBlob", "snapshotBlob"],
		["readSnapshot", "readSnapshot"],
		["prepareSnapshot", "prepareSnapshot"],
		["collectSnapshotBlobs", "collectSnapshotBlobs"],
		["rollback", "rollback"],
		["commitRollback", "commitRollback"]
	],
	apply: [
		["apply", "apply"],
		["commitPlan", "commitPlan"],
		["emit", "emit"],
		["fixPath", "fixPath"],
		["commitExternal", "commitExternal"],
		["commitExternalEntries", "commitExternalEntries"]
	]
};
// src/owner.ts
/** Name of the single-writer marker inside the data directory. */
const OWNER_LOCK_FILE = ".dsh-env.owner";
/** Process start time, used to tell a live owner from a reused pid. */
const PROCESS_STARTED_AT = Math.round(Date.now() - process.uptime() * 1e3);
/** A malformed marker is not stolen until it is clearly not a partial write. */
const INVALID_LOCK_GRACE_MS = 5e3;
/** Tolerance between Node's process.uptime() estimate and OS process creation. */
const PROCESS_START_TOLERANCE_MS = 5e3;
/** Bound for the rare OS process-start probe run while resolving a live marker. */
const PROCESS_PROBE_TIMEOUT_MS = 5e3;
const owners = /* @__PURE__ */ new Map();
const acquiring = /* @__PURE__ */ new Map();
/** Removals in flight; a reacquire must wait so it cannot reuse a dying marker. */
const releasing = /* @__PURE__ */ new Map();
let exitHookInstalled = false;
function ownerPath(dataDir) {
	return join(resolve(dataDir), OWNER_LOCK_FILE);
}
function newRecord() {
	return {
		pid: process.pid,
		startedAt: PROCESS_STARTED_AT,
		token: randomUUID(),
		createdAt: (/* @__PURE__ */ new Date()).toISOString()
	};
}
function isOwnerRecord(value) {
	if (!value || typeof value !== "object") return false;
	const record = value;
	return Number.isInteger(record.pid) && (record.pid ?? 0) > 0 && typeof record.startedAt === "number" && Number.isFinite(record.startedAt) && typeof record.token === "string" && record.token.length > 0 && typeof record.createdAt === "string";
}
function isSameProcess(record) {
	return record.pid === process.pid && Math.abs(record.startedAt - PROCESS_STARTED_AT) <= 2e3;
}
/** True when the pid still exists; `EPERM` means it exists but is not ours. */
function isProcessAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
}
function runProcessProbe(file, args) {
	return new Promise((resolve, reject) => {
		execFile(file, args, {
			encoding: "utf8",
			timeout: PROCESS_PROBE_TIMEOUT_MS,
			windowsHide: true,
			maxBuffer: 4096
		}, (error, stdout) => {
			if (error) reject(error);
			else resolve(stdout);
		});
	});
}
async function windowsProcessStartedAt(pid) {
	const root = process.env.SystemRoot ?? "C:\\Windows";
	const stdout = await runProcessProbe(join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), [
		"-NoLogo",
		"-NoProfile",
		"-NonInteractive",
		"-Command",
		`$p = [System.Diagnostics.Process]::GetProcessById(${pid}); if ($p) { $p.StartTime.ToUniversalTime().ToString("o") }`
	]);
	const startedAt = Date.parse(stdout.trim());
	return Number.isFinite(startedAt) ? startedAt : void 0;
}
async function linuxProcessStartedAt(pid) {
	const stat = await readFile(`/proc/${pid}/stat`, "utf8");
	const close = stat.lastIndexOf(")");
	if (close < 0) return void 0;
	const fields = stat.slice(close + 2).split(" ");
	const ticks = Number(fields[19]);
	const uptime = Number((await readFile("/proc/uptime", "utf8")).split(" ")[0]);
	if (!Number.isFinite(ticks) || !Number.isFinite(uptime)) return void 0;
	return Date.now() - (uptime - ticks / 100) * 1e3;
}
async function posixPsProcessStartedAt(pid) {
	const stdout = await runProcessProbe("ps", [
		"-o",
		"lstart=",
		"-p",
		String(pid)
	]);
	const startedAt = Date.parse(stdout.trim());
	return Number.isFinite(startedAt) ? startedAt : void 0;
}
/**
* Best-effort OS start time (epoch milliseconds) for a live pid. When the
* probe cannot tell (unsupported platform, timeout, permissions), callers must
* stay conservative and treat the marker as live.
*/
async function probeProcessStartedAt(pid) {
	try {
		if (process.platform === "win32") return await windowsProcessStartedAt(pid);
		if (process.platform === "linux") return await linuxProcessStartedAt(pid);
		return await posixPsProcessStartedAt(pid);
	} catch {
		return;
	}
}
function processStartMatches(recorded, actual) {
	return Number.isFinite(actual) && Math.abs(actual - recorded) <= PROCESS_START_TOLERANCE_MS;
}
async function observe(path) {
	let text;
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return { kind: "missing" };
		throw error;
	}
	try {
		const parsed = JSON.parse(text);
		if (isOwnerRecord(parsed)) return {
			kind: "record",
			record: parsed
		};
	} catch {}
	try {
		const info = await stat(path);
		return {
			kind: "invalid",
			ageMs: Math.max(0, Date.now() - info.mtimeMs)
		};
	} catch (error) {
		if (error.code === "ENOENT") return { kind: "missing" };
		throw error;
	}
}
async function isStale(observation, probe) {
	if (observation.kind === "missing") return true;
	if (observation.kind === "invalid") return observation.ageMs > INVALID_LOCK_GRACE_MS;
	const { record } = observation;
	if (isSameProcess(record) || !isProcessAlive(record.pid)) return true;
	let actual;
	try {
		actual = await probe(record.pid);
	} catch {
		return false;
	}
	if (actual === void 0) return false;
	return !processStartMatches(record.startedAt, actual);
}
function lockedError(path, record, cause) {
	const owner = record ? `pid ${record.pid}, started ${new Date(record.startedAt).toISOString()}` : "an unknown process";
	return new EnvError(ErrorCode.stateLocked, `state directory is already owned by ${owner}: ${path}. Close the other DSH window; remove the marker only after verifying that process is gone.`, cause === void 0 ? void 0 : { cause });
}
async function createMarker(path, record) {
	await mkdir(dirname(path), {
		recursive: true,
		mode: 448
	});
	const handle = await open(path, "wx", 384);
	try {
		await handle.writeFile(`${JSON.stringify(record)}\n`, "utf8");
		await handle.sync();
	} catch (error) {
		await rm(path, { force: true }).catch(() => void 0);
		throw error;
	} finally {
		await handle.close();
	}
}
async function acquireEntry(path, probe) {
	for (let attempt = 0; attempt < 4; attempt += 1) {
		const record = newRecord();
		try {
			await createMarker(path, record);
			return {
				path,
				record,
				refs: 0
			};
		} catch (error) {
			if (error.code !== "EEXIST") throw error;
			const observation = await observe(path);
			if (observation.kind === "missing") continue;
			if (await isStale(observation, probe)) {
				const current = await observe(path);
				if (current.kind === "record" && isSameProcess(current.record)) return {
					path,
					record: current.record,
					refs: 0
				};
				if (await isStale(current, probe)) {
					await rm(path, { force: true });
					continue;
				}
				throw lockedError(path, current.kind === "record" ? current.record : void 0, error);
			}
			throw lockedError(path, observation.kind === "record" ? observation.record : void 0, error);
		}
	}
	throw lockedError(path);
}
async function removeIfOwned(entry) {
	try {
		const observation = await observe(entry.path);
		if (observation.kind !== "record" || observation.record.token !== entry.record.token) return;
		await rm(entry.path, { force: true });
	} catch {}
}
function installExitHook() {
	if (exitHookInstalled) return;
	exitHookInstalled = true;
	process.once("exit", releaseAllOwnersSync);
}
/** Synchronous best-effort cleanup for process exit and tests. */
function releaseAllOwnersSync() {
	for (const entry of owners.values()) try {
		const parsed = JSON.parse(readFileSync(entry.path, "utf8"));
		if (isOwnerRecord(parsed) && parsed.token === entry.record.token) rmSync(entry.path, { force: true });
	} catch {}
	owners.clear();
}
function leaseFor(key, entry) {
	let released = false;
	return {
		path: entry.path,
		async release() {
			if (released) return;
			released = true;
			entry.refs -= 1;
			if (entry.refs > 0) return;
			const removal = removeIfOwned(entry);
			releasing.set(key, removal);
			if (owners.get(key) === entry) owners.delete(key);
			try {
				await removal;
			} finally {
				if (releasing.get(key) === removal) releasing.delete(key);
			}
		}
	};
}
/**
* Acquire the single-writer lease for one data directory. Multiple callers in
* the same process share one marker through a reference count; a second live
* process receives `E_STATE_LOCKED` instead of silently overwriting state.
*/
async function acquireDataDirOwner(dataDir, options = {}) {
	const key = resolve(dataDir);
	const path = ownerPath(key);
	const probe = options.processStartProbe ?? probeProcessStartedAt;
	for (;;) {
		const removal = releasing.get(key);
		if (removal) {
			await removal;
			continue;
		}
		const existing = owners.get(key);
		if (existing) {
			existing.refs += 1;
			return leaseFor(key, existing);
		}
		break;
	}
	let pending = acquiring.get(key);
	if (!pending) {
		pending = acquireEntry(path, probe);
		acquiring.set(key, pending);
	}
	try {
		const entry = await pending;
		const current = owners.get(key);
		const target = current ?? entry;
		if (!current) {
			owners.set(key, target);
			installExitHook();
		}
		target.refs += 1;
		return leaseFor(key, target);
	} finally {
		if (acquiring.get(key) === pending) acquiring.delete(key);
	}
}
// src/core-service-lifecycle.ts
var core_service_lifecycle_exports = /* @__PURE__ */ __exportAll({
	dispose: () => dispose,
	flushDiagnostics: () => flushDiagnostics,
	healthSnapshot: () => healthSnapshot,
	init: () => init,
	machineWriteAllowed: () => machineWriteAllowed,
	machineWriteEnabled: () => machineWriteEnabled,
	persist: () => persist,
	persistableState: () => persistableState,
	prunePlans: () => prunePlans,
	purgeSessions: () => purgeSessions,
	ready: () => ready,
	recentDiagnostics: () => recentDiagnostics,
	recentFailures: () => recentFailures,
	recordDiagnostic: () => recordDiagnostic,
	recordFailure: () => recordFailure,
	scopeId: () => scopeId,
	setMachineWriteEnabled: () => setMachineWriteEnabled,
	stamp: () => stamp
});
async function init(host, hasExplicitStore, backendName) {
	try {
		if (!hasExplicitStore && host.config.singleWriter !== false) host.ownerLease = await acquireDataDirOwner(host.dataDir);
		if (!hasExplicitStore) {
			const storage = host.ctx.get?.("storage");
			if (storage) {
				const kv = await openKvStore(storage, backendName, host.dataDir);
				if (kv) {
					host.store = kv;
					host.blobs = kv.blobs;
				}
			}
		}
		host.state = await host.store.load();
		await host.restoreAuditArchive();
		let changed = host.purgeSessions();
		if (host.prunePlans()) changed = true;
		if (changed) {
			await host.flushJournal();
			await host.persist();
		}
		host.initialized = true;
		host.initState = "ready";
		host.diagnostics.record({
			level: "info",
			event: "core.ready",
			source: "core"
		});
		host.diagnostics.pruneLogs();
		host.diagnostics.pruneFailures();
	} catch (error) {
		const locked = isEnvError(error) && error.code === ErrorCode.stateLocked;
		host.initState = locked ? "locked" : "failed";
		const code = isEnvError(error) ? error.code : error?.code ?? "E_PROVIDER_FAILED";
		host.initError = {
			code: typeof code === "string" ? code : "E_PROVIDER_FAILED",
			message: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error), 240)
		};
		host.diagnostics.record({
			level: locked ? "warn" : "error",
			event: locked ? "core.locked" : "core.init_failed",
			source: "core",
			code: host.initError.code,
			message: host.initError.message
		});
		const lease = host.ownerLease;
		host.ownerLease = void 0;
		await lease?.release();
		throw error;
	}
}
/** Drop plans whose TTL elapsed before this process started. */
function prunePlans(host) {
	const now = host.now().getTime();
	let removed = false;
	for (const [planId, plan] of Object.entries(host.state.plans)) {
		const expires = Date.parse(plan.expiresAt);
		if (Number.isFinite(expires) && expires < now) {
			delete host.state.plans[planId];
			removed = true;
		}
	}
	return removed;
}
/**
* Session scopes are process-local by contract. Drop any that survived a
* previous process before the engine becomes visible.
*/
function purgeSessions(host) {
	let removed = false;
	for (const [id, node] of Object.entries(host.state.scopes)) {
		if (node.kind !== "session") continue;
		delete host.state.scopes[id];
		delete host.state.entries[id];
		delete host.state.revisions[id];
		delete host.state.ledgers[id];
		for (const planId of Object.keys(host.state.plans)) if (host.state.plans[planId]?.scope === id) delete host.state.plans[planId];
		for (const [ref, snapshot] of Object.entries(host.state.snapshots)) if (snapshot.scope === id) delete host.state.snapshots[ref];
		removed = true;
	}
	const journal = host.state.journal.filter((record) => !isSessionScope(record.scope));
	if (journal.length !== host.state.journal.length) {
		host.state.journal = journal;
		removed = true;
	}
	for (const [id, segment] of Object.entries(host.state.journalSegments ?? {})) {
		if (!segment.records) continue;
		const kept = segment.records.filter((record) => !isSessionScope(record.scope));
		if (kept.length === segment.records.length) continue;
		removed = true;
		if (kept.length === 0) {
			if (segment.file) host.journalDeletes.push(segment.file);
			delete host.state.journalSegments?.[id];
			continue;
		}
		segment.records = kept;
		segment.from = kept[0].seq;
		segment.to = kept.at(-1).seq;
		segment.count = kept.length;
		if (segment.file) {
			host.journalDeletes.push(segment.file);
			delete segment.file;
		}
	}
	return removed;
}
/** Resolve after the state document is loaded. */
async function ready(host) {
	await host.initPromise;
	if (!host.initialized) throw new EnvError(ErrorCode.stateInconsistent, "engine failed to initialize");
	const sys = ensureScope(host.state, "sys");
	sys.readOnly = !host.machineWriteAllowed();
	host.validateJournal();
}
/**
* Values-free health snapshot that also works while initialization failed
* or the data directory is locked by another live host. Never awaits ready
* and never throws, so `/health` and diagnostics can report the failure mode.
*/
function healthSnapshot(host) {
	const summary = host.diagnostics.summary();
	const auditErrors = host.auditErrors.map((message) => sanitizeDiagnosticText(message, 180));
	const warnings = [];
	if (host.initError) warnings.push(host.initError.message);
	else if (host.initState === "starting") warnings.push("core initializing");
	for (const message of auditErrors.slice(-3)) warnings.push(`audit archive: ${message}`);
	for (const message of summary.logPersistence.recentErrors.slice(-2)) warnings.push(`diagnostic log: ${message}`);
	for (const message of summary.failureAudit.recentErrors.slice(-2)) warnings.push(`failure audit: ${message}`);
	let status = host.initState === "locked" ? "locked" : host.initState === "ready" ? "ok" : "degraded";
	if (host.initState === "ready" && host.config.auditArchive !== false && (!host.auditRestored || host.auditPending.length > 0)) status = "degraded";
	if (status === "ok" && host.auditErrors.length > 0) status = "degraded";
	if (status === "ok" && (summary.logPersistence.errors > 0 || summary.failureAudit.errors > 0)) status = "degraded";
	return {
		status,
		state: host.initState,
		ready: host.initialized,
		warnings,
		...host.initError ? { error: { ...host.initError } } : {},
		auditArchive: {
			enabled: host.config.auditArchive !== false,
			restored: host.auditRestored,
			pending: host.auditPending.length,
			errors: auditErrors.slice(-5)
		},
		diagnostics: summary
	};
}
/** Record one operational diagnostic event without awaiting state readiness. */
function recordDiagnostic(host, input) {
	return host.diagnostics.record(input);
}
/**
* Record one rejected/failed operation in the bounded in-memory ring and
* append-only failure audit. Never requires `ready()` and never throws.
*/
function recordFailure(host, input) {
	return host.diagnostics.recordFailure(input);
}
/** Recent in-memory diagnostic entries (oldest first). */
function recentDiagnostics(host, limit = 20) {
	return host.diagnostics.recentLogs(limit);
}
/** Recent in-memory failure audit records (oldest first). */
function recentFailures(host, limit = 20) {
	return host.diagnostics.recentFailures(limit);
}
/** Wait for queued diagnostic/failure audit appends (tests and diagnostics). */
async function flushDiagnostics(host) {
	await host.diagnostics.flush();
}
/** Whether machine-level writes are allowed in this session (panel opt-in only). */
function machineWriteAllowed(host) {
	return host.machineWrite === true;
}
/** Whether the session-only panel opt-in is active. */
function machineWriteEnabled(host) {
	return host.machineWrite === true;
}
/**
* Toggle the session-only machine-write opt-in. The panel calls this only
* after an explicit human confirmation and elevation check; no tool exposes
* it, and restarting the process always returns to the default-off state.
*/
async function setMachineWriteEnabled(host, enabled) {
	await host.ready();
	const next = enabled === true;
	if (host.machineWrite !== next) {
		host.machineWrite = next;
		host.state.revisions["sys"] = (host.state.revisions["sys"] ?? 0) + 1;
	}
	const sys = ensureScope(host.state, "sys");
	sys.readOnly = !host.machineWriteAllowed();
	return { enabled: host.machineWrite };
}
function stamp(host) {
	return host.now().toISOString();
}
/** Session scopes are process-local: they never enter the persisted document. */
function persistableState(host) {
	const persistent = (id) => !isSessionScope(id);
	const scopes = {};
	for (const [id, node] of Object.entries(host.state.scopes)) if (persistent(id) && node.kind !== "session") scopes[id] = node;
	const entries = {};
	for (const [id, rows] of Object.entries(host.state.entries)) if (scopes[id]) entries[id] = rows;
	const revisions = {};
	for (const [id, revision] of Object.entries(host.state.revisions)) if (scopes[id]) revisions[id] = revision;
	const ledgers = {};
	for (const [id, ledger] of Object.entries(host.state.ledgers)) if (scopes[id]) ledgers[id] = ledger;
	const plans = {};
	for (const [id, plan] of Object.entries(host.state.plans)) if (persistent(plan.scope)) plans[id] = plan;
	const snapshots = {};
	for (const [ref, snapshot] of Object.entries(host.state.snapshots)) if (persistent(snapshot.scope)) snapshots[ref] = snapshot;
	return {
		...host.state,
		scopes,
		entries,
		revisions,
		ledgers,
		plans,
		snapshots,
		journal: host.state.journal.filter((record) => persistent(record.scope))
	};
}
/** Persist everything except session-local scopes. */
function persist(host) {
	return host.store.save(host.persistableState()).then(async () => {
		host.queueAuditArchive();
		await host.auditWrites;
		if (!host.ownsStore) return;
		try {
			await writeFile(join(host.dataDir, CHANGE_MARKER), `${JSON.stringify({
				seq: host.state.seq,
				at: host.now().toISOString()
			})}\n`);
		} catch (error) {
			if (!host.markerWarned) {
				host.markerWarned = true;
				host.recordDiagnostic({
					level: "warn",
					event: "change_marker.write_failed",
					source: "core",
					message: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error))
				});
			}
		}
	});
}
/** Release the store, project watchers and the cross-process writer lease. */
async function dispose(host) {
	host.auditDisposed = true;
	host.clearAuditRetry();
	for (const watch of host.projectWatches.values()) watch.handle.close();
	host.projectWatches.clear();
	try {
		await host.auditWrites;
		await host.diagnostics.dispose();
		await host.store.close?.();
	} finally {
		const lease = host.ownerLease;
		host.ownerLease = void 0;
		await lease?.release();
	}
}
/** Resolve the public `project` alias against the active project marker. */
function scopeId(host, scope) {
	const session = currentSession();
	if (session) {
		host.rememberSession(session);
		return resolveScopeId(host.state, scope, host.sessionProjects.get(session) ?? null);
	}
	return resolveScopeId(host.state, scope);
}
// src/core-service-projectwatch.ts
var core_service_projectwatch_exports = /* @__PURE__ */ __exportAll({
	activeProject: () => activeProject,
	activeScopes: () => activeScopes,
	addWatchOwner: () => addWatchOwner,
	closeWatchIfUnowned: () => closeWatchIfUnowned,
	isDescendantPath: () => isDescendantPath,
	liveWatchOwners: () => liveWatchOwners,
	refreshProject: () => refreshProject,
	releaseSubsumedWatches: () => releaseSubsumedWatches,
	releaseWatchOwner: () => releaseWatchOwner,
	rememberSession: () => rememberSession,
	runInSession: () => runInSession,
	sameProjectRoot: () => sameProjectRoot,
	scopeInUse: () => scopeInUse,
	sessionFor: () => sessionFor,
	watchRootForRelease: () => watchRootForRelease
});
/** Active named scopes configured for this mount. */
function activeScopes(host) {
	return {
		profile: host.config.activeProfile,
		session: host.config.activeSession
	};
}
/**
* Remember a DSH session object by its durable id. A resumed session can
* replace an older object with the same id; move the project pointer when
* the replacement has none, so the panel and the host keep one answer.
*/
function rememberSession(host, session) {
	const id = session.id;
	if (typeof id !== "string" || id.length === 0) return;
	const previous = host.sessionRefs.get(id)?.deref();
	if (previous === session) return;
	const stub = host.sessionStubs.get(id);
	if (stub === session) return;
	const source = previous ?? stub;
	const pointer = source ? host.sessionProjects.get(source) : void 0;
	host.sessionRefs.set(id, new WeakRef(session));
	if (source && source !== session) {
		if (pointer && !host.sessionProjects.has(session)) host.sessionProjects.set(session, pointer);
		host.sessionProjects.delete(source);
	}
	host.sessionStubs.delete(id);
}
function sessionFor(host, id) {
	const ref = host.sessionRefs.get(id);
	const live = ref?.deref();
	if (live) return live;
	if (ref) host.sessionRefs.delete(id);
	const existing = host.sessionStubs.get(id);
	if (existing) return existing;
	const stub = Object.create(null);
	Object.defineProperty(stub, "id", {
		value: id,
		enumerable: true
	});
	if (host.sessionStubs.size >= 128) {
		const oldest = host.sessionStubs.keys().next().value;
		const stale = host.sessionStubs.get(oldest);
		host.sessionProjects.delete(stale);
		host.sessionStubs.delete(oldest);
	}
	host.sessionStubs.set(id, stub);
	return stub;
}
/**
* Run a stateless panel request under the session named by its URL. The
* id is only a lookup key: an unknown or stale id gets an empty session,
* never the global last activation.
*/
async function runInSession(host, id, run) {
	if (!id) return run();
	return runWithSession(host.sessionFor(id), run);
}
/** Live owners of one watcher, pruning collected and duplicate references. */
function liveWatchOwners(host, watch) {
	const live = [];
	let write = 0;
	for (const ref of watch.owners) {
		const owner = ref.deref();
		if (!owner) continue;
		live.push(owner);
		watch.owners[write] = ref;
		write += 1;
	}
	watch.owners.length = write;
	return live;
}
function addWatchOwner(host, watch, session) {
	if (!session) {
		watch.panel = true;
		return;
	}
	if (!host.liveWatchOwners(watch).includes(session)) watch.owners.push(new WeakRef(session));
}
/**
* Release one session's (or the panel's) interest in a root. The watcher
* closes only when no session and no panel interest remain, so a panel
* deactivation can never stop a watcher another session still uses.
*/
function releaseWatchOwner(host, root, session) {
	const watch = host.projectWatches.get(root);
	if (!watch) return false;
	if (session === null) {
		if (!watch.panel) {
			host.closeWatchIfUnowned(root, watch);
			return false;
		}
		watch.panel = false;
	} else {
		const owners = host.liveWatchOwners(watch);
		const index = owners.indexOf(session);
		if (index < 0) {
			host.closeWatchIfUnowned(root, watch);
			return false;
		}
		owners.splice(index, 1);
		watch.owners.splice(0, watch.owners.length, ...owners.map((owner) => new WeakRef(owner)));
	}
	host.closeWatchIfUnowned(root, watch);
	return true;
}
/** Close a watcher whose last session/panel owner is gone. */
function closeWatchIfUnowned(host, root, watch) {
	if (watch.panel || host.liveWatchOwners(watch).length > 0) return false;
	watch.handle.close();
	host.projectWatches.delete(root);
	return true;
}
/** Active project for the current session, or the panel-wide last activation. */
function activeProject(host) {
	const session = currentSession();
	if (session) {
		host.rememberSession(session);
		return host.sessionProjects.get(session);
	}
	return host.state.activeProject;
}
/** True when a live session or the panel hint still points at one scope. */
function scopeInUse(host, scope) {
	if (host.state.activeProject?.scope === scope) return true;
	const check = (session) => session !== void 0 && host.sessionProjects.get(session)?.scope === scope;
	for (const ref of host.sessionRefs.values()) if (check(ref.deref())) return true;
	for (const stub of host.sessionStubs.values()) if (check(stub)) return true;
	return false;
}
/** True when `candidate` is strictly below `root`. */
function isDescendantPath(host, root, candidate) {
	const rel = relative(resolve(root), resolve(candidate));
	return rel.length > 0 && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute$1(rel);
}
/**
* Map a caller directory to the watcher key. Watchers are keyed by the
* canonical project root, while callers may still hold the subdirectory they
* activated from.
*/
async function watchRootForRelease(host, cwd, fileName) {
	const requested = resolve(cwd);
	if (host.projectWatches.has(requested)) return requested;
	const found = await host.discoverProject(requested, fileName);
	if (found && host.projectWatches.has(found.root)) return found.root;
	const active = host.activeProject();
	if (active && host.sameProjectRoot(active.cwd, requested)) {
		const activeRoot = dirname(active.file);
		if (host.projectWatches.has(activeRoot)) return activeRoot;
	}
	return requested;
}
/**
* Release the activating session's (or panel's) watchers that sit under a
* newly activated root and no longer have a marker of their own. They were
* installed before the root marker existed and observe the same ancestors, so
* keeping them would let a later marker edit reactivate the parent after the
* session moved elsewhere. A nested directory with its own marker is a
* separate project and is kept.
*/
async function releaseSubsumedWatches(host, root, session, fileName) {
	const marker = fileName ?? host.config.defaultProjectFile;
	for (const key of Array.from(host.projectWatches.keys())) {
		if (host.sameProjectRoot(key, root) || !host.isDescendantPath(root, key)) continue;
		const found = await host.discoverProject(key, marker);
		if (found && host.sameProjectRoot(found.root, key)) continue;
		host.releaseWatchOwner(key, session ?? null);
	}
}
function sameProjectRoot(host, left, right) {
	return isWindowsPlatform() ? resolve(left).toLowerCase() === resolve(right).toLowerCase() : resolve(left) === resolve(right);
}
/** Rebind a marker change; `null` means the marker disappeared. */
async function refreshProject(host, cwd, options) {
	try {
		if (!await host.discoverProject(cwd, options.fileName)) {
			const active = host.activeProject();
			if (active && host.sameProjectRoot(active.cwd, resolve(cwd))) await host.deactivateProject();
			host.emit("env/projectMissing", { cwd: resolve(cwd) });
			return null;
		}
		const result = await host.activateProject(cwd, {
			fileName: options.fileName,
			apply: options.apply !== false,
			watch: false
		});
		host.emit("env/projectActivated", result.active);
		return result.active;
	} catch (error) {
		host.emit("env/projectError", {
			cwd: resolve(cwd),
			message: error instanceof Error ? error.message : String(error)
		});
		return;
	}
}
// src/project.ts
function slash(path) {
	return path.replaceAll("\\", "/").replace(/\/+$/u, "");
}
/** Compile one glob pattern (`*`, `**`, `?`); all other regex characters are literal. */
function globToRegExp(pattern, windows = process.platform === "win32") {
	let source = "";
	for (let index = 0; index < pattern.length; index += 1) {
		const char = pattern[index];
		if (char === "*") {
			if (pattern[index + 1] === "*") {
				index += 1;
				if (pattern[index + 1] === "/") {
					index += 1;
					source += "(?:.*/)?";
				} else source += ".*";
			} else source += "[^/]*";
			continue;
		}
		if (char === "?") {
			source += "[^/]";
			continue;
		}
		source += char.replace(/[.+^${}()|[\]\\]/gu, "\\$&");
	}
	return new RegExp(`^${source}$`, windows ? "iu" : "u");
}
function isAbsolute(pattern) {
	return pattern.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(pattern);
}
/**
* True when one project node matches the working directory.
*
* Windows paths are case-insensitive everywhere — the equality check, the
* no-glob prefix check and glob matching — because the host may report a cwd
* with different drive or directory casing than the bound origin. `windows`
* stays injectable so both platforms are testable from either host.
*/
function projectMatches(node, cwd, windows = process.platform === "win32") {
	if (node.kind !== "project" || !node.origin) return false;
	const fold = (value) => windows ? value.toLowerCase() : value;
	const origin = fold(slash(node.origin));
	const candidate = fold(slash(cwd));
	if (candidate === origin) return true;
	const globs = node.globs ?? [];
	if (globs.length === 0) return candidate.startsWith(`${origin}/`);
	return globs.some((pattern) => {
		const normalized = slash(pattern);
		if (isAbsolute(normalized)) return globToRegExp(normalized, windows).test(candidate);
		return globToRegExp(`${origin}/${normalized}`, windows).test(candidate);
	});
}
/** Deepest matching project scope for a directory, if any. */
function matchProjectScope(state, cwd, windows = process.platform === "win32") {
	return Object.values(state.scopes).filter((node) => projectMatches(node, cwd, windows)).sort((left, right) => (right.origin?.length ?? 0) - (left.origin?.length ?? 0))[0];
}
// src/project-file.ts
/**
* Minimal `.dshenv.toml` parser and nearest-marker discovery.
*
* Supported subset: `[project]` (`name`, `globs`) and `[env]` string entries.
* Arrays must stay on one line. Unknown tables or keys are rejected instead of
* being ignored, so a typo cannot silently change the effective environment.
* @module dsh-env-core/project-file
*/
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const MAX_FILE_BYTES = 65536;
const MAX_GLOBS = 64;
const MAX_ENV = 256;
const MAX_PROJECT_NAME_CHARS = 128;
function fail(file, line, message) {
	throw new EnvError(ErrorCode.valueInvalid, `${file}:${line}: ${message}`);
}
/** Remove a trailing `#` comment while respecting both TOML quote styles. */
function stripComment(line) {
	let quote = "";
	let escaped = false;
	for (let index = 0; index < line.length; index += 1) {
		const char = line[index];
		if (quote === "\"") {
			if (escaped) escaped = false;
			else if (char === "\\") escaped = true;
			else if (char === "\"") quote = "";
			continue;
		}
		if (quote === "'") {
			if (char === "'") quote = "";
			continue;
		}
		if (char === "\"" || char === "'") {
			quote = char;
			continue;
		}
		if (char === "#") return line.slice(0, index);
	}
	return line;
}
/** Split a single-line TOML array, keeping quoted commas intact. */
function splitArray(body, file, line) {
	const values = [];
	let quote = "";
	let escaped = false;
	let start = 0;
	for (let index = 0; index <= body.length; index += 1) {
		const char = body[index];
		if (quote === "\"") {
			if (escaped) escaped = false;
			else if (char === "\\") escaped = true;
			else if (char === "\"") quote = "";
			continue;
		}
		if (quote === "'") {
			if (char === "'") quote = "";
			continue;
		}
		if (char === "\"" || char === "'") {
			quote = char;
			continue;
		}
		if (char === "," || index === body.length) {
			const item = body.slice(start, index).trim();
			if (item.length > 0) values.push(item);
			else if (body.trim().length > 0 && (index < body.length || !body.trimEnd().endsWith(","))) fail(file, line, "empty item in string array");
			start = index + 1;
		}
	}
	if (quote !== "") fail(file, line, "unterminated string in array");
	return values;
}
function parseString(raw, file, line) {
	const text = raw.trim();
	if (text.startsWith("\"")) {
		if (!text.endsWith("\"") || text.length < 2) fail(file, line, "unterminated double-quoted string");
		try {
			return JSON.parse(text);
		} catch {
			fail(file, line, "invalid escape sequence in string");
		}
	}
	if (text.startsWith("'")) {
		if (!text.endsWith("'") || text.length < 2) fail(file, line, "unterminated single-quoted string");
		const body = text.slice(1, -1);
		if (body.includes("'")) fail(file, line, "unexpected characters after single-quoted string");
		return body;
	}
	fail(file, line, "value must be a string or a single-line string array");
}
function parseArray(raw, file, line) {
	const text = raw.trim();
	if (!text.startsWith("[") || !text.endsWith("]")) fail(file, line, "array must start with [ and end with ] on the same line");
	return splitArray(text.slice(1, -1), file, line).map((item) => parseString(item, file, line));
}
/** Parse one marker payload. `file` is used for diagnostics and root calculation. */
function parseProjectFile(text, file = ".dshenv.toml") {
	if (Buffer.byteLength(text, "utf8") > MAX_FILE_BYTES) throw new EnvError(ErrorCode.valueInvalid, `${file}: file exceeds ${MAX_FILE_BYTES} bytes`);
	const absolute = isAbsolute$1(file) ? file : resolve(file);
	const project = {};
	const env = Object.create(null);
	const tables = /* @__PURE__ */ new Set();
	let table = "";
	let tableLine = 0;
	const lines = text.replace(/^\uFEFF/u, "").split(/\r?\n/u);
	for (let index = 0; index < lines.length; index += 1) {
		const line = index + 1;
		const clean = stripComment(lines[index]).trim();
		if (clean.length === 0) continue;
		if (clean.startsWith("[")) {
			const match = /^\[([A-Za-z][A-Za-z0-9_-]*)\]$/u.exec(clean);
			if (!match) fail(absolute, line, "invalid table header");
			const next = match[1];
			if (next !== "project" && next !== "env") fail(absolute, line, `unsupported table: ${next}`);
			if (tables.has(next)) fail(absolute, line, `duplicate table header: [${next}]`);
			tables.add(next);
			table = next;
			tableLine = line;
			continue;
		}
		const eq = clean.indexOf("=");
		if (eq < 1) fail(absolute, line, "expected key = value");
		const key = clean.slice(0, eq).trim();
		const raw = clean.slice(eq + 1).trim();
		if (raw.length === 0) fail(absolute, line, "missing value");
		if (table === "project") {
			if (key === "name") {
				if (project.name !== void 0) fail(absolute, line, "duplicate key: name");
				project.name = parseString(raw, absolute, line);
				continue;
			}
			if (key === "globs") {
				if (project.globs !== void 0) fail(absolute, line, "duplicate key: globs");
				const parsedGlobs = parseArray(raw, absolute, line);
				if (parsedGlobs.some((item) => item.trim().length === 0)) fail(absolute, line, "globs entries must not be empty");
				project.globs = parsedGlobs;
				if (project.globs.length > MAX_GLOBS) fail(absolute, line, `globs exceeds ${MAX_GLOBS} entries`);
				continue;
			}
			fail(absolute, line, `unsupported [project] key: ${key}`);
		}
		if (table === "env") {
			if (!KEY_RE.test(key)) fail(absolute, line, `invalid environment variable name: ${key}`);
			if (key in env) fail(absolute, line, `duplicate environment variable: ${key}`);
			if (Object.keys(env).length >= MAX_ENV) fail(absolute, line, `[env] exceeds ${MAX_ENV} entries`);
			const parsed = parseString(raw, absolute, line);
			try {
				env[key] = validateValue(parsed);
			} catch (error) {
				fail(absolute, line, error instanceof Error ? error.message : String(error));
			}
			continue;
		}
		fail(absolute, line, `key ${key} must be inside [project] or [env] (table opened at line ${tableLine})`);
	}
	const root = dirname(absolute);
	const fallback = basename(root) || "project";
	const name = (project.name ?? fallback).trim().replace(/[\\/:*?"<>|]+/gu, "-").replace(/\p{Cc}+/gu, "-").replace(/^-+|-+$/gu, "");
	if (name.length === 0) fail(absolute, 1, "project name is empty after sanitizing");
	if (name.length > MAX_PROJECT_NAME_CHARS) fail(absolute, 1, `project name exceeds ${MAX_PROJECT_NAME_CHARS} characters`);
	return {
		file: absolute,
		root,
		name,
		globs: project.globs ?? [],
		env: { ...env }
	};
}
/** Find the nearest marker from `cwd` up to the filesystem root. */
function discoverProjectFile(cwd, fileName = ".dshenv.toml", maxDepth = 32) {
	let dir = resolve(cwd);
	try {
		if (statSync(dir).isFile()) dir = dirname(dir);
	} catch {}
	for (let depth = 0; depth <= maxDepth; depth += 1) {
		const file = isAbsolute$1(fileName) ? fileName : join(dir, fileName);
		let info;
		try {
			info = statSync(file);
		} catch {}
		if (info?.isFile()) {
			if (info.size > MAX_FILE_BYTES) throw new EnvError(ErrorCode.valueInvalid, `${file}: file exceeds ${MAX_FILE_BYTES} bytes`);
			return parseProjectFile(readFileSync(file, "utf8"), file);
		}
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
}
// src/core-service-project.ts
var core_service_project_exports = /* @__PURE__ */ __exportAll({
	bindProject: () => bindProject,
	currentProject: () => currentProject,
	discoverProject: () => discoverProject,
	previewProjectActivation: () => previewProjectActivation,
	projectFor: () => projectFor,
	projects: () => projects,
	removeProject: () => removeProject,
	removeProjectEntries: () => removeProjectEntries
});
/**
* Register or update a project scope with a directory root and optional
* relative globs. The deepest matching root wins during resolution.
*/
async function bindProject(host, name, origin, globs = []) {
	await host.ready();
	const id = normalizeScopeId(`project:${name}`);
	const node = ensureScope(host.state, id);
	node.origin = origin;
	node.globs = globs.map((glob) => glob.trim()).filter((glob) => glob.length > 0);
	node.label = name;
	host.state.revisions[id] = (host.state.revisions[id] ?? 0) + 1;
	await host.persist();
	return structuredClone(node);
}
/** Project scopes with a registered directory root. */
async function projects(host) {
	await host.ready();
	return Object.values(host.state.scopes).filter((node) => node.kind === "project" && node.origin).sort((left, right) => left.id.localeCompare(right.id)).map((node) => structuredClone(node));
}
/**
* Delete one project scope and its owned data. The active project and every
* live session pointer must be released first; otherwise a later marker
* event could resurrect a half-deleted scope. Existing entries require
* `force` so an accidental click cannot erase a project's variables.
*/
async function removeProject(host, name, options = {}) {
	await host.ready();
	return host.commits.run(() => host.removeProjectEntries(name, options));
}
async function removeProjectEntries(host, name, options) {
	const id = normalizeScopeId(name.includes(":") ? name : `project:${name}`);
	const node = host.state.scopes[id];
	if (!node || node.kind !== "project") throw new EnvError(ErrorCode.scopeNotFound, `unknown project scope: ${id}`);
	if (host.scopeInUse(id)) throw new EnvError(ErrorCode.stateInconsistent, `project ${id} is still active; run env_project deactivate first`);
	const entries = Object.keys(host.state.entries[id] ?? {}).length;
	if (entries > 0 && options.force !== true) throw new EnvError(ErrorCode.stateInconsistent, `project ${id} owns ${entries} entries; pass force to delete them`);
	const origin = node.origin ? resolve(node.origin) : void 0;
	const watch = origin ? host.projectWatches.get(origin) : void 0;
	if (watch) {
		const owners = host.liveWatchOwners(watch);
		if (watch.panel || owners.length > 0) throw new EnvError(ErrorCode.stateInconsistent, `project ${id} still has an active watcher; run env_project deactivate first`);
	}
	const removedPlans = Object.entries(host.state.plans).filter(([, plan]) => plan.scope === id);
	const removedSnapshots = Object.entries(host.state.snapshots).filter(([, snapshot]) => snapshot.scope === id);
	const restore = {
		node,
		entries: host.state.entries[id],
		revision: host.state.revisions[id],
		ledger: host.state.ledgers[id]
	};
	for (const [planId] of removedPlans) delete host.state.plans[planId];
	for (const [ref] of removedSnapshots) delete host.state.snapshots[ref];
	delete host.state.scopes[id];
	delete host.state.entries[id];
	delete host.state.revisions[id];
	delete host.state.ledgers[id];
	try {
		await host.persist();
	} catch (error) {
		host.state.scopes[id] = restore.node;
		if (restore.entries) host.state.entries[id] = restore.entries;
		if (restore.revision !== void 0) host.state.revisions[id] = restore.revision;
		if (restore.ledger) host.state.ledgers[id] = restore.ledger;
		for (const [planId, plan] of removedPlans) host.state.plans[planId] = plan;
		for (const [ref, snapshot] of removedSnapshots) host.state.snapshots[ref] = snapshot;
		try {
			await host.persist();
		} catch {}
		throw new EnvError(ErrorCode.stateInconsistent, `project ${id} removal could not be saved: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
	}
	if (watch && origin) {
		watch.handle.close();
		host.projectWatches.delete(origin);
	}
	const warnings = [];
	for (const [, snapshot] of removedSnapshots) try {
		await host.blobs?.delete(host.snapshotBlob(snapshot));
	} catch (error) {
		warnings.push(`snapshot ${snapshot.ref} cleanup failed: ${error.message}`);
	}
	host.emit("env/projectRemoved", {
		scope: id,
		origin,
		entries
	});
	return {
		removed: true,
		scope: id,
		entries,
		snapshots: removedSnapshots.length,
		...warnings.length > 0 ? { warnings } : {}
	};
}
/** Deepest project scope matching one working directory. */
async function projectFor(host, cwd) {
	await host.ready();
	const match = matchProjectScope(host.state, cwd);
	return match ? structuredClone(match) : void 0;
}
/** Read the nearest `.dshenv.toml` without changing state. */
async function discoverProject(host, cwd, fileName = host.config.defaultProjectFile) {
	await host.ready();
	return discoverProjectFile(cwd, fileName);
}
/**
* Describe what activating the nearest marker would change, without binding
* the project, writing entries, starting a watcher or touching
* `activeProject`. The panel uses this to show a diff before committing.
*/
async function previewProjectActivation(host, cwd, options = {}) {
	await host.ready();
	const normalized = resolve(cwd);
	const found = await host.discoverProject(normalized, options.fileName);
	if (!found) return {
		cwd: normalized,
		found: false,
		bound: false,
		active: false,
		managed: [],
		set: [],
		unset: [],
		manual: 0
	};
	const scopeId = normalizeScopeId(`project:${found.name}`);
	const existing = host.state.scopes[scopeId];
	const entries = host.state.entries[scopeId] ?? {};
	const entryIds = new Set(Object.keys(entries).map((key) => keyId(key)));
	const managed = existing?.managed ? [...existing.managed] : Object.values(entries).filter((entry) => entry.updatedBy === "project-file").map((entry) => entry.key);
	const managedIds = new Set(managed.map((key) => keyId(key)));
	const nextIds = new Set(Object.keys(found.env).map((key) => keyId(key)));
	const unset = managed.filter((key) => !nextIds.has(keyId(key)));
	const set = Object.keys(found.env).map((key) => ({
		key,
		value: found.env[key],
		action: entryIds.has(keyId(key)) ? "update" : "add"
	}));
	const manual = Object.values(entries).filter((entry) => !managedIds.has(keyId(entry.key)) && !nextIds.has(keyId(entry.key))).length;
	let conflict;
	if (existing?.origin && !host.sameProjectRoot(existing.origin, found.root)) conflict = `project:${found.name} is already bound to ${existing.origin}; change [project].name in ${found.file}`;
	return {
		cwd: normalized,
		found: true,
		file: found.file,
		root: found.root,
		name: found.name,
		scope: scopeId,
		globs: found.globs,
		env: { ...found.env },
		bound: Boolean(existing),
		active: host.activeProject()?.scope === scopeId,
		conflict,
		managed,
		set,
		unset,
		manual
	};
}
/** Last project activated from a marker file. */
async function currentProject(host) {
	await host.ready();
	const active = host.activeProject();
	if (!active) return {};
	const node = host.state.scopes[active.scope];
	const file = await host.discoverProject(active.cwd);
	return {
		active: structuredClone(active),
		project: node ? structuredClone(node) : void 0,
		file
	};
}
// src/project-watch.ts
/**
* Watch the marker files that can change a project scope.
*
* A project can be entered by changing the working directory, but the host
* does not expose that event to plugins. Watching every ancestor directory for
* `.dshenv.toml` create/change events is portable and covers the common case:
* the marker is edited or added while the panel is open.
* @module dsh-env-core/project-watch
*/
function markerName(fileName) {
	return fileName && !isAbsolute$1(fileName) ? fileName : ".dshenv.toml";
}
function markerMatches(fileName, marker) {
	if (fileName === null) return true;
	return String(fileName) === marker;
}
/**
* Watch `cwd` and its ancestors for marker changes. Missing directories are
* skipped instead of failing the caller: a project may be activated from a
* path that is about to be created.
*/
function watchProjectDirs(cwd, options) {
	const root = resolve(cwd);
	const marker = markerName(options.fileName);
	const maxDepth = Math.max(0, options.maxDepth ?? 32);
	const debounceMs = Math.max(0, options.debounceMs ?? 250);
	const watchers = [];
	const directories = [];
	const watchFactory = options.watchFactory ?? ((dir, listener) => watch(dir, { persistent: false }, listener));
	let timer;
	let closed = false;
	const schedule = () => {
		if (closed) return;
		if (timer !== void 0) clearTimeout(timer);
		timer = setTimeout(() => {
			timer = void 0;
			if (!closed) options.onChange(root);
		}, debounceMs);
		timer.unref?.();
	};
	let dir = root;
	for (let depth = 0; depth <= maxDepth; depth += 1) {
		try {
			const watcher = watchFactory(dir, (_event, fileName) => {
				if (markerMatches(fileName, marker)) schedule();
			});
			watcher.on("error", () => {});
			watcher.unref?.();
			watchers.push(watcher);
			directories.push(dir);
		} catch {}
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return {
		cwd: root,
		directories,
		close() {
			if (closed) return;
			closed = true;
			if (timer !== void 0) {
				clearTimeout(timer);
				timer = void 0;
			}
			for (const watcher of watchers) try {
				watcher.close();
			} catch {}
			watchers.length = 0;
		}
	};
}
// src/core-service-projectactivation.ts
var core_service_projectactivation_exports = /* @__PURE__ */ __exportAll({
	activateProject: () => activateProject,
	deactivateProject: () => deactivateProject,
	syncProjectDirectory: () => syncProjectDirectory,
	unwatchProject: () => unwatchProject,
	watchProject: () => watchProject
});
/**
* Bind the scope described by the nearest marker and copy its `[env]` entries
* into the project scope. Only project configuration is written; the OS is
* not touched. `apply:false` returns the plan without committing it.
*/
async function activateProject(host, cwd, options = {}) {
	await host.ready();
	const found = await host.discoverProject(cwd, options.fileName);
	if (!found) throw new EnvError(ErrorCode.valueInvalid, `no ${options.fileName ?? host.config.defaultProjectFile} found from ${cwd}`);
	const scopeId = normalizeScopeId(`project:${found.name}`);
	const existing = host.state.scopes[scopeId];
	const sameOrigin = existing?.origin && (isWindowsPlatform() ? resolve(existing.origin).toLowerCase() === found.root.toLowerCase() : resolve(existing.origin) === found.root);
	if (existing?.origin && !sameOrigin) throw new EnvError(ErrorCode.stateInconsistent, `project:${found.name} is already bound to ${existing.origin}; change [project].name in ${found.file}`);
	const node = await host.bindProject(found.name, found.root, found.globs);
	let plan;
	let applied;
	const enabled = Object.keys(found.env);
	const previousManaged = existing?.managed ?? Object.values(host.state.entries[scopeId] ?? {}).filter((entry) => entry.updatedBy === "project-file").map((entry) => entry.key);
	const nextIds = new Set(enabled.map((key) => keyId(key)));
	const stale = previousManaged.filter((key) => !nextIds.has(keyId(key)));
	const ops = [...enabled.map((key) => ({
		op: "set",
		entry: createEntry(key, found.env[key], {
			actor: "project-file",
			kind: keyId(key) === "PATH" ? "path" : void 0,
			strategy: keyId(key) === "PATH" ? "replace" : void 0
		})
	})), ...stale.map((key) => ({
		op: "unset",
		key,
		exact: true
	}))];
	if (ops.length > 0) {
		plan = await host.planOps(node.id, ops, "project-file");
		if (options.apply !== false) applied = await host.apply(plan.id, "project-file");
	}
	if (options.apply !== false) {
		const stored = ensureScope(host.state, node.id);
		stored.managed = enabled;
		await host.persist();
	}
	const active = {
		scope: node.id,
		file: found.file,
		cwd: resolve(cwd),
		activatedAt: host.now().toISOString()
	};
	const session = currentSession();
	if (session) host.rememberSession(session);
	const previous = session ? host.sessionProjects.get(session) : host.state.activeProject;
	if (previous && !host.sameProjectRoot(dirname(previous.file), found.root)) {
		const previousRoot = dirname(previous.file);
		host.releaseWatchOwner(host.projectWatches.has(previousRoot) ? previousRoot : previous.cwd, session ?? null);
	}
	if (session) host.sessionProjects.set(session, structuredClone(active));
	host.state.activeProject = active;
	host.activeProjectOwner = session ? new WeakRef(session) : void 0;
	await host.persist();
	if (options.watch !== false) {
		await host.watchProject(found.root, {
			fileName: options.fileName,
			apply: options.apply !== false
		});
		await host.releaseSubsumedWatches(found.root, session, options.fileName);
	}
	return {
		project: structuredClone(node),
		file: found,
		plan,
		applied,
		active
	};
}
/**
* Watch the activated marker and its ancestors. The callback re-reads the
* nearest marker, rebinds the project and applies its `[env]` entries. This
* is the portable substitute for a host cwd event: a marker edit is visible
* while the panel stays open, and a newly created marker is picked up from
* any watched parent.
*/
async function watchProject(host, cwd, options = {}) {
	await host.ready();
	const requested = resolve(cwd);
	const fileName = options.fileName ?? host.config.defaultProjectFile;
	const found = await host.discoverProject(requested, fileName);
	const root = found?.root ?? requested;
	const session = currentSession();
	if (session) host.rememberSession(session);
	const existing = host.projectWatches.get(root);
	if (existing) {
		host.addWatchOwner(existing, session ?? null);
		return {
			cwd: root,
			file: found,
			root: found?.root,
			watching: true,
			directories: [...existing.handle.directories],
			reused: true
		};
	}
	let watch;
	const handle = watchProjectDirs(root, {
		fileName,
		debounceMs: options.debounceMs,
		onChange: (changed) => {
			const owners = host.liveWatchOwners(watch);
			if (!watch.panel && owners.length === 0) {
				watch.handle.close();
				host.projectWatches.delete(root);
				return;
			}
			const primary = owners[0];
			const refresh = async () => {
				const active = await host.refreshProject(changed, {
					fileName,
					apply: options.apply !== false
				});
				if (active === null) for (const owner of owners) await runWithSession(owner, () => host.deactivateProject());
				else if (active) {
					for (const owner of owners) if (host.sessionProjects.has(owner)) host.sessionProjects.set(owner, structuredClone(active));
				}
			};
			primary ? runWithSession(primary, refresh) : refresh();
		}
	});
	watch = {
		handle,
		owners: [],
		panel: false
	};
	host.addWatchOwner(watch, session ?? null);
	host.projectWatches.set(root, watch);
	return {
		cwd: root,
		file: found,
		root: found?.root,
		watching: true,
		directories: [...handle.directories],
		reused: false
	};
}
/**
* Release this session's watch interest. A no-session call releases only
* the panel slot, so it cannot stop a watcher a host session still uses.
*/
async function unwatchProject(host, cwd) {
	await host.ready();
	const root = await host.watchRootForRelease(cwd, host.config.defaultProjectFile);
	const session = currentSession();
	const removed = host.releaseWatchOwner(root, session ?? null);
	return {
		cwd: root,
		watching: host.projectWatches.has(root),
		removed
	};
}
/** Clear the active project without deleting its scope or entries. */
async function deactivateProject(host) {
	await host.ready();
	const session = currentSession();
	if (session) {
		host.rememberSession(session);
		const own = host.sessionProjects.get(session);
		if (!own) return false;
		await host.unwatchProject(own.cwd);
		host.sessionProjects.delete(session);
		if (host.activeProjectOwner?.deref() === session) {
			delete host.state.activeProject;
			host.activeProjectOwner = void 0;
			await host.persist();
		}
		return true;
	}
	const active = host.state.activeProject;
	if (!active) return false;
	await host.unwatchProject(active.cwd);
	delete host.state.activeProject;
	host.activeProjectOwner = void 0;
	await host.persist();
	return true;
}
/**
* Align the active project with one host working directory. A marker found
* from `cwd` activates the project; leaving every marker clears the active
* project while keeping the project scope for later reuse. This method never
* throws for a missing marker, so a host pre-step hook can call it directly.
*/
async function syncProjectDirectory(host, cwd, options = {}) {
	await host.ready();
	const normalized = resolve(cwd);
	const found = await host.discoverProject(normalized, options.fileName);
	const active = host.activeProject();
	if (!found) {
		if (!active) return {
			action: "none",
			cwd: normalized
		};
		await host.deactivateProject();
		return {
			action: "deactivated",
			cwd: normalized,
			previous: structuredClone(active)
		};
	}
	if (active && host.sameProjectRoot(dirname(active.file), found.root)) return {
		action: "unchanged",
		cwd: normalized,
		active: structuredClone(active),
		file: found
	};
	const result = await host.activateProject(normalized, {
		fileName: options.fileName,
		apply: options.apply !== false,
		watch: options.watch !== false
	});
	return {
		action: "activated",
		cwd: normalized,
		active: result.active,
		file: result.file
	};
}
// src/diagnose.ts
/** Inspect one scope for the four supported conflict classes. */
function diagnoseScope(state, scope, active = {}, windows = process.platform === "win32") {
	const diagnostics = [];
	const chain = scopeChain(state, scope, active);
	const seen = /* @__PURE__ */ new Map();
	for (const node of chain) {
		const entries = state.entries[node.id] ?? {};
		const local = /* @__PURE__ */ new Map();
		for (const entry of Object.values(entries)) {
			const id = keyId(entry.key, windows);
			if (local.has(id)) diagnostics.push({
				code: "C_amb",
				legacyCode: "C_case",
				severity: "error",
				scope: node.id,
				key: entry.key,
				message: `duplicate key differing only by case in ${node.id}: ${local.get(id)} / ${entry.key}`,
				fix: "keep one spelling and remove the other"
			});
			local.set(id, entry.key);
			const list = seen.get(id) ?? [];
			list.push({
				key: entry.key,
				scope: node.id,
				value: entry.value,
				strategy: entry.strategy
			});
			seen.set(id, list);
		}
	}
	const pathKey = keyId("PATH", windows);
	for (const [id, list] of seen) {
		if (id === pathKey) continue;
		let lastMask = -1;
		for (const [index, item] of list.entries()) if (item.strategy === "mask") lastMask = index;
		const contributing = list.slice(lastMask + 1).filter((item) => item.strategy !== "mask");
		const scopes = new Set(contributing.map((item) => item.scope));
		if (scopes.size < 2) continue;
		if (new Set(contributing.map((item) => item.value)).size <= 1) continue;
		const last = contributing[contributing.length - 1];
		diagnostics.push({
			code: "C_shadow",
			severity: "info",
			scope,
			key: last.key,
			message: `${last.key} is defined in ${scopes.size} scopes; ${last.scope} wins`,
			fix: "remove the weaker definition when it is no longer needed"
		});
	}
	const pathList = seen.get(pathKey) ?? [];
	if (pathList.length > 0) {
		const contributing = [];
		for (const item of pathList) if (item.strategy === "mask") contributing.length = 0;
		else {
			if (item.strategy === "replace") contributing.length = 0;
			contributing.push(item);
		}
		const counts = /* @__PURE__ */ new Map();
		for (const item of contributing) for (const segment of splitPath(item.value, windows)) {
			const key = normalizeSegment(segment, windows);
			if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
		}
		for (const [segment, count] of counts) if (count > 1) diagnostics.push({
			code: "C_dup",
			legacyCode: "C_path",
			severity: "warning",
			scope,
			key: "PATH",
			message: `PATH segment appears ${count} times: ${segment}`,
			fix: "run env_diagnose --fix or rewrite the layer that duplicates it"
		});
	}
	for (const node of chain) {
		const ledger = state.ledgers[node.id];
		if (!ledger) continue;
		for (const [runtimeId, segment] of Object.entries(ledger.managed)) if (!existsSync(segment)) diagnostics.push({
			code: "C_miss",
			legacyCode: "C_missing",
			severity: "warning",
			scope: node.id,
			key: "PATH",
			message: `managed PATH segment for ${runtimeId} no longer exists: ${segment}`,
			fix: "reinstall or re-activate that runtime"
		});
	}
	return diagnostics;
}
/** Inspect every known scope. */
function diagnoseAll(state, active = {}, windows = process.platform === "win32") {
	const out = [];
	const seen = /* @__PURE__ */ new Set();
	for (const scope of Object.keys(state.scopes)) for (const diagnostic of diagnoseScope(state, scope, active, windows)) {
		const id = `${diagnostic.code}|${diagnostic.scope}|${diagnostic.key ?? ""}|${diagnostic.message}`;
		if (seen.has(id)) continue;
		seen.add(id);
		out.push(diagnostic);
	}
	return out;
}
// src/interpolate.ts
/**
* `${VAR}` interpolation over a resolved value map.
* @module dsh-env-core/interpolate
*/
const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/;
const ESCAPE = "\0";
/** Maximum references resolved in one value and maximum nesting depth. */
const MAX_EXPANSION_STEPS = 64;
/**
* Maximum size of one expanded value in UTF-16 code units.
*
* The per-value reference guard and depth cap do not bound the output size:
* doubling templates (`A=${B}${B}`, `B=${C}${C}`, …) stay under both caps and
* would otherwise expand to terabytes of string before any limit fires. The
* cap keeps interpolation linear in the number of stored values and turns a
* hostile chain into a deterministic `E_VALUE_INVALID` instead of an OOM.
*/
const MAX_EXPANDED_CHARS = 262144;
function expandedTooLarge() {
	throw new EnvError(ErrorCode.valueInvalid, `interpolated value exceeds ${MAX_EXPANDED_CHARS} characters`);
}
function expand(text, values, windows) {
	const stack = [];
	const memo = /* @__PURE__ */ new Map();
	const expandOne = (input, depth) => {
		let output = input.replaceAll("$${", `${ESCAPE}{`);
		let offset = 0;
		let guard = 0;
		let secret = false;
		while (offset < output.length) {
			const match = REFERENCE.exec(output.slice(offset));
			if (!match) {
				if (output.length > 262144) expandedTooLarge();
				return {
					value: output,
					secret
				};
			}
			const start = offset + (match.index ?? 0);
			const id = keyId(match[1], windows);
			const found = values.get(id);
			if (!found) {
				offset = start + match[0].length;
				continue;
			}
			if (stack.includes(id)) throw new EnvError(ErrorCode.referenceCycle, `circular reference: ${[...stack, id].join(" -> ")}`);
			guard += 1;
			if (guard > MAX_EXPANSION_STEPS) throw new EnvError(ErrorCode.referenceCycle, "reference expansion exceeded 64 steps");
			if (depth >= MAX_EXPANSION_STEPS) throw new EnvError(ErrorCode.referenceCycle, "reference expansion exceeded 64 steps");
			let nested = memo.get(id);
			if (!nested) {
				stack.push(id);
				nested = expandOne(found.value, depth + 1);
				stack.pop();
				memo.set(id, nested);
			}
			const tail = output.slice(start + match[0].length);
			if (start + nested.value.length + tail.length > 262144) expandedTooLarge();
			if (found.secret || nested.secret) secret = true;
			output = output.slice(0, start) + nested.value + tail;
			offset = start + nested.value.length;
		}
		return {
			value: output,
			secret
		};
	};
	return expandOne(text, 0);
}
/**
* Expand `${VAR}` in every resolved value.
*
* Unknown names stay literal so OS templates such as `${HOME}` are not
* destroyed; a cycle throws {@link ErrorCode.referenceCycle}. Escaped
* `$${VAR}` is unescaped after expansion and never treated as a reference.
* Secretness propagates through references: a plain key that inlines a secret
* value is marked secret so every mask/export/reveal gate covers it as well.
*/
function interpolateValues(values, windows = process.platform === "win32") {
	const raw = new Map(values);
	for (const [key, item] of raw) {
		const expanded = expand(item.value, raw, windows);
		values.set(key, {
			...item,
			value: expanded.value.replaceAll(`${ESCAPE}{`, "${"),
			secret: item.secret || expanded.secret
		});
	}
}
// src/merge.ts
/** Keep the first spelling of each canonical segment; order stays meaningful. */
function dedupePath(segments, windows) {
	const seen = /* @__PURE__ */ new Set();
	const out = [];
	for (const segment of segments) {
		const key = normalizeSegment(segment, windows);
		if (!key || seen.has(key)) continue;
		seen.add(key);
		out.push(segment);
	}
	return out;
}
/**
* Resolve visible entries by applying layers in order.
* PATH is composed segment-wise; other keys follow their strategy.
*/
function resolveLayers(layers, windows = process.platform === "win32") {
	const values = /* @__PURE__ */ new Map();
	const contributors = /* @__PURE__ */ new Map();
	const pathSegments = [];
	let pathKind = "path";
	let pathSecret = false;
	let pathSources = [];
	for (const layer of layers) {
		const entries = Object.values(layer.entries).sort((a, b) => a.priority - b.priority);
		for (const entry of entries) {
			const id = keyId(entry.key, windows);
			if (isPathKey(entry.key, windows)) {
				if (entry.strategy === "mask") {
					pathSegments.length = 0;
					pathSources = [];
					continue;
				}
				const incoming = splitPath(entry.value, windows);
				let next;
				const replacing = entry.strategy === "replace" || pathSegments.length === 0;
				if (replacing) {
					next = incoming;
					pathSources = [layer.scope];
				} else if (entry.strategy === "prepend") {
					next = [...incoming, ...pathSegments];
					if (!pathSources.includes(layer.scope)) pathSources.push(layer.scope);
				} else {
					next = [...pathSegments, ...incoming];
					if (!pathSources.includes(layer.scope)) pathSources.push(layer.scope);
				}
				pathSegments.length = 0;
				pathSegments.push(...next);
				pathKind = entry.kind;
				pathSecret = replacing ? entry.kind === "secret" : pathSecret || entry.kind === "secret";
				continue;
			}
			if (entry.strategy === "mask") {
				values.delete(id);
				contributors.delete(id);
				continue;
			}
			if (entry.strategy !== "replace") throw new EnvError(ErrorCode.strategyInvalid, `strategy ${entry.strategy} is only valid for PATH, got key ${entry.key}`);
			const existing = values.get(id);
			values.set(id, {
				key: entry.key,
				value: entry.value,
				kind: entry.kind,
				secret: entry.kind === "secret",
				sources: existing ? [...existing.sources, layer.scope] : [layer.scope]
			});
			const list = contributors.get(id) ?? [];
			list.push(layer.scope);
			contributors.set(id, list);
		}
	}
	if (pathSegments.length > 0 || pathSources.length > 0) {
		const effective = dedupePath(pathSegments, windows);
		values.set(keyId("PATH", windows), {
			key: "PATH",
			value: joinPath(effective, windows),
			kind: pathKind,
			secret: pathSecret,
			sources: pathSources
		});
		contributors.set(keyId("PATH", windows), pathSources);
	}
	interpolateValues(values, windows);
	return {
		values,
		contributors
	};
}
/** Build the resolution result for inspection. */
function mergeLayers(layers, windows) {
	return resolveLayers(layers, windows);
}
// src/core-service-values.ts
var core_service_values_exports = /* @__PURE__ */ __exportAll({
	count: () => count,
	diagnose: () => diagnose,
	diffFor: () => diffFor,
	exportService: () => exportService,
	get: () => get,
	hostContract: () => hostContract,
	layerChain: () => layerChain,
	layersFor: () => layersFor,
	ledger: () => ledger,
	list: () => list,
	listScopes: () => listScopes,
	rawEntries: () => rawEntries,
	resolveService: () => resolveService,
	resolvedMap: () => resolvedMap,
	revision: () => revision,
	savePlan: () => savePlan,
	snapshots: () => snapshots,
	toView: () => toView
});
/** Current revision of one scope. */
async function revision(host, scope) {
	await host.ready();
	const id = host.scopeId(scope);
	ensureScope(host.state, id);
	return host.state.revisions[id] ?? 0;
}
/** Known scopes. */
async function listScopes(host) {
	await host.ready();
	return Object.values(host.state.scopes).sort((a, b) => a.id.localeCompare(b.id));
}
/** Resolve every visible value of a scope. */
async function resolveService(host, scope, windows) {
	await host.ready();
	const id = host.scopeId(scope);
	const merged = resolveLayers(scopeChain(host.state, id, host.activeScopes()).map((node) => ({
		scope: node.id,
		entries: host.state.entries[node.id] ?? {}
	})), windows);
	const values = {};
	for (const [idKey, value] of merged.values) values[idKey] = {
		value: value.value,
		kind: value.kind,
		secret: value.secret,
		sources: value.sources
	};
	return {
		scope: id,
		revision: host.state.revisions[id] ?? 0,
		values
	};
}
/** List entries owned by one scope. */
async function list(host, scope, options = {}) {
	await host.ready();
	const id = host.scopeId(scope);
	ensureScope(host.state, id);
	const normalizedPrefix = options.prefix ? keyId(options.prefix) : void 0;
	const all = Object.values(host.state.entries[id] ?? {}).filter((entry) => normalizedPrefix ? keyId(entry.key).startsWith(normalizedPrefix) : true).sort((a, b) => a.key.localeCompare(b.key));
	const requested = options.limit ?? 200;
	const limit = Number.isFinite(requested) ? Math.max(0, Math.trunc(requested)) : 200;
	const sliced = all.slice(0, limit);
	const entries = sliced.map((entry) => host.toView(entry, options.reveal === true));
	return {
		scope: id,
		revision: host.state.revisions[id] ?? 0,
		entries,
		total: all.length,
		truncated: all.length > sliced.length
	};
}
/**
* Count one scope without materialising or sorting its entries. The panel's
* first-paint summary only needs revision and total, so this keeps an
* 8k-entry scope off the allocation-heavy `list()` path.
*/
async function count(host, scope) {
	await host.ready();
	const id = host.scopeId(scope);
	ensureScope(host.state, id);
	return {
		scope: id,
		revision: host.state.revisions[id],
		total: Object.keys(host.state.entries[id]).length
	};
}
function toView(host, entry, reveal) {
	const masked = entry.kind === "secret" && !reveal;
	return {
		key: entry.key,
		kind: entry.kind,
		masked,
		value: masked ? "****" : entry.value,
		strategy: entry.strategy,
		priority: entry.priority,
		updatedAt: entry.updatedAt
	};
}
/** Read one resolved value with provenance and the per-layer chain. */
async function get(host, key, scope, options = {}) {
	await host.ready();
	const id = host.scopeId(scope);
	const found = (await host.resolve(id)).values[keyId(key)];
	const reveal = options.reveal === true;
	const layers = host.layerChain(id, key, reveal);
	if (!found) {
		const masks = layers.filter((row) => row.state === "masked");
		if (masks.length > 0) {
			const maskedBy = masks.map((row) => row.scope);
			return {
				scope: id,
				key,
				kind: "string",
				masked: true,
				hidden: true,
				maskedBy,
				sources: maskedBy,
				layers
			};
		}
		throw new EnvError(ErrorCode.valueInvalid, `environment variable not found: ${key}`);
	}
	const masked = found.secret && !reveal;
	return {
		scope: id,
		key,
		kind: found.kind,
		value: masked ? void 0 : found.value,
		masked,
		sources: found.sources,
		layers
	};
}
/** One row per scope in the chain, including the losing layers. */
function layerChain(host, id, key, reveal) {
	return buildLayerChain(host.layersFor(id), key, reveal);
}
function layersFor(host, id) {
	return scopeChain(host.state, id, host.activeScopes()).map((node) => ({
		scope: node.id,
		entries: host.state.entries[node.id] ?? {}
	}));
}
function diffFor(host, scope, nextEntries) {
	const chain = scopeChain(host.state, scope, host.activeScopes());
	const beforeLayers = chain.map((node) => ({
		scope: node.id,
		entries: host.state.entries[node.id] ?? {}
	}));
	const afterLayers = chain.map((node) => ({
		scope: node.id,
		entries: node.id === scope ? nextEntries : host.state.entries[node.id] ?? {}
	}));
	return diffValues(new Map([...resolveLayers(beforeLayers).values].map(([id, value]) => [id, {
		key: value.key,
		value: value.value,
		kind: value.kind,
		secret: value.secret
	}])), new Map([...resolveLayers(afterLayers).values].map(([id, value]) => [id, {
		key: value.key,
		value: value.value,
		kind: value.kind,
		secret: value.secret
	}])));
}
function savePlan(host, plan) {
	host.prunePlans();
	host.state.plans[plan.id] = plan;
}
/** Snapshots, newest first. Payloads are hydrated from their blobs. */
async function snapshots(host, scope) {
	await host.ready();
	const id = scope ? host.scopeId(scope) : void 0;
	const rows = Object.values(host.state.snapshots).filter((snapshot) => id ? snapshot.scope === id : true).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	return Promise.all(rows.map(async (snapshot) => {
		return await host.readSnapshot(snapshot.ref, false) ?? {
			...snapshot,
			entries: {}
		};
	}));
}
/** Ledger of PATH segments managed in one scope. */
async function ledger(host, scope) {
	await host.ready();
	return structuredClone(host.state.ledgers[host.scopeId(scope)] ?? {
		managed: {},
		order: []
	});
}
/** Run diagnostics for one scope or every scope. */
async function diagnose(host, scope) {
	await host.ready();
	const windows = isWindowsPlatform();
	if (scope) return diagnoseScope(host.state, host.scopeId(scope), host.activeScopes(), windows);
	return diagnoseAll(host.state, host.activeScopes(), windows);
}
/**
* Describe the host surface this instance is running on.
*
* Recomputed per call instead of captured at mount: services composed after
* core (tools, credentials, settings) only appear once their own mount ran,
* and a panel that opens later must see the steady state rather than the
* ordering artefact of the first millisecond.
*/
function hostContract(host) {
	return probeHostContract(host.ctx);
}
/** Export visible values, redacted by default. */
async function exportService(host, scope, includeSecrets = false) {
	await host.ready();
	const id = host.scopeId(scope);
	const resolved = await host.resolve(id);
	const values = {};
	const refs = {};
	const secretKeys = [];
	let redacted = false;
	for (const [key, value] of Object.entries(resolved.values)) {
		if (value.secret) secretKeys.push(key);
		if (value.secret && !includeSecrets) {
			values[key] = "****";
			redacted = true;
		} else values[key] = value.value;
		if (value.kind === "ref") refs[key] = value.value;
	}
	return {
		scope: id,
		scopes: scopeChain(host.state, id, host.activeScopes()).map((node) => node.id),
		values,
		refs,
		redacted,
		secretKeys
	};
}
/** Raw entry map of one scope, used by providers before writing. */
async function rawEntries(host, scope) {
	await host.ready();
	return structuredClone(host.state.entries[host.scopeId(scope)] ?? {});
}
/** Resolved values as a plain map, for child-process environments. */
async function resolvedMap(host, scope) {
	const resolved = await host.resolve(scope);
	const out = {};
	for (const [key, value] of Object.entries(resolved.values)) out[key] = value.value;
	return out;
}
// src/envfile.ts
const ASSIGN_RE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;
const AFTER_QUOTE_RE = /^\s*(?:#.*)?$/u;
function unquoteDouble(raw) {
	return raw.replace(/\\([nrt"\\])/g, (_match, code) => {
		if (code === "n") return "\n";
		if (code === "r") return "\r";
		if (code === "t") return "	";
		return code;
	});
}
function unterminated(line) {
	throw new EnvError(ErrorCode.valueInvalid, `line ${line}: unterminated quote`);
}
function afterQuote(rest, line) {
	if (!AFTER_QUOTE_RE.test(rest)) throw new EnvError(ErrorCode.valueInvalid, `line ${line}: unexpected text after closing quote`);
}
/**
* Read a single- or double-quoted value that may span physical lines. The
* opening quote is already consumed from `first`; `lines[startIndex]` is the
* line that owns it. Returns the decoded value, preserving literal newlines
* and escape sequences (`\n`, `\r`, `\t`, `\"`, `\\`).
*/
function readQuoted(lines, startIndex, first, quote, startLine) {
	let content = "";
	let current = first;
	let lineIndex = startIndex;
	while (true) {
		if (quote === "'") {
			const close = current.indexOf("'");
			if (close >= 0) {
				content += current.slice(0, close);
				afterQuote(current.slice(close + 1), startLine);
				return {
					value: content,
					lastIndex: lineIndex
				};
			}
			content += current;
		} else {
			let offset = 0;
			while (offset < current.length) {
				const char = current[offset];
				if (char === "\\") {
					if (offset + 1 < current.length) {
						content += char + current[offset + 1];
						offset += 2;
						continue;
					}
					content += char;
					offset += 1;
					continue;
				}
				if (char === "\"") {
					afterQuote(current.slice(offset + 1), startLine);
					return {
						value: unquoteDouble(content),
						lastIndex: lineIndex
					};
				}
				content += char;
				offset += 1;
			}
		}
		lineIndex += 1;
		if (lineIndex >= lines.length) unterminated(startLine);
		content += "\n";
		current = lines[lineIndex];
	}
}
/**
* Parse a `.env` document. Supports comments, `export` prefixes, single and
* double quotes (including quoted values that span lines), empty values and
* duplicate keys (last one wins). Values are never executed or interpolated;
* `${VAR}` stays literal.
*/
function parseEnvFile(text) {
	const rows = /* @__PURE__ */ new Map();
	const lines = text.replace(/^\uFEFF/u, "").replace(/\r\n?/g, "\n").split("\n");
	for (let index = 0; index < lines.length; index += 1) {
		const lineNumber = index + 1;
		const line = lines[index].replace(/^\s+/u, "");
		if (line.trim().length === 0 || line.startsWith("#")) continue;
		const match = ASSIGN_RE.exec(line);
		if (!match) throw new EnvError(ErrorCode.valueInvalid, `line ${lineNumber}: expected KEY=VALUE, got "${line.trim().slice(0, 40)}"`);
		const key = validateKey(match[1]);
		const raw = (match[2] ?? "").trimStart();
		let value;
		if (raw.startsWith("'") || raw.startsWith("\"")) {
			const quote = raw[0];
			const parsed = readQuoted(lines, index, raw.slice(1), quote, lineNumber);
			index = parsed.lastIndex;
			value = parsed.value;
		} else {
			const inline = raw.search(/\s#/);
			value = (inline >= 0 ? raw.slice(0, inline) : raw).trimEnd();
		}
		rows.set(key, validateValue(value));
	}
	return [...rows].map(([key, value]) => ({
		key,
		value
	}));
}
function quoteDotenv(value) {
	if (value === "") return "";
	if (/^[A-Za-z0-9_./:\\@%+=,-]*$/.test(value)) return value;
	return `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\n/g, "\\n").replace(/\r/g, "\\r")}"`;
}
/** Serialize a value map as a `.env` document. */
function toDotenv(values) {
	return Object.keys(values).sort().map((key) => `${key}=${quoteDotenv(String(values[key] ?? ""))}`).join("\n") + "\n";
}
/** Serialize a value map as a YAML mapping; every scalar is JSON-quoted. */
function toYaml(values) {
	return Object.keys(values).sort().map((key) => `${key}: ${JSON.stringify(String(values[key] ?? ""))}`).join("\n") + "\n";
}
/** Render an exported value map in the requested format. */
function formatEnvExport(values, format) {
	if (format === "dotenv") return toDotenv(values);
	if (format === "yaml") return toYaml(values);
	return JSON.stringify(values, null, 2) + "\n";
}
// src/core-service-plans.ts
var core_service_plans_exports = /* @__PURE__ */ __exportAll({
	discardPlan: () => discardPlan,
	fixIssues: () => fixIssues,
	getPlan: () => getPlan,
	importEnv: () => importEnv,
	planBatch: () => planBatch,
	planOps: () => planOps,
	planPath: () => planPath,
	planSet: () => planSet,
	planUnset: () => planUnset,
	preview: () => preview
});
/** Drop a staged plan without touching entries; returns whether it existed. */
async function discardPlan(host, planId) {
	await host.ready();
	if (!(planId in host.state.plans)) return false;
	delete host.state.plans[planId];
	await host.persist();
	return true;
}
/** Stage one entry write; returns a plan that must be applied. */
async function planSet(host, scope, key, value, options = {}) {
	await host.ready();
	const id = host.scopeId(scope);
	if (ensureScope(host.state, id).readOnly) throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
	const entry = createEntry(key, value, options);
	const nextEntries = applyOps(host.state.entries[id] ?? {}, [{
		op: "set",
		entry
	}]);
	const diff = host.diffFor(id, nextEntries);
	const plan = createPlan(host.state, id, [{
		op: "set",
		entry
	}], diff, options.actor ?? "tool:env_set", host.config.planTtlMs, void 0, host.now());
	host.savePlan(plan);
	await host.persist();
	return plan;
}
/** Stage one or more removals. */
async function planUnset(host, scope, keys, actor = "tool:env_unset") {
	await host.ready();
	const id = host.scopeId(scope);
	if (ensureScope(host.state, id).readOnly) throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
	const ops = keys.map((key) => ({
		op: "unset",
		key: validateKey(key)
	}));
	const nextEntries = applyOps(host.state.entries[id] ?? {}, ops);
	const diff = host.diffFor(id, nextEntries);
	const plan = createPlan(host.state, id, ops, diff, actor, host.config.planTtlMs, void 0, host.now());
	host.savePlan(plan);
	await host.persist();
	return plan;
}
/** Compute the diff a patch would produce without storing a plan. */
async function preview(host, scope, patch, options = {}) {
	await host.ready();
	const id = host.scopeId(scope);
	ensureScope(host.state, id);
	const ops = Object.entries(patch).map(([key, value]) => value === null ? {
		op: "unset",
		key: validateKey(key)
	} : {
		op: "set",
		entry: createEntry(key, value, options)
	});
	return host.diffFor(id, applyOps(host.state.entries[id] ?? {}, ops));
}
/** Stage several entry writes in one revision-safe plan. */
async function planBatch(host, scope, values, options = {}) {
	await host.ready();
	const id = host.scopeId(scope);
	if (ensureScope(host.state, id).readOnly) throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
	const ops = Object.entries(values).map(([key, value]) => ({
		op: "set",
		entry: createEntry(key, value, {
			...options,
			kind: keyId(key) === "PATH" ? "path" : options.kind ?? "string",
			strategy: keyId(key) === "PATH" ? "replace" : options.strategy
		})
	}));
	let ledger;
	if (options.managed) {
		const previous = host.state.ledgers[id] ?? {
			managed: {},
			order: []
		};
		ledger = {
			managed: {
				...previous.managed,
				...options.managed
			},
			order: [.../* @__PURE__ */ new Set([...previous.order, ...options.order ?? Object.keys(options.managed)])]
		};
	}
	const nextEntries = applyOps(host.state.entries[id] ?? {}, ops);
	const diff = host.diffFor(id, nextEntries);
	const plan = createPlan(host.state, id, ops, diff, options.actor ?? "tool:env_set", host.config.planTtlMs, ledger, host.now());
	host.savePlan(plan);
	await host.persist();
	return plan;
}
/** Stage an arbitrary set of validated operations in one revision-safe plan. */
async function planOps(host, scope, ops, actor = "tool:env_fix", ledger) {
	await host.ready();
	const id = host.scopeId(scope);
	if (ensureScope(host.state, id).readOnly) throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
	const nextEntries = applyOps(host.state.entries[id] ?? {}, ops);
	const diff = host.diffFor(id, nextEntries);
	const plan = createPlan(host.state, id, ops, diff, actor, host.config.planTtlMs, ledger, host.now());
	host.savePlan(plan);
	await host.persist();
	return plan;
}
/** Parse a `.env` document and stage every record as one plan. */
async function importEnv(host, scope, content, options = {}) {
	const records = parseEnvFile(content);
	if (records.length === 0) throw new EnvError(ErrorCode.valueInvalid, "no KEY=VALUE records found in the document");
	const values = Object.fromEntries(records.map((row) => [row.key, row.value]));
	return {
		plan: await host.planBatch(scope, values, {
			...options,
			actor: options.actor ?? "tool:env_import"
		}),
		count: records.length,
		keys: records.map((row) => row.key)
	};
}
/**
* Stage the safe, reversible part of a repair: case duplicates in one scope,
* duplicate PATH segments and ledger entries whose directory disappeared.
* Ambiguous precedence (C_shadow / C_amb) is reported, not rewritten.
*/
async function fixIssues(host, scope) {
	await host.ready();
	const id = host.scopeId(scope);
	if (ensureScope(host.state, id).readOnly) throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
	const actions = [];
	const ops = [];
	const entries = host.state.entries[id] ?? {};
	const seen = /* @__PURE__ */ new Map();
	for (const entry of Object.values(entries).sort((a, b) => a.key.localeCompare(b.key))) {
		const normalized = keyId(entry.key);
		const first = seen.get(normalized);
		if (first !== void 0 && first !== entry.key) {
			ops.push({
				op: "unset",
				key: entry.key,
				exact: true
			});
			actions.push(`remove case-duplicate key ${entry.key} (keeping ${first})`);
		} else seen.set(normalized, entry.key);
	}
	const pathKey = seen.get("PATH");
	const pathEntry = pathKey === void 0 ? void 0 : entries[pathKey];
	const ledger = structuredClone(host.state.ledgers[id] ?? {
		managed: {},
		order: []
	});
	let ledgerChanged = false;
	const missing = [];
	for (const [runtimeId, segment] of Object.entries(ledger.managed)) if (!existsSync(segment)) {
		missing.push(segment);
		delete ledger.managed[runtimeId];
		ledger.order = ledger.order.filter((item) => item !== runtimeId);
		ledgerChanged = true;
		actions.push(`drop dangling PATH ledger entry for ${runtimeId}: ${segment}`);
	}
	const nextLedger = ledgerChanged ? ledger : void 0;
	if (pathEntry) {
		const windows = isWindowsPlatform();
		const seenSegments = /* @__PURE__ */ new Set();
		const next = joinPath(splitPath(pathEntry.value).filter((segment) => {
			const normalized = normalizeSegment(segment, windows);
			if (!normalized) {
				actions.push(`remove empty PATH segment`);
				return false;
			}
			if (seenSegments.has(normalized)) {
				actions.push(`remove duplicate PATH segment ${segment}`);
				return false;
			}
			if (missing.some((prefix) => {
				const prefixKey = normalizeSegment(prefix, windows);
				return normalized === prefixKey || normalized.startsWith(`${prefixKey}${windows ? "\\" : "/"}`) || windows && normalized.startsWith(`${prefixKey}/`);
			})) {
				actions.push(`remove dangling PATH segment ${segment}`);
				return false;
			}
			seenSegments.add(normalized);
			return true;
		}));
		if (next !== pathEntry.value) ops.push({
			op: "set",
			entry: createEntry(pathEntry.key, next, {
				kind: "path",
				strategy: "replace",
				actor: "tool:env_fix"
			})
		});
	}
	if (ops.length === 0 && !nextLedger) return { actions };
	return {
		plan: await host.planOps(id, ops, "tool:env_fix", nextLedger),
		actions
	};
}
/** Stage a PATH rewrite that replaces managed segments. */
async function planPath(host, scope, value, managed, order, actor = "tool:runtime_use") {
	await host.ready();
	const id = host.scopeId(scope);
	if (ensureScope(host.state, id).readOnly) throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
	const entry = createEntry("PATH", value, {
		kind: "path",
		strategy: "replace",
		actor
	});
	const previous = host.state.ledgers[id] ?? {
		managed: {},
		order: []
	};
	const ledger = {
		managed: {
			...previous.managed,
			...managed
		},
		order: [.../* @__PURE__ */ new Set([...previous.order, ...order])]
	};
	const nextEntries = applyOps(host.state.entries[id] ?? {}, [{
		op: "set",
		entry
	}]);
	const diff = host.diffFor(id, nextEntries);
	const plan = createPlan(host.state, id, [{
		op: "set",
		entry
	}], diff, actor, host.config.planTtlMs, ledger, host.now());
	host.savePlan(plan);
	await host.persist();
	return plan;
}
/** Read a staged plan. */
async function getPlan(host, planId) {
	await host.ready();
	const plan = host.state.plans[planId];
	if (!plan) throw new EnvError(ErrorCode.planExpired, `plan not found: ${planId}`);
	return plan;
}
// src/core-service-journal.ts
var core_service_journal_exports = /* @__PURE__ */ __exportAll({
	acknowledgeAuditPending: () => acknowledgeAuditPending,
	allJournal: () => allJournal,
	appendJournal: () => appendJournal,
	auditArchiveErrors: () => auditArchiveErrors,
	clearAuditRetry: () => clearAuditRetry,
	collectAuditPending: () => collectAuditPending,
	deleteJournalFiles: () => deleteJournalFiles,
	flushAuditArchive: () => flushAuditArchive,
	flushJournal: () => flushJournal,
	journal: () => journal,
	pruneJournalSegments: () => pruneJournalSegments,
	queueAuditArchive: () => queueAuditArchive,
	recordAuditError: () => recordAuditError,
	recordReveal: () => recordReveal,
	restoreAuditArchive: () => restoreAuditArchive,
	scheduleAuditRetry: () => scheduleAuditRetry,
	segmentJournal: () => segmentJournal,
	validateJournal: () => validateJournal
});
/** Combine archived segments with the live journal window, sorted by seq. */
function allJournal(host) {
	return [...Object.values(host.state.journalSegments ?? {}).flatMap((segment) => segment.records ?? []), ...host.state.journal].sort((left, right) => left.seq - right.seq);
}
/** Fail fast when persisted records skip a sequence number. */
function validateJournal(host) {
	if (host.journalChecked) return;
	let previous;
	for (const record of host.allJournal()) {
		if (previous !== void 0 && record.seq !== previous + 1) throw new EnvError(ErrorCode.journalGap, `journal gap: expected seq ${previous + 1}, found ${record.seq}`);
		previous = record.seq;
	}
	host.journalChecked = true;
}
/** Append one record and move the oldest window into an immutable segment. */
function appendJournal(host, record) {
	const last = host.allJournal().at(-1);
	if (last && record.seq !== last.seq + 1) throw new EnvError(ErrorCode.journalGap, `journal gap: expected seq ${last.seq + 1}, got ${record.seq}`);
	host.state.journal.push(record);
	host.segmentJournal();
}
/**
* Append newly committed records to the independent monthly audit archive.
*
* Called only after `store.save` resolves, so a failed or rolled-back commit
* never leaves a false "ok" line in the compliance archive. `auditArchivedSeq`
* advances only for records handed to the append chain; `restoreAuditArchive`
* seeds the watermark from the archive and backfills only the missing tail.
*/
function queueAuditArchive(host) {
	if (host.config.auditArchive === false || host.auditDisposed) return;
	if (!host.auditRestored) {
		host.scheduleAuditRetry();
		return;
	}
	if ((host.state.journal.at(-1)?.seq ?? 0) <= host.auditArchivedSeq) return;
	host.collectAuditPending();
	if (host.auditPending.length === 0) return;
	if (!host.blobs?.append) {
		host.acknowledgeAuditPending();
		return;
	}
	host.auditWrites = host.auditWrites.then(() => host.flushAuditArchive());
}
/** Add every unarchived state record to the pending queue (idempotent). */
function collectAuditPending(host) {
	const queued = new Set(host.auditPending.map((record) => record.seq));
	for (const record of host.allJournal()) {
		if (record.seq <= host.auditArchivedSeq || queued.has(record.seq)) continue;
		host.auditPending.push(record);
		queued.add(record.seq);
	}
	host.auditPending.sort((left, right) => left.seq - right.seq);
}
/** Drop pending records without writing (backend has no append capability). */
function acknowledgeAuditPending(host) {
	const last = host.auditPending.at(-1)?.seq;
	if (last !== void 0) host.auditArchivedSeq = Math.max(host.auditArchivedSeq, last);
	host.auditPending = [];
}
/**
* Append pending records month by month.
*
* Sequence order is preserved and the loop stops at the first failed month:
* a later record must never overtake an earlier unarchived one, otherwise a
* restart reading only the newest file would treat the gap as archived. On
* failure the unarchived tail stays queued and a bounded backoff retry runs;
* an append that already reached the file before failing can therefore be
* retried (at-least-once), which is safer than silently dropping records.
*/
async function flushAuditArchive(host) {
	if (host.config.auditArchive === false || host.auditDisposed || !host.auditRestored) return;
	host.collectAuditPending();
	if (host.auditPending.length === 0) return;
	const blobs = host.blobs;
	if (!blobs?.append) {
		host.acknowledgeAuditPending();
		return;
	}
	const groups = [];
	for (const record of host.auditPending) {
		const month = /^\d{4}-\d{2}/.test(record.ts) ? record.ts.slice(0, 7) : host.now().toISOString().slice(0, 7);
		const tail = groups.at(-1);
		const line = `${JSON.stringify(record)}\n`;
		if (tail && tail.month === month) {
			tail.records.push(record);
			tail.data += line;
		} else groups.push({
			month,
			records: [record],
			data: line
		});
	}
	let archivedCount = 0;
	let lastSeq = host.auditArchivedSeq;
	for (const group of groups) {
		try {
			await blobs.append(`audit/${group.month}.ndjson`, group.data, { durable: host.config.journalFsync === true });
		} catch (error) {
			host.recordAuditError(`${group.month}: ${error.message}`);
			host.scheduleAuditRetry();
			break;
		}
		archivedCount += group.records.length;
		lastSeq = Math.max(lastSeq, group.records.at(-1)?.seq ?? lastSeq);
	}
	if (archivedCount > 0) {
		host.auditPending = host.auditPending.slice(archivedCount);
		host.auditArchivedSeq = lastSeq;
	}
	if (host.auditPending.length === 0) {
		host.auditRetryAttempt = 0;
		host.clearAuditRetry();
	}
}
function recordAuditError(host, message) {
	const safe = sanitizeDiagnosticText(message, 240);
	host.auditErrors.push(safe);
	if (host.auditErrors.length > 20) host.auditErrors.shift();
	host.diagnostics.record({
		level: "warn",
		event: "audit.archive_failed",
		source: "core",
		message: safe
	});
}
function clearAuditRetry(host) {
	if (host.auditRetryTimer !== void 0) {
		clearTimeout(host.auditRetryTimer);
		host.auditRetryTimer = void 0;
	}
}
/** Retry a failed restore/flush with exponential backoff, capped at 60s. */
function scheduleAuditRetry(host) {
	if (host.auditDisposed || host.auditRetryTimer !== void 0) return;
	if (host.config.auditArchive === false) return;
	const delay = Math.min(6e4, host.auditRetryMs * 2 ** Math.min(host.auditRetryAttempt, 5));
	host.auditRetryAttempt += 1;
	host.auditRetryTimer = setTimeout(() => {
		host.auditRetryTimer = void 0;
		if (host.auditDisposed || host.config.auditArchive === false) return;
		host.auditWrites = host.auditWrites.then(() => host.auditRestored ? host.flushAuditArchive() : host.restoreAuditArchive());
	}, delay);
	host.auditRetryTimer.unref?.();
}
/**
* Find the newest archived sequence and append any state records the
* archive missed. Monthly files sort chronologically; only the newest file
* can contain the largest sequence, so startup reads one small tail file
* rather than the whole archive history. A failed scan leaves the cursor
* unverified and retries before any append may run.
*/
async function restoreAuditArchive(host) {
	const blobs = host.blobs;
	if (!blobs?.append) {
		host.auditRestored = true;
		return;
	}
	try {
		const newest = (await blobs.list("audit")).filter((name) => /^audit\/\d{4}-\d{2}\.ndjson$/.test(name)).sort().at(-1);
		host.auditArchivedSeq = 0;
		if (newest) {
			const lines = (await blobs.get(newest))?.trimEnd().split("\n") ?? [];
			for (let index = lines.length - 1; index >= 0; index -= 1) try {
				const seq = JSON.parse(lines[index] ?? "").seq;
				if (typeof seq === "number" && Number.isSafeInteger(seq) && seq > 0) {
					host.auditArchivedSeq = seq;
					break;
				}
			} catch {}
		}
		host.auditRestored = true;
		host.auditRetryAttempt = 0;
		host.clearAuditRetry();
		if (host.config.auditArchive === false) return;
		await host.flushAuditArchive();
	} catch (error) {
		host.auditRestored = false;
		host.recordAuditError(`restore: ${error.message}`);
		host.scheduleAuditRetry();
	}
}
/** Recent append-only audit failures, newest last (bounded to 20). */
function auditArchiveErrors(host) {
	return host.auditErrors.slice();
}
function segmentJournal(host) {
	const limit = Math.max(1, host.config.journalLimit);
	while (host.state.journal.length > limit) {
		const moved = host.state.journal.splice(0, host.state.journal.length - limit);
		const first = moved[0];
		const last = moved.at(-1);
		if (!first || !last) return;
		const segments = host.state.journalSegments ??= {};
		const id = `${first.seq}-${last.seq}`;
		const existing = segments[id];
		if (existing) {
			existing.records?.push(...moved);
			existing.count = (existing.count ?? 0) + moved.length;
			existing.to = last.seq;
			delete existing.file;
		} else segments[id] = {
			id,
			from: first.seq,
			to: last.seq,
			count: moved.length,
			records: moved
		};
	}
	host.pruneJournalSegments();
}
/** Drop archived segments beyond the count/age window; queue their files. */
function pruneJournalSegments(host) {
	const segments = Object.values(host.state.journalSegments ?? {}).sort((a, b) => a.from - b.from);
	const max = Math.max(1, host.config.journalMaxSegments);
	const cutoff = host.config.journalRetentionDays > 0 ? host.now().getTime() - host.config.journalRetentionDays * 864e5 : void 0;
	const drop = (segment) => {
		if (segment.file) host.journalDeletes.push(segment.file);
		delete host.state.journalSegments?.[segment.id];
	};
	while (segments.length > max) {
		const oldest = segments.shift();
		if (oldest) drop(oldest);
	}
	if (cutoff !== void 0) for (const segment of segments) {
		const stamp = segment.records?.[0]?.ts;
		if (!stamp) continue;
		if (new Date(stamp).getTime() < cutoff) drop(segment);
		else break;
	}
}
/** Mirror archived segments to `<data>/journal/<id>.ndjson`; failures only warn. */
async function flushJournal(host) {
	host.pruneJournalSegments();
	if (host.blobs) for (const segment of Object.values(host.state.journalSegments ?? {})) {
		if (segment.file || !segment.records || segment.records.length === 0) continue;
		try {
			const name = `journal/${segment.id}.ndjson`;
			await host.blobs.put(name, segment.records.map((row) => JSON.stringify(row)).join("\n"), { durable: host.config.journalFsync });
			segment.file = name;
			segment.count = segment.records.length;
		} catch {}
	}
	await host.deleteJournalFiles();
}
async function deleteJournalFiles(host) {
	if (!host.blobs) {
		host.journalDeletes.length = 0;
		return;
	}
	for (const name of host.journalDeletes.splice(0)) try {
		await host.blobs.delete(name);
	} catch {}
}
/**
* Recent audit records, newest first.
*
* `offset` skips that many newest records so a caller can page through the
* archived trail without loading everything at once. `all` returns the whole
* filtered trail in one call; it is intended for file export, not for the
* interactive panel.
*/
async function journal(host, options = {}) {
	await host.ready();
	const scope = options.scope ? host.scopeId(options.scope) : void 0;
	const all = host.allJournal();
	const filtered = all.filter((record) => (scope ? record.scope === scope || record.scope.startsWith(`${scope}:`) : true) && (options.op ? record.op === options.op : true));
	const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
	const offset = options.all ? 0 : Math.min(Math.max(options.offset ?? 0, 0), filtered.length);
	const end = filtered.length - offset;
	const start = options.all ? 0 : Math.max(0, end - limit);
	const byOp = {};
	const byScope = {};
	for (const record of all) {
		byOp[record.op] = (byOp[record.op] ?? 0) + 1;
		byScope[record.scope] = (byScope[record.scope] ?? 0) + 1;
	}
	return {
		records: filtered.slice(start, end).reverse(),
		total: filtered.length,
		offset,
		limit: options.all ? filtered.length : limit,
		summary: {
			byOp,
			byScope,
			lastAt: all.at(-1)?.ts
		},
		archive: {
			enabled: host.config.auditArchive !== false && Boolean(host.blobs?.append),
			errors: host.auditErrors.slice(-5)
		}
	};
}
/**
* Record that clear-text secret values left the plugin.
*
* Reveals are reads, so this never advances a scope revision; it only appends
* an audit row carrying the scope, actor and key names. Values are never
* stored. Session scopes stay in memory by design, matching apply/rollback,
* which skip session audits for the same reason.
*
* @param scope scope whose resolved view was revealed
* @param keys keys whose clear-text value was disclosed
* @param actor stable caller id such as `tool:env_get`
* @returns whether the row was persisted, the normalized keys and, when it
*   was not, a machine-readable reason
*/
async function recordReveal(host, scope, keys, actor = "tool:env_get") {
	await host.ready();
	const id = host.scopeId(scope);
	const normalized = [...new Set(keys.map((key) => String(key).trim()).filter((key) => key.length > 0))].sort();
	if (normalized.length === 0) return {
		recorded: false,
		keys: [],
		reason: "no-keys"
	};
	if (isSessionScope(id)) return {
		recorded: false,
		keys: normalized,
		reason: "session"
	};
	return host.commits.run(async () => {
		host.state.seq += 1;
		const seq = host.state.seq;
		host.appendJournal({
			seq,
			ts: host.stamp(),
			op: "reveal",
			scope: id,
			actor,
			result: "ok",
			warnings: [],
			keys: normalized
		});
		try {
			await host.persist();
		} catch (error) {
			host.recordDiagnostic({
				level: "warn",
				event: "audit.reveal_persist_failed",
				source: "core",
				op: "reveal",
				scope: id,
				keys: normalized,
				message: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error))
			});
			return {
				recorded: false,
				keys: normalized,
				seq,
				reason: "persist-failed"
			};
		}
		return {
			recorded: true,
			keys: normalized,
			seq
		};
	});
}
// src/core-service-snapshots.ts
var core_service_snapshots_exports = /* @__PURE__ */ __exportAll({
	collectSnapshotBlobs: () => collectSnapshotBlobs,
	commitRollback: () => commitRollback,
	prepareSnapshot: () => prepareSnapshot,
	readSnapshot: () => readSnapshot,
	rollback: () => rollback,
	snapshotBlob: () => snapshotBlob
});
function snapshotBlob(host, snapshot) {
	return `snapshots/${snapshot.digest ?? snapshot.ref}.json`;
}
async function readSnapshot(host, ref, required = true) {
	const snapshot = host.state.snapshots[ref];
	if (!snapshot) {
		if (!required) return void 0;
		throw new EnvError(ErrorCode.snapshotMissing, `snapshot not found: ${ref}`);
	}
	if (snapshot.entries) return structuredClone(snapshot);
	if (!host.blobs) {
		if (!required) return void 0;
		throw new EnvError(ErrorCode.snapshotMissing, `snapshot payload is unavailable: ${ref}`);
	}
	const text = await host.blobs.get(host.snapshotBlob(snapshot));
	if (!text) {
		if (!required) return void 0;
		throw new EnvError(ErrorCode.snapshotMissing, `snapshot payload is missing: ${ref}`);
	}
	const payload = JSON.parse(text);
	return structuredClone({
		...snapshot,
		entries: payload.entries ?? {},
		ledger: payload.ledger ?? snapshot.ledger
	});
}
/**
* Persist a content-addressed snapshot. Entries go to a blob when the store
* provides one, keeping the state document small; otherwise they stay inline.
*/
async function prepareSnapshot(host, scope, entries, reason = "apply", protect) {
	const ledger = structuredClone(host.state.ledgers[scope] ?? {
		managed: {},
		order: []
	});
	const payload = JSON.stringify({
		scope,
		entries: Object.keys(entries).sort().map((key) => {
			const entry = entries[key];
			return [key, {
				value: entry.value,
				kind: entry.kind,
				strategy: entry.strategy,
				priority: entry.priority
			}];
		}),
		ledger: {
			managed: Object.keys(ledger.managed).sort().map((key) => [key, ledger.managed[key]]),
			order: ledger.order
		}
	});
	const digest = createHash("sha256").update(payload).digest("hex");
	const ref = `snap-${digest.slice(0, 16)}`;
	const existing = host.state.snapshots[ref];
	if (existing) {
		if (existing.entries) return ref;
		if (host.blobs && await host.blobs.get(host.snapshotBlob(existing)) !== void 0) return ref;
	}
	const createdAt = host.stamp();
	const base = {
		ref,
		digest,
		scope,
		revision: host.state.revisions[scope] ?? 0,
		createdAt,
		keyCount: Object.keys(entries).length,
		ledger,
		reason
	};
	if (host.blobs && !isSessionScope(scope)) {
		await host.blobs.put(host.snapshotBlob(base), JSON.stringify({
			entries,
			ledger
		}));
		host.state.snapshots[ref] = base;
	} else host.state.snapshots[ref] = {
		...base,
		entries: structuredClone(entries)
	};
	const refs = Object.values(host.state.snapshots).filter((item) => item.scope === scope).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	while (refs.length > host.config.maxSnapshots) {
		const index = refs.findIndex((item) => item.ref !== protect);
		if (index < 0) break;
		const oldest = refs.splice(index, 1)[0];
		if (oldest) delete host.state.snapshots[oldest.ref];
	}
	await host.collectSnapshotBlobs();
	return ref;
}
/** Delete snapshot blobs that no scope metadata references any more. */
async function collectSnapshotBlobs(host) {
	if (!host.blobs) return;
	try {
		const referenced = new Set(Object.values(host.state.snapshots).map((snapshot) => `snapshots/${snapshot.digest ?? snapshot.ref}.json`));
		for (const name of await host.blobs.list("snapshots")) if (!referenced.has(name)) await host.blobs.delete(name);
	} catch {}
}
/** Restore one snapshot as a new, itself undoable revision. */
async function rollback(host, ref, actor = "tool:env_rollback") {
	await host.ready();
	return host.commits.run(() => host.commitRollback(ref, actor));
}
async function commitRollback(host, ref, actor) {
	const snapshot = await host.readSnapshot(ref, true);
	const entries = snapshot.entries ?? {};
	const scope = snapshot.scope;
	const current = host.state.entries[scope] ?? {};
	const revisionBefore = host.state.revisions[scope] ?? 0;
	const diff = host.diffFor(scope, entries);
	const compensation = await host.prepareSnapshot(scope, current, "rollback", ref);
	const restore = {
		ledger: host.state.ledgers[scope],
		journal: [...host.state.journal],
		segments: structuredClone(host.state.journalSegments ?? {}),
		seq: host.state.seq
	};
	try {
		host.state.entries[scope] = structuredClone(entries);
		if (snapshot.ledger) host.state.ledgers[scope] = structuredClone(snapshot.ledger);
		host.state.revisions[scope] = revisionBefore + 1;
		if (!isSessionScope(scope)) {
			host.state.seq += 1;
			host.appendJournal({
				seq: host.state.seq,
				ts: host.stamp(),
				op: "rollback",
				scope,
				before: compensation,
				after: ref,
				actor,
				result: "ok",
				warnings: [],
				keys: diff.filter((row) => row.action !== "unchanged").map((row) => row.key),
				diff
			});
			await host.flushJournal();
		}
		await host.persist();
	} catch (error) {
		host.state.entries[scope] = current;
		host.state.revisions[scope] = revisionBefore;
		if (restore.ledger) host.state.ledgers[scope] = restore.ledger;
		else delete host.state.ledgers[scope];
		host.state.journal = restore.journal;
		host.state.journalSegments = restore.segments;
		host.state.seq = restore.seq;
		try {
			await host.persist();
		} catch {}
		throw error;
	}
	host.emit("env/changed", {
		scope,
		keys: Object.keys(current),
		revision: host.state.revisions[scope],
		op: "rollback"
	});
	return {
		scope,
		revision: host.state.revisions[scope] ?? 0,
		applied: Object.keys(entries).length,
		skipped: 0,
		diff,
		snapshotRef: compensation
	};
}
// src/core-service-apply.ts
var core_service_apply_exports = /* @__PURE__ */ __exportAll({
	apply: () => apply$1,
	commitExternal: () => commitExternal,
	commitExternalEntries: () => commitExternalEntries,
	commitPlan: () => commitPlan,
	emit: () => emit,
	fixPath: () => fixPath
});
/** Apply a staged plan. Commits are serialized so one plan applies once. */
async function apply$1(host, planId, actor = "tool:env_apply") {
	await host.ready();
	return host.commits.run(() => host.commitPlan(planId, actor));
}
async function commitPlan(host, planId, actor) {
	const plan = host.state.plans[planId];
	if (!plan) throw new EnvError(ErrorCode.planExpired, `plan not found: ${planId}`);
	if (new Date(plan.expiresAt).getTime() < host.now().getTime()) {
		delete host.state.plans[planId];
		try {
			await host.persist();
		} catch (error) {
			host.state.plans[planId] = plan;
			try {
				await host.persist();
			} catch {}
			throw new EnvError(ErrorCode.stateInconsistent, `plan ${planId} expired, but its cleanup could not be saved: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
		}
		throw new EnvError(ErrorCode.planExpired, `plan expired: ${planId}`);
	}
	const current = host.state.revisions[plan.scope] ?? 0;
	if (current !== plan.baseRevision) throw new EnvError(ErrorCode.conflictRevision, `scope changed since the plan was created (expected ${plan.baseRevision}, got ${current})`);
	const before = host.state.entries[plan.scope] ?? {};
	const snapshot = await host.prepareSnapshot(plan.scope, before);
	const next = applyOps(before, plan.ops);
	const keys = plan.ops.map((op) => op.op === "set" ? op.entry.key : op.key);
	const restore = {
		revision: current,
		ledger: host.state.ledgers[plan.scope],
		seq: host.state.seq,
		journal: [...host.state.journal],
		segments: structuredClone(host.state.journalSegments ?? {})
	};
	try {
		host.state.entries[plan.scope] = next;
		host.state.revisions[plan.scope] = current + 1;
		if (plan.ledger) host.state.ledgers[plan.scope] = plan.ledger;
		delete host.state.plans[planId];
		if (!isSessionScope(plan.scope)) {
			host.state.seq += 1;
			host.appendJournal({
				seq: host.state.seq,
				ts: host.stamp(),
				op: "apply",
				scope: plan.scope,
				before: snapshot,
				after: String(host.state.revisions[plan.scope]),
				actor,
				result: "ok",
				warnings: [],
				keys,
				diff: plan.diff
			});
			await host.flushJournal();
		}
		await host.persist();
	} catch (error) {
		host.state.entries[plan.scope] = before;
		host.state.revisions[plan.scope] = restore.revision;
		if (restore.ledger) host.state.ledgers[plan.scope] = restore.ledger;
		else delete host.state.ledgers[plan.scope];
		host.state.plans[planId] = plan;
		host.state.seq = restore.seq;
		host.state.journal = restore.journal;
		host.state.journalSegments = restore.segments;
		try {
			await host.persist();
		} catch {}
		throw error;
	}
	host.emit("env/changed", {
		scope: plan.scope,
		keys,
		revision: host.state.revisions[plan.scope],
		op: "apply"
	});
	return {
		scope: plan.scope,
		revision: host.state.revisions[plan.scope] ?? 0,
		applied: plan.ops.filter((op) => op.op === "set").length,
		skipped: 0,
		diff: plan.diff,
		snapshotRef: snapshot
	};
}
function emit(host, name, payload) {
	const ctx = host.ctx;
	try {
		ctx.emit?.(name, payload);
	} catch (error) {
		host.recordDiagnostic({
			level: "warn",
			event: "event.listener_failed",
			source: "core",
			op: name,
			message: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error))
		});
	}
}
/** Remove duplicate PATH segments in one scope. */
async function fixPath(host, scope) {
	await host.ready();
	const id = host.scopeId(scope);
	const entries = host.state.entries[id] ?? {};
	const path = Object.values(entries).find((entry) => keyId(entry.key) === "PATH");
	if (!path) return void 0;
	const windows = isWindowsPlatform();
	const seen = /* @__PURE__ */ new Set();
	const next = joinPath(splitPath(path.value, windows).filter((segment) => {
		const key = normalizeSegment(segment, windows);
		if (!key || seen.has(key)) return false;
		seen.add(key);
		return true;
	}));
	if (next === path.value) return void 0;
	return host.planSet(id, "PATH", next, {
		kind: "path",
		strategy: "replace",
		actor: "tool:env_diagnose"
	});
}
/**
* Apply one external provider snapshot. The default `replace` mode matches a
* full provider export and drops unlisted keys; `merge` updates only the keys
* present in `values`. Vault references are never replaced by plaintext in
* either mode.
*/
async function commitExternal(host, scope, values, options = {}) {
	await host.ready();
	const mode = options.mode ?? "replace";
	if (mode !== "replace" && mode !== "merge") throw new EnvError(ErrorCode.valueInvalid, `unknown external commit mode: ${String(mode)}`);
	return host.commits.run(() => host.commitExternalEntries(scope, values, mode));
}
async function commitExternalEntries(host, scope, values, mode) {
	const id = host.scopeId(scope);
	if (ensureScope(host.state, id).readOnly) throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
	const before = host.state.entries[id] ?? {};
	const byId = new Map(Object.values(before).map((entry) => [keyId(entry.key), entry]));
	const entries = mode === "merge" ? { ...before } : {};
	const warnings = [];
	for (const [key, value] of Object.entries(values)) {
		const existing = byId.get(keyId(key));
		if (existing?.kind === "ref") {
			entries[existing.key] = existing;
			warnings.push(`kept vault reference for ${existing.key}; external plaintext ignored`);
			continue;
		}
		if (existing) {
			const updated = {
				...existing,
				value: createEntry(existing.key, value).value,
				updatedAt: host.stamp(),
				updatedBy: "provider"
			};
			entries[existing.key] = updated;
			byId.set(keyId(existing.key), updated);
		} else {
			const created = createEntry(key, value, { actor: "provider" });
			entries[created.key] = created;
			byId.set(keyId(created.key), created);
		}
	}
	const diff = host.diffFor(id, entries);
	const snapshot = await host.prepareSnapshot(id, before, "external");
	const previousRevision = host.state.revisions[id] ?? 0;
	const restore = {
		seq: host.state.seq,
		journal: [...host.state.journal],
		segments: structuredClone(host.state.journalSegments ?? {})
	};
	try {
		host.state.entries[id] = entries;
		host.state.revisions[id] = previousRevision + 1;
		if (!isSessionScope(id)) {
			host.state.seq += 1;
			host.appendJournal({
				seq: host.state.seq,
				ts: host.stamp(),
				op: "external",
				scope: id,
				before: snapshot,
				after: String(host.state.revisions[id]),
				actor: "provider",
				result: "ok",
				warnings,
				keys: diff.filter((row) => row.action !== "unchanged").map((row) => row.key),
				diff
			});
			await host.flushJournal();
		}
		await host.persist();
	} catch (error) {
		host.state.entries[id] = before;
		host.state.revisions[id] = previousRevision;
		host.state.seq = restore.seq;
		host.state.journal = restore.journal;
		host.state.journalSegments = restore.segments;
		try {
			await host.persist();
		} catch (restoreError) {
			host.recordDiagnostic({
				level: "warn",
				event: "external.restore_persist_failed",
				source: "core",
				op: "external",
				scope: id,
				keys: Object.keys(entries),
				message: sanitizeDiagnosticText(restoreError instanceof Error ? restoreError.message : String(restoreError))
			});
		}
		throw error;
	}
	host.emit("env/changed", {
		scope: id,
		keys: Object.keys(entries),
		revision: host.state.revisions[id],
		op: "external"
	});
	return host.state.revisions[id] ?? 0;
}
// src/service.ts
var EnvService = class extends CoreServiceBase {
	async init(hasExplicitStore, backendName) {
		return init(this, hasExplicitStore, backendName);
	}
};
const DOMAINS = {
	lifecycle: core_service_lifecycle_exports,
	projectWatch: core_service_projectwatch_exports,
	project: core_service_project_exports,
	projectActivation: core_service_projectactivation_exports,
	values: core_service_values_exports,
	plans: core_service_plans_exports,
	journal: core_service_journal_exports,
	snapshots: core_service_snapshots_exports,
	apply: core_service_apply_exports
};
for (const [moduleAlias, entries] of Object.entries(CORE_SERVICE_DELEGATES)) {
	const domain = DOMAINS[moduleAlias];
	for (const [name, fnName] of entries) {
		const fn = domain[fnName];
		if (typeof fn !== "function") throw new TypeError(`core service delegate missing: ${moduleAlias}.${fnName} (for ${name})`);
		Object.defineProperty(EnvService.prototype, name, {
			configurable: true,
			writable: true,
			value: function(...args) {
				return fn(this, ...args);
			}
		});
	}
}
// src/launch-env.ts
const LAUNCH_SOURCES = [
	"process",
	"project-env",
	"user-env"
];
const MAX_QUERY_KEYS = 32;
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function snapshotOf(ctx) {
	if (!isRecord(ctx)) return void 0;
	const getter = ctx.get;
	if (typeof getter === "function") try {
		const value = getter.call(ctx, "launchEnvironment", false);
		if (value !== void 0 && value !== null) return value;
	} catch {}
	try {
		return ctx.launchEnvironment;
	} catch {
		return;
	}
}
function isUsableSnapshot(value) {
	if (!isRecord(value)) return false;
	const face = value;
	return typeof face.get === "function" || typeof face.getFrom === "function";
}
function normalizeKeys(keys, platform) {
	const seen = /* @__PURE__ */ new Set();
	const output = [];
	for (const raw of keys) {
		if (typeof raw !== "string") continue;
		const key = raw.trim();
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key)) continue;
		const id = platform === "win32" ? key.toUpperCase() : key;
		if (seen.has(id)) continue;
		seen.add(id);
		output.push(key);
		if (output.length >= MAX_QUERY_KEYS) break;
	}
	return output;
}
function isLaunchSource(value) {
	return typeof value === "string" && LAUNCH_SOURCES.includes(value);
}
function entryView(key, raw) {
	if (!isRecord(raw) || typeof raw.value !== "string" || !isLaunchSource(raw.source)) return {
		key,
		found: false
	};
	const path = raw.source !== "process" && typeof raw.path === "string" && raw.path.length > 0 ? raw.path : void 0;
	return {
		key,
		found: true,
		source: raw.source,
		...path === void 0 ? {} : { path }
	};
}
function readKey(snapshot, key) {
	try {
		return entryView(key, typeof snapshot.getFrom === "function" ? snapshot.getFrom(key, LAUNCH_SOURCES) : snapshot.get?.(key));
	} catch {
		return {
			key,
			found: false,
			reason: "lookup_failed"
		};
	}
}
function processFlag(snapshot, key) {
	if (typeof snapshot.getFrom !== "function") return void 0;
	try {
		const raw = snapshot.getFrom(key, ["process"]);
		if (!isRecord(raw) || typeof raw.value !== "string") return false;
		return raw.value.length > 0;
	} catch {
		return;
	}
}
function readSsh(snapshot) {
	const connection = processFlag(snapshot, "SSH_CONNECTION");
	const tty = processFlag(snapshot, "SSH_TTY");
	if (connection === void 0 && tty === void 0) return void 0;
	return connection === true || tty === true;
}
/**
* Query the optional host launch-environment snapshot for variable provenance.
*
* The function never returns values and never throws. Missing host slots,
* malformed snapshots, and per-key lookup failures are represented in the
* returned plain data so callers can display a truthful degraded state.
*/
function describeLaunchEnvironment(ctx, keys, options = {}) {
	const raw = snapshotOf(ctx);
	const snapshot = isUsableSnapshot(raw) ? raw : void 0;
	if (!snapshot) return {
		available: false,
		reason: raw === void 0 || raw === null ? "host_unavailable" : "invalid_snapshot",
		keys: []
	};
	try {
		const normalized = normalizeKeys(keys, options.platform ?? process.platform);
		const ssh = readSsh(snapshot);
		return {
			available: true,
			...ssh === void 0 ? {} : { ssh },
			keys: normalized.map((key) => readKey(snapshot, key))
		};
	} catch {
		return {
			available: false,
			reason: "lookup_failed",
			keys: []
		};
	}
}
// src/types.ts
/** Canonical conflict codes shared by core diagnostics and PATH probes. */
const DIAGNOSTIC_CODES = [
	"C_shadow",
	"C_amb",
	"C_dup",
	"C_ver",
	"C_miss"
];
// src/osdiff.ts
/**
* Compare one plugin scope with an operating-system environment snapshot.
* @module dsh-env-core/osdiff
*/
const WINDOWS_VAR = /%([^%]+)%/gu;
/**
* Expand `%NAME%` references inside a Windows value. Names are matched
* case-insensitively, matching how Windows resolves environment variables. A
* reference the lookup does not know is left verbatim, so an unknown variable
* never turns into an empty string.
*/
function expandWindowsVars(value, lookup = process.env) {
	return value.replace(WINDOWS_VAR, (whole, name) => {
		if (Object.hasOwn(lookup, name)) return lookup[name] ?? whole;
		const lower = name.toLowerCase();
		const found = Object.keys(lookup).find((key) => key.toLowerCase() === lower);
		return found === void 0 ? whole : lookup[found] ?? whole;
	});
}
/**
* Reduce a value to the form used by drift comparison. PATH is compared as an
* ordered list of normalized segments so `C:\a\;C:\b` and `C:\a;C:\b` agree,
* while every other key compares its text verbatim (values are case-sensitive
* even on Windows). On Windows `%NAME%` references are expanded first, because
* the registry and the plugin commonly store the same directory in those two
* forms.
*/
function comparableValue(key, value, windows, lookup = process.env) {
	const text = windows ? expandWindowsVars(value, lookup) : value;
	if (!isPathKey(key, windows)) return text;
	return splitPath(text, windows).map((segment) => normalizeSegment(segment, windows)).join(windows ? ";" : ":");
}
/**
* Compare the entries of one scope with a merged OS environment map.
*
* `os` is expected to be the merged view of the domains the caller selected
* (for example machine, user and session). Mask entries are skipped: a
* tombstone hides lower plugin layers and does not claim an OS value.
*/
function diffScopeWithOs(entries, os, options = {}) {
	const windows = options.windows ?? process.platform === "win32";
	const lookup = options.lookup ?? process.env;
	const osByKey = /* @__PURE__ */ new Map();
	const osDuplicates = [];
	for (const [name, value] of Object.entries(os)) {
		const id = keyId(name, windows);
		const existing = osByKey.get(id);
		if (existing) {
			if (existing.key !== name) osDuplicates.push(name);
			continue;
		}
		osByKey.set(id, {
			key: name,
			value
		});
	}
	const pluginByKey = /* @__PURE__ */ new Map();
	for (const entry of Object.values(entries)) {
		if (entry.strategy === "mask") continue;
		const id = keyId(entry.key, windows);
		const existing = pluginByKey.get(id);
		if (!existing || entry.priority > existing.priority) pluginByKey.set(id, entry);
	}
	const rows = [];
	const summary = {
		same: 0,
		differs: 0,
		"plugin-only": 0,
		"os-only": 0
	};
	for (const [id, entry] of pluginByKey) {
		const osRow = osByKey.get(id);
		const row = {
			key: entry.key,
			status: "plugin-only",
			pluginValue: entry.value,
			pluginKind: entry.kind,
			pluginStrategy: entry.strategy
		};
		if (osRow) {
			row.status = comparableValue(entry.key, entry.value, windows, lookup) === comparableValue(osRow.key, osRow.value, windows, lookup) ? "same" : "differs";
			row.osValue = osRow.value;
		}
		summary[row.status] += 1;
		rows.push(row);
	}
	for (const [id, osRow] of osByKey) {
		if (pluginByKey.has(id)) continue;
		summary["os-only"] += 1;
		rows.push({
			key: osRow.key,
			status: "os-only",
			osValue: osRow.value
		});
	}
	const order = {
		differs: 0,
		"os-only": 1,
		"plugin-only": 2,
		same: 3
	};
	rows.sort((left, right) => {
		const byStatus = order[left.status] - order[right.status];
		return byStatus !== 0 ? byStatus : left.key.localeCompare(right.key, "en");
	});
	return {
		rows,
		summary,
		osDuplicates
	};
}
// src/index.ts
/** Plugin name used in logs. */
const name = "dsh-env-core";
/**
* Follow the host session working directory through `agent/pre-step`. The
* bridge is optional: hosts without `workingDirectory` keep the explicit
* `env_project activate` workflow. Listener failures are warned and never
* block the model step.
*/
function mountProjectAutoActivation(ctx, service, options = {}) {
	if (options.enabled === false) return false;
	const host = ctx;
	const directory = host.get?.("workingDirectory", false);
	if (!directory || typeof directory.get !== "function" || typeof host.on !== "function") return false;
	const seen = /* @__PURE__ */ new WeakMap();
	const pending = /* @__PURE__ */ new WeakMap();
	const queues = /* @__PURE__ */ new WeakMap();
	const handler = (payload, next) => {
		const session = payload.agent?.session;
		if (!session || typeof session !== "object") return next();
		let cwd;
		try {
			cwd = directory.get(session);
		} catch (error) {
			host.logger?.warn(`dsh-env: working directory read failed: ${String(error)}`);
			service.recordDiagnostic?.({
				level: "warn",
				event: "project.working_directory_read_failed",
				source: "host",
				message: error instanceof Error ? error.message : String(error)
			});
			return next();
		}
		if (!cwd) return next();
		if (seen.get(session) === cwd && !pending.has(session)) return next();
		if (pending.get(session) === cwd) return next();
		const target = cwd;
		pending.set(session, target);
		const job = (queues.get(session) ?? Promise.resolve()).catch(() => void 0).then(async () => {
			try {
				await runWithSession(session, () => service.syncProjectDirectory(target));
				seen.set(session, target);
			} catch (error) {
				host.logger?.warn(`dsh-env: project auto activation failed for ${target}: ${String(error)}`);
				service.recordDiagnostic?.({
					level: "warn",
					event: "project.auto_activation_failed",
					source: "host",
					message: error instanceof Error ? error.message : String(error)
				});
			} finally {
				if (pending.get(session) === target) pending.delete(session);
			}
		});
		queues.set(session, job);
		return job.then(() => {
			if (queues.get(session) === job) queues.delete(session);
			return next();
		});
	};
	host.on("agent/pre-step", handler);
	return true;
}
/**
* Release a session's project pointer and watcher interest when the host
* disposes that agent. Without this hook a session that closes without an
* explicit `env_project deactivate` would keep the shared watcher and its
* owner entry alive until the whole process exits.
*/
function mountProjectDisposal(ctx, service, options = {}) {
	if (options.enabled === false) return false;
	const host = ctx;
	if (typeof host.on !== "function") return false;
	host.on("agent/disposed", (payload) => {
		const session = payload.agent?.session;
		if (!session || typeof session !== "object") return;
		runWithSession(session, () => service.deactivateProject()).catch((error) => {
			host.logger?.warn(`dsh-env: project release on session disposal failed: ${String(error)}`);
			service.recordDiagnostic?.({
				level: "warn",
				event: "project.dispose_release_failed",
				source: "host",
				message: error instanceof Error ? error.message : String(error)
			});
		});
	});
	return true;
}
/**
* Mount the engine service. A live single-writer owner in another DSH window
* is a normal multi-window state, not a fatal mount error: keep this host
* alive in idle mode so its own tools/panel report `E_STATE_LOCKED` on use
* instead of making the whole DSH application fail to start.
*/
async function apply(ctx, config) {
	configureSettings(ctx, "dsh-env-core: settings page");
	assertHostContract(probeHostContract(ctx));
	const service = new EnvService(ctx, config);
	mountProjectAutoActivation(ctx, service, { enabled: config.autoProjectActivation !== false });
	mountProjectDisposal(ctx, service);
	ctx.effect(() => () => {
		service.dispose();
	});
	try {
		await service.ready();
	} catch (error) {
		if (isEnvError(error) && error.code === ErrorCode.stateLocked) {
			ctx.logger?.warn(`dsh-env: host stays idle; ${error.message}`);
			return;
		}
		throw error;
	}
}
export { CHANGE_MARKER, Config, CoreDiagnostics, DIAGNOSTIC_CODES, ENV_KINDS, EnvError, EnvService, ErrorCode, FORWARD_HOST_LINES, FileBlobStore, FileDiagnosticSink, FileStateStore, HOST_FLOOR, KvStateStore, MAX_EXPANDED_CHARS, MemoryBlobStore, MemoryStateStore, SCOPE_ORDER, STRATEGIES, VERIFIED_HOSTS, apply, applyOps, assertHostContract, comparableValue, configureSettings, createEntry, createPlan, createState, createTraceId, currentSession, defaultDataDir, describeLaunchEnvironment, diagnoseAll, diagnoseScope, diffScopeWithOs, diffValues, discoverProjectFile, ensureScope, formatEnvExport, globToRegExp, hostContractSummary, hostTierOf, interpolateValues, isEnvError, isEnvKind, isPathKey, isStrategy, isTraceId, isValidKey, isValidValue, isWindowsPlatform, joinPath, keyId, liveConfig, matchProjectScope, mergeLayers, mountProjectAutoActivation, mountProjectDisposal, name, normalizeScopeId, normalizeSegment, normalizeState, normalizeTraceId, openKvStore, ownSettingsNamespace, parseEnvFile, parseProjectFile, parseScopeId, previewPath, probeHostContract, projectMatches, readHostVersion, reconcilePath, resolveLayers, resolveScopeId, runWithSession, sanitizeDiagnosticText, scopeChain, scopeRank, splitPath, toDotenv, toYaml, updateOwnVolatileSettings, validateKey, validateValue, watchProjectDirs };
