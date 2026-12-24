import { EnvError, ErrorCode, configureSettings, createTraceId, isTraceId, liveConfig, sanitizeDiagnosticText } from "dsh-env-core";
import { readFileSync, watch } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import Schema from "@deepseek-ai/schemastery";
// src/faces.ts
function toolsOf(ctx) {
	return ctx.tools ?? ctx.get?.("tools", false) ?? {};
}
function webServerOf(ctx) {
	return ctx.get?.("webServer", false) ?? void 0;
}
function coreOf(ctx) {
	return ctx.get?.("envCore", false) ?? void 0;
}
function systemOf(ctx) {
	return ctx.get?.("envSystem", false) ?? void 0;
}
function runtimeOf(ctx) {
	return ctx.get?.("envRuntime", false) ?? void 0;
}
// src/meta.ts
const PLUGIN_NAME = "dsh-env-client";
const VERSION = (() => {
	try {
		return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version ?? "0.0.0";
	} catch {
		return "0.0.0";
	}
})();
// src/change-feed-wait.ts
function waitForChange(context, cursor, timeoutMs, signal) {
	const { isClosed, currentRevision, settle, waiters, ensureTimer, pollNow } = context;
	const revision = currentRevision();
	const closed = isClosed();
	const at = Number.isFinite(cursor) && cursor > 0 ? Math.floor(cursor) : 0;
	if (closed) return Promise.resolve({
		revision,
		changed: false,
		reset: false,
		timeout: false,
		closed: true
	});
	if (at > revision) return Promise.resolve({
		revision,
		changed: true,
		reset: true,
		timeout: false,
		closed: false
	});
	if (at < revision) return Promise.resolve({
		revision,
		changed: true,
		reset: false,
		timeout: false,
		closed: false
	});
	if (signal?.aborted) return Promise.resolve({
		revision,
		changed: false,
		reset: false,
		timeout: true,
		closed: false
	});
	return new Promise((resolve) => {
		const waiter = {
			settled: false,
			timer: void 0,
			signal,
			finish: resolve
		};
		waiter.timer = setTimeout(() => {
			settle(waiter, {
				revision,
				changed: false,
				reset: false,
				timeout: true,
				closed: false
			});
		}, Math.min(Math.max(Number.isFinite(timeoutMs) ? timeoutMs : 25e3, 100), 55e3));
		waiter.timer.unref?.();
		if (signal) {
			waiter.onAbort = () => {
				settle(waiter, {
					revision,
					changed: false,
					reset: false,
					timeout: false,
					closed: false
				});
			};
			signal.addEventListener("abort", waiter.onAbort, { once: true });
		}
		waiters.add(waiter);
		ensureTimer();
		pollNow().catch(() => void 0);
	});
}
// src/change-feed.ts
/**
* Cross-process change feed for the panel.
*
* DSH can run more than one host process against the same `dataDir`. A browser
* `BroadcastChannel` cannot cross that process boundary, so the HTTP server
* watches the two durable documents and emits a generic SSE event when either
* changes. Only file metadata is inspected; document contents never cross the
* boundary.
* @module dsh-env-client/change-feed
*/
/**
* Files whose metadata means "models moved". `state.json` exists for the JSON
* backend; the marker is written by core after every durable commit, including
* hosts that keep state in a KV unit; `runtime.json` is always a file.
*/
const WATCHED_FILES = [
	"state.json",
	"runtime.json",
	".dsh-env-change.json"
];
function writable(res) {
	return !res.writableEnded && !res.destroyed;
}
function frame(event, data) {
	return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
function createChangeFeed(options = {}) {
	const pollMs = Math.max(100, options.pollMs ?? 750);
	const heartbeatMs = Math.max(1e3, options.heartbeatMs ?? 15e3);
	const now = options.now ?? (() => Date.now());
	const statFile = options.statFile ?? (async (file) => {
		const info = await stat(file);
		return {
			mtimeMs: info.mtimeMs,
			size: info.size
		};
	});
	const files = options.dataDir ? WATCHED_FILES.map((name) => join(options.dataDir, name)) : [];
	const clients = /* @__PURE__ */ new Map();
	const waiters = /* @__PURE__ */ new Set();
	let timer;
	let baseline;
	let closed = false;
	let pollInFlight;
	let revision = 0;
	const watchDir = options.dataDir;
	const watchEnabled = options.watch !== false && Boolean(watchDir);
	const watchDebounceMs = Math.max(0, options.watchDebounceMs ?? 80);
	const fallbackPollMs = Math.max(100, options.fallbackPollMs ?? 250);
	const watchRetryMs = Math.max(100, options.watchRetryMs ?? 3e4);
	const watchFactory = options.watchFactory ?? ((dir, listener) => watch(dir, { persistent: false }, listener));
	let watcher;
	let watchTimer;
	let watchBroken = false;
	let watchRetries = 0;
	let watchRetryAt = 0;
	let watchMisses = 0;
	let lastWatchEventAt = 0;
	function clearTimer() {
		if (timer) clearInterval(timer);
		timer = void 0;
	}
	function clearWatchTimer() {
		if (watchTimer) clearTimeout(watchTimer);
		watchTimer = void 0;
	}
	function closeWatcher() {
		clearWatchTimer();
		if (!watcher) return;
		const current = watcher;
		watcher = void 0;
		try {
			current.close();
		} catch {}
	}
	function schedulePoll() {
		if (closed || watchTimer) return;
		watchTimer = setTimeout(() => {
			watchTimer = void 0;
			pollNow().catch(() => void 0);
		}, watchDebounceMs);
		watchTimer.unref?.();
	}
	/**
	* A network share can accept `fs.watch` yet never emit. Polling still sees
	* the change; two consecutive poll-observed changes with no watch event
	* prove the watcher is blind, so rebuild it and poll faster in the meantime.
	*/
	function checkSilentWatcher() {
		if (!watchEnabled || !watcher || watchBroken || closed) return;
		if (now() - lastWatchEventAt <= pollMs * 2) return;
		watchMisses += 1;
		if (watchMisses < 2) return;
		watchMisses = 0;
		closeWatcher();
		markWatchBroken();
	}
	function noteWatchEvent() {
		lastWatchEventAt = now();
		watchMisses = 0;
	}
	function markWatchBroken() {
		watchBroken = true;
		const delay = Math.min(watchRetryMs * 2 ** watchRetries, 3e5);
		watchRetries = Math.min(watchRetries + 1, 4);
		watchRetryAt = now() + delay;
		if (timer && (clients.size > 0 || waiters.size > 0)) startTimer(effectivePollMs());
	}
	function ensureWatcher() {
		if (watcher || closed || !watchEnabled || watchBroken) return;
		try {
			const created = watchFactory(watchDir, (_event, fileName) => {
				noteWatchEvent();
				if (fileName !== null && !WATCHED_FILES.includes(String(fileName))) return;
				schedulePoll();
			});
			created.on("error", () => {
				if (watcher === created) closeWatcher();
				markWatchBroken();
			});
			created.unref?.();
			watcher = created;
			watchRetries = 0;
			watchRetryAt = 0;
			watchMisses = 0;
			lastWatchEventAt = now();
		} catch {
			markWatchBroken();
		}
	}
	/** Rebuild a failed watcher after its backoff has elapsed. */
	function retryWatcherIfDue() {
		if (!watchBroken || watcher || closed || now() < watchRetryAt) return;
		watchBroken = false;
		ensureWatcher();
		if (!watchBroken) startTimer(effectivePollMs());
	}
	/** Keep polling while at least one SSE client or long-poll waiter exists. */
	function maybeClearTimer() {
		if (clients.size === 0 && waiters.size === 0) {
			clearTimer();
			closeWatcher();
		}
	}
	function remove(res) {
		clients.delete(res);
		maybeClearTimer();
	}
	function write(res, text) {
		if (!writable(res)) {
			remove(res);
			return;
		}
		try {
			res.write(text);
			const client = clients.get(res);
			if (client) client.lastWrite = now();
		} catch {
			remove(res);
		}
	}
	function broadcast() {
		revision += 1;
		for (const res of clients.keys()) write(res, frame("changed", { at: new Date(now()).toISOString() }));
		settleWaiters();
	}
	/** Resolve every waiter on the new revision. */
	function settleWaiters() {
		for (const waiter of waiters) settle(waiter, {
			revision,
			changed: true,
			reset: false,
			timeout: false,
			closed: false
		});
	}
	function settle(waiter, result) {
		if (waiter.settled) return;
		waiter.settled = true;
		clearTimeout(waiter.timer);
		if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener("abort", waiter.onAbort);
		waiters.delete(waiter);
		maybeClearTimer();
		waiter.finish(result);
	}
	async function snapshot() {
		if (files.length === 0) return "unwatched";
		return (await Promise.all(files.map(async (file) => {
			try {
				const info = await statFile(file);
				return `${file}:${info.mtimeMs}:${info.size}`;
			} catch (error) {
				if (error.code === "ENOENT") return `${file}:-`;
				return `${file}:error`;
			}
		}))).join("|");
	}
	async function pollOnce(watchCheck) {
		const next = await snapshot();
		if (baseline === void 0) {
			baseline = next;
			return;
		}
		if (next !== baseline) {
			if (watchCheck) checkSilentWatcher();
			baseline = next;
			broadcast();
			return;
		}
		if (clients.size === 0) return;
		for (const client of clients.values()) if (now() - client.lastWrite >= heartbeatMs) write(client.res, ": ping\n\n");
	}
	/**
	* Serialize polls: a slow or hung stat on a network share must not let timer
	* ticks stack up unbounded. Explicit `pollNow()` callers join the in-flight
	* pass instead of starting a second one.
	*/
	function runPoll(watchCheck) {
		if (closed) return Promise.resolve();
		if (pollInFlight) return pollInFlight;
		const task = pollOnce(watchCheck).finally(() => {
			if (pollInFlight === task) pollInFlight = void 0;
		});
		pollInFlight = task;
		return task;
	}
	async function pollNow() {
		await runPoll(false);
	}
	function effectivePollMs() {
		return watchBroken ? Math.min(pollMs, fallbackPollMs) : pollMs;
	}
	function startTimer(interval) {
		clearTimer();
		if (closed || clients.size === 0 && waiters.size === 0) return;
		timer = setInterval(() => {
			retryWatcherIfDue();
			runPoll(true).catch(() => void 0);
		}, interval);
		timer.unref?.();
	}
	function ensureTimer() {
		if (closed) return;
		ensureWatcher();
		if (timer) return;
		startTimer(effectivePollMs());
	}
	function subscribe(res) {
		if (closed) {
			if (writable(res)) try {
				res.end();
			} catch {}
			return () => void 0;
		}
		if (!writable(res)) return () => void 0;
		clients.set(res, {
			res,
			lastWrite: now()
		});
		ensureTimer();
		write(res, "retry: 5000\n\n");
		write(res, frame("ready", { intervalMs: pollMs }));
		if (baseline === void 0) pollNow().catch(() => void 0);
		return () => remove(res);
	}
	/**
	* Announce an in-process change without touching the filesystem. Duplicate
	* notifications are harmless: the panel re-reads and the overview cache
	* answers with the same body when scope revisions did not move.
	*/
	function bump() {
		if (closed) return;
		if (clients.size === 0 && waiters.size === 0) return;
		noteWatchEvent();
		broadcast();
	}
	function close() {
		closed = true;
		clearTimer();
		closeWatcher();
		for (const waiter of waiters) settle(waiter, {
			revision,
			changed: false,
			reset: false,
			timeout: false,
			closed: true
		});
		for (const res of clients.keys()) if (writable(res)) try {
			res.end();
		} catch {}
		clients.clear();
	}
	function waitForChange$1(cursor, timeoutMs, signal) {
		return waitForChange({
			isClosed: () => closed,
			currentRevision: () => revision,
			settle,
			waiters,
			ensureTimer,
			pollNow
		}, cursor, timeoutMs, signal);
	}
	return {
		subscribe,
		waitForChange: waitForChange$1,
		pollNow,
		bump,
		close,
		get revision() {
			return revision;
		},
		get watchMode() {
			return watcher ? "watch" : "poll";
		},
		get watchRetries() {
			return watchRetries;
		},
		get watchRetryAt() {
			return watchRetryAt;
		},
		get clients() {
			return clients.size;
		},
		get waiters() {
			return waiters.size;
		}
	};
}
// src/http.ts
const DEFAULT_MAX_BODY_BYTES = 262144;
const MIN_MAX_BODY_BYTES = 64;
const MAX_MAX_BODY_BYTES = 8388608;
const DEFAULT_TIMEOUT_MS = 6e4;
const MIN_TIMEOUT_MS = 1e3;
const MAX_TIMEOUT_MS = 6e5;
/**
* Resolve one integer setting to a bounded range.
*
* Settings are writable from the DSH settings page, so a stale or hand-edited
* value must not disable the bridge: a negative body limit would reject every
* request, and a negative timeout would make `AbortSignal.timeout()` throw
* before the handler's try/catch. Invalid or missing values keep the documented
* default, while valid values are clamped rather than rejected so the panel
* stays usable.
*/
function boundedInteger(value, fallback, min, max) {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(Math.max(Math.trunc(value), min), max);
}
/** Effective JSON body limit for the panel bridge. */
function panelBodyLimit(value) {
	return boundedInteger(value, DEFAULT_MAX_BODY_BYTES, MIN_MAX_BODY_BYTES, MAX_MAX_BODY_BYTES);
}
/** Effective per-request abort timeout for the panel bridge. */
function panelTimeoutMs(value) {
	return boundedInteger(value, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
}
/** Body limit exceeded while streaming, independent of Content-Length. */
var BodyTooLargeError = class extends Error {
	code = "E_TOO_LARGE";
};
/** HTTP status for a request-body failure; validation errors stay 400. */
function requestErrorStatus(error) {
	return error?.code === "E_TOO_LARGE" ? 413 : 400;
}
const SCOPE_DEFS = [
	{
		id: "sys",
		label: "系统",
		readOnly: true
	},
	{
		id: "user",
		label: "当前用户",
		readOnly: false
	},
	{
		id: "dshGlobal",
		label: "DSH 全局",
		readOnly: false
	},
	{
		id: "profile",
		label: "Profile",
		readOnly: false
	},
	{
		id: "session",
		label: "会话",
		readOnly: false
	},
	{
		id: "project",
		label: "项目",
		readOnly: false
	}
];
const TOOL_NAMES = /* @__PURE__ */ new Set([
	"env_list",
	"env_os",
	"env_terminal",
	"env_get",
	"env_set",
	"env_unset",
	"env_diff",
	"env_apply",
	"env_rollback",
	"env_diagnose",
	"env_journal",
	"env_import",
	"env_export",
	"env_bundle",
	"env_project",
	"env_vault_set",
	"env_vault_import",
	"env_vault_remove",
	"env_vault_list",
	"runtime_list",
	"runtime_select",
	"runtime_versions",
	"runtime_check_updates",
	"runtime_update",
	"runtime_install",
	"runtime_remove",
	"runtime_use",
	"runtime_use_path",
	"runtime_detect",
	"runtime_scan",
	"runtime_import",
	"runtime_path_probe",
	"runtime_path_config",
	"runtime_lock",
	"runtime_lockfile",
	"runtime_job",
	"runtime_add",
	"runtime_unregister",
	"runtime_set_root",
	"source_list",
	"source_add",
	"source_remove",
	"source_test",
	"runtime_metrics"
]);
function canonicalKey(key) {
	return process.platform === "win32" ? key.toUpperCase() : key;
}
function applySecurityHeaders(res) {
	res.setHeader("content-security-policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
	res.setHeader("x-content-type-options", "nosniff");
	res.setHeader("x-frame-options", "DENY");
	res.setHeader("referrer-policy", "no-referrer");
	res.setHeader("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
	res.setHeader("cross-origin-resource-policy", "same-origin");
}
function json(res, status, body, headers = {}) {
	const payload = JSON.stringify(body);
	res.statusCode = status;
	applySecurityHeaders(res);
	res.setHeader("content-type", "application/json; charset=utf-8");
	res.setHeader("cache-control", "no-store");
	for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
	res.setHeader("content-length", Buffer.byteLength(payload));
	res.end(payload);
}
/** Serve a GET payload with a strong ETag and honor If-None-Match. */
function conditionalJson(req, res, data) {
	const body = {
		ok: true,
		data
	};
	const tag = `"${createHash("sha1").update(JSON.stringify(body)).digest("base64url")}"`;
	const requestTag = req.headers["if-none-match"]?.trim();
	if (requestTag === tag || requestTag === "*") {
		res.statusCode = 304;
		applySecurityHeaders(res);
		res.setHeader("etag", tag);
		res.setHeader("cache-control", "no-store");
		res.end();
		return;
	}
	json(res, 200, body, { etag: tag });
}
/** Extract a trace id already attached by the tool wrapper, if any. */
function traceIdFromError(error) {
	if (!error || typeof error !== "object") return void 0;
	const value = error;
	if (isTraceId(value.traceId)) return value.traceId;
	if (value.details && typeof value.details === "object" && !Array.isArray(value.details)) {
		const nested = value.details.traceId;
		if (isTraceId(nested)) return nested;
	}
}
function errorBody(error, traceId) {
	const value = error;
	const trace = traceId ?? traceIdFromError(error);
	return {
		code: typeof value?.code === "string" ? value.code : "E_CLIENT_FAILED",
		message: typeof value?.message === "string" ? value.message : String(error),
		...value?.details === void 0 ? {} : { details: value.details },
		...trace === void 0 ? {} : { traceId: trace }
	};
}
/**
* Bridge an HTTP disconnect (or the configured timeout) to a tool AbortSignal.
* The panel must stop work when the browser closes the request; otherwise a
* long version/index probe keeps running after the user navigated away.
*/
function requestAbortSignal(req, res, timeoutMs) {
	const controller = new AbortController();
	const onAbort = () => controller.abort();
	req.once("aborted", onAbort);
	res.once("close", onAbort);
	if (req.aborted === true || res.destroyed === true) controller.abort();
	return {
		signal: AbortSignal.any([controller.signal, AbortSignal.timeout(panelTimeoutMs(timeoutMs))]),
		dispose() {
			req.off("aborted", onAbort);
			res.off("close", onAbort);
		}
	};
}
function isLoopback(req) {
	const raw = req.socket.remoteAddress ?? "";
	const address = raw.startsWith("::ffff:") ? raw.slice(7) : raw;
	return address === "::1" || address === "127.0.0.1" || address.startsWith("127.");
}
/** Only the loopback names the panel is served from are valid Host values. */
function isAllowedHost(req) {
	const raw = req.headers.host?.trim().toLowerCase();
	if (!raw) return false;
	const host = raw.startsWith("[") ? raw.slice(0, raw.indexOf("]") + 1) : raw.replace(/:\d+$/u, "");
	if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") return true;
	const octets = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host);
	return octets !== null && octets.slice(1).every((part) => Number(part) <= 255);
}
const DESKTOP_MARKER = "x-dsh-env-desktop";
function isSameOrigin(req, requireOrigin = false) {
	const origin = req.headers.origin;
	if (!origin) {
		if (!requireOrigin) return true;
		return req.headers[DESKTOP_MARKER] === "1";
	}
	try {
		const parsed = new URL(origin);
		if (!(parsed.protocol === "dsh-app:" && parsed.host === "app") && parsed.host !== req.headers.host) return false;
	} catch {
		return false;
	}
	const fetchSite = req.headers["sec-fetch-site"];
	return !fetchSite || fetchSite === "same-origin" || fetchSite === "none";
}
function guard(req, res, method, config) {
	const requireOrigin = method === "POST";
	if (!isLoopback(req) || !isAllowedHost(req) || !isSameOrigin(req, requireOrigin)) {
		json(res, 403, {
			ok: false,
			error: {
				code: "E_FORBIDDEN",
				message: "loopback only"
			}
		});
		return false;
	}
	if (req.method !== method) {
		json(res, 405, {
			ok: false,
			error: {
				code: "E_METHOD",
				message: `method not allowed: ${req.method}`
			}
		});
		return false;
	}
	if (method === "POST") {
		const rawType = req.headers["content-type"];
		if (!((Array.isArray(rawType) ? rawType[0] : rawType) ?? "").toLowerCase().startsWith("application/json")) {
			json(res, 415, {
				ok: false,
				error: {
					code: "E_CONTENT_TYPE",
					message: "application/json required"
				}
			});
			return false;
		}
		const length = Number(req.headers["content-length"] ?? "0");
		if (Number.isFinite(length) && length > panelBodyLimit(config.maxBodyBytes)) {
			json(res, 413, {
				ok: false,
				error: {
					code: "E_TOO_LARGE",
					message: "body too large"
				}
			});
			return false;
		}
	}
	return true;
}
async function readBody(req, max) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		size += buffer.length;
		if (size > max) throw new BodyTooLargeError("body too large");
		chunks.push(buffer);
	}
	return Buffer.concat(chunks).toString("utf8");
}
function scopeOf(value) {
	if (!value) return "project";
	if (SCOPE_DEFS.some((scope) => scope.id === value)) return value;
	if (isNamedProjectScope(value)) return value;
	return "project";
}
/** Project scopes are addressable as `project:<name>`; reject path-shaped ids. */
function isNamedProjectScope(value) {
	if (!value.startsWith("project:") || value.length <= 8 || value.length > 200) return false;
	const name = value.slice(8);
	for (const char of name) {
		const code = char.charCodeAt(0);
		if (code < 32 || code === 127 || "\\/:*?\"<>|".includes(char)) return false;
	}
	return true;
}
/** Invoke one of the plugin's registered tools by its wire name. */
async function invokeTool(tools, toolName, args, signal) {
	if (!TOOL_NAMES.has(toolName)) throw new EnvError(ErrorCode.valueInvalid, `tool is not exposed by the panel: ${toolName}`);
	const tool = tools.get?.(toolName);
	if (!tool?.execute) throw new EnvError(ErrorCode.stateInconsistent, `tool is not registered: ${toolName}`);
	return tool.execute(args, {
		signal: signal ?? AbortSignal.timeout(6e4),
		callId: randomUUID()
	});
}
async function safeInvoke(tools, toolName, args, warnings) {
	try {
		return await invokeTool(tools, toolName, args);
	} catch (error) {
		warnings.push(`${toolName}: ${errorBody(error).message}`);
		return {};
	}
}
// src/routes-stream.ts
function createStreamRoutes(deps) {
	const { config, changeFeed, liveRuntime, overviewCache, recordRouteFailure, sendFailure } = deps;
	return [
		{
			kind: "exact",
			path: "/api/dsh-env/changes",
			auth: "anonymous",
			handler: async (req, res) => {
				if (!guard(req, res, "GET", config)) return;
				const url = new URL(req.url ?? "/", "http://localhost");
				const cursor = Number(url.searchParams.get("cursor") ?? "0");
				if (!Number.isSafeInteger(cursor) || cursor < 0) {
					const traceId = createTraceId();
					const invalid = new EnvError(ErrorCode.valueInvalid, "cursor must be a non-negative integer");
					recordRouteFailure("http:GET /api/dsh-env/changes", invalid, traceId);
					json(res, 400, {
						ok: false,
						error: {
							code: "E_VALUE_INVALID",
							message: invalid.message,
							traceId
						}
					});
					return;
				}
				const defaultWait = config.eventWaitMs ?? 25e3;
				const requested = Number(url.searchParams.get("timeoutMs") ?? defaultWait);
				const waitMs = Math.min(Math.max(Number.isFinite(requested) ? requested : defaultWait, 1e3), 55e3);
				const abort = requestAbortSignal(req, res, waitMs + 5e3);
				try {
					const feed = changeFeed();
					const result = await feed.waitForChange(cursor, waitMs, abort.signal);
					if (!res.destroyed) json(res, 200, {
						ok: true,
						data: {
							...result,
							cursor: result.revision,
							at: (/* @__PURE__ */ new Date()).toISOString(),
							watch: feed.watchMode,
							watchRetries: feed.watchRetries,
							watchNextRetryAt: feed.watchRetryAt || null
						}
					});
				} finally {
					abort.dispose();
				}
			}
		},
		{
			kind: "exact",
			path: "/api/dsh-env/events",
			auth: "anonymous",
			handler: (req, res) => {
				if (!guard(req, res, "GET", config)) return;
				res.statusCode = 200;
				applySecurityHeaders(res);
				res.setHeader("content-type", "text/event-stream; charset=utf-8");
				res.setHeader("cache-control", "no-cache, no-transform");
				res.setHeader("connection", "keep-alive");
				res.setHeader("x-accel-buffering", "no");
				res.flushHeaders?.();
				const unsubscribe = changeFeed().subscribe(res);
				req.once("close", unsubscribe);
				res.once("close", unsubscribe);
			}
		},
		{
			kind: "exact",
			path: "/api/dsh-env/conflict",
			auth: "anonymous",
			handler: async (req, res) => {
				if (!guard(req, res, "POST", config)) return;
				const abort = requestAbortSignal(req, res, panelTimeoutMs(config.timeoutMs));
				try {
					const body = JSON.parse(await readBody(req, panelBodyLimit(config.maxBodyBytes)));
					const rt = liveRuntime();
					if (!rt?.resolveConfigConflict || !rt.discardConfigChanges) {
						json(res, 501, {
							ok: false,
							error: {
								code: "E_SCOPE_NOT_WRITABLE",
								message: "the host did not expose a runtime conflict controller"
							}
						});
						return;
					}
					let data;
					if (body.action === "discard") {
						await rt.discardConfigChanges();
						data = { discarded: true };
					} else if (body.action === "resolve") {
						if (!body.choices || typeof body.choices !== "object" || Array.isArray(body.choices)) throw new EnvError(ErrorCode.valueInvalid, "choices must be an object");
						const choices = Object.create(null);
						for (const [path, value] of Object.entries(body.choices)) {
							if (value !== "mine" && value !== "disk") throw new EnvError(ErrorCode.valueInvalid, `invalid conflict choice for ${path}`);
							choices[path] = value;
						}
						data = await rt.resolveConfigConflict(choices);
					} else throw new EnvError(ErrorCode.valueInvalid, "action must be resolve or discard");
					overviewCache.clear();
					if (!res.destroyed) json(res, 200, {
						ok: true,
						data
					});
				} catch (error) {
					sendFailure(res, error, requestErrorStatus(error), "http:POST /api/dsh-env/conflict");
				} finally {
					abort.dispose();
				}
			}
		}
	];
}
// src/views-machine.ts
/**
* Metadata stamp of the durable documents plus core's change marker. It
* deliberately uses size and mtime, never content: the overview cache only
* needs to notice that *some* writer changed a file, not what it holds.
*/
async function documentStamp(dataDir) {
	if (!dataDir) return "";
	return (await Promise.all([
		"state.json",
		"runtime.json",
		".dsh-env-change.json"
	].map(async (name) => {
		try {
			const info = await stat(join(dataDir, name));
			return `${name}:${info.mtimeMs}:${info.size}`;
		} catch (error) {
			return `${name}:${error.code === "ENOENT" ? "-" : "error"}`;
		}
	}))).join("|");
}
/** Human-only machine-write status. The opt-in lives in the current process. */
async function buildMachineStatus(ctx) {
	const core = coreOf(ctx);
	const system = systemOf(ctx);
	const panel = core?.machineWriteEnabled?.() === true;
	let elevation;
	try {
		elevation = await system?.elevation?.();
	} catch {
		elevation = void 0;
	}
	let elevated = elevation?.elevated === true;
	if (elevation?.elevated === void 0) try {
		elevated = await system?.isElevated?.() === true;
	} catch {
		elevated = false;
	}
	const platform = system?.capabilities?.()?.platform ?? process.platform;
	const supported = platform === "win32" && typeof core?.setMachineWriteEnabled === "function" && typeof system?.isElevated === "function";
	return {
		enabled: panel,
		panel,
		elevated,
		platform,
		supported,
		...elevation ? {
			mode: elevation.mode,
			appPath: elevation.appPath,
			processName: elevation.processName,
			canRelaunch: elevation.canRelaunch === true,
			command: elevation.command,
			reason: elevation.reason
		} : {}
	};
}
// src/views.ts
/**
* Build the merged view for the selected scope. Values are read through the core
* service so inherited keys keep their source chain; secret values are masked
* before they cross the HTTP boundary.
*/
async function buildEffectiveEntries(core, scope, lists, warnings) {
	if (!core?.resolve) return [];
	try {
		const resolved = await core.resolve(scope, process.platform === "win32");
		const display = /* @__PURE__ */ new Map();
		for (const list of lists) for (const entry of list.entries) if (!display.has(canonicalKey(entry.key))) display.set(canonicalKey(entry.key), entry.key);
		const selected = lists.find((list) => list.id === scope);
		const owned = new Set((selected?.entries ?? []).map((entry) => canonicalKey(entry.key)));
		return Object.entries(resolved.values).map(([id, item]) => {
			const key = display.get(id) ?? id;
			const secret = item.secret === true;
			const ref = item.kind === "ref";
			return {
				key,
				value: secret ? "****" : ref ? `@${String(item.value ?? "")}` : String(item.value ?? ""),
				kind: item.kind || "string",
				secret,
				masked: secret,
				sources: Array.isArray(item.sources) ? item.sources : [],
				owned: owned.has(id),
				ref
			};
		}).sort((left, right) => left.key.localeCompare(right.key));
	} catch (error) {
		warnings.push(`envCore.resolve: ${errorBody(error).message}`);
		return [];
	}
}
/** Build the first-paint payload consumed by the side panel. */
async function buildOverview(tools, requestedScope, core, options = {}) {
	const summary = options.mode === "summary";
	const pageOffset = (value) => typeof value === "number" && Number.isFinite(value) ? Math.min(Math.max(0, Math.trunc(value)), 1e6) : 0;
	const pageLimit = (value) => typeof value === "number" && Number.isFinite(value) ? Math.min(Math.max(0, Math.trunc(value)), 2e3) : 2e3;
	const entriesOffset = pageOffset(options.entriesOffset);
	const entriesLimit = pageLimit(options.entriesLimit);
	const effectiveOffset = pageOffset(options.effectiveOffset);
	const effectiveLimit = pageLimit(options.effectiveLimit);
	const includeEffective = options.includeEffective !== false;
	let selectedScope = scopeOf(requestedScope);
	const warnings = [];
	let projectData = {};
	let currentProject = {};
	const namedProject = isNamedProjectScope(selectedScope);
	if (!summary || namedProject) [projectData, currentProject] = await Promise.all([safeInvoke(tools, "env_project", { action: "list" }, warnings), safeInvoke(tools, "env_project", { action: "current" }, warnings)]);
	const knownProjects = Array.isArray(projectData.projects) ? projectData.projects : [];
	if (namedProject && !knownProjects.some((row) => typeof row.id === "string" && row.id === selectedScope)) selectedScope = "project";
	const readScope = async (id) => {
		if (summary && core?.count) try {
			return await core.count(id);
		} catch (error) {
			warnings.push(`envCore.count: ${errorBody(error).message}`);
		}
		return safeInvoke(tools, "env_list", {
			scope: id,
			limit: summary ? 0 : 2e3
		}, warnings);
	};
	const lists = await Promise.all(SCOPE_DEFS.map(async (scope) => {
		const data = await readScope(scope.id);
		const entries = Array.isArray(data.entries) ? data.entries : [];
		return {
			id: scope.id,
			label: scope.label,
			readOnly: scope.readOnly,
			revision: typeof data.revision === "number" ? data.revision : 0,
			count: typeof data.total === "number" ? data.total : entries.length,
			entries,
			truncated: data.truncated === true
		};
	}));
	if (isNamedProjectScope(selectedScope)) {
		const data = await readScope(selectedScope);
		const entries = Array.isArray(data.entries) ? data.entries : [];
		const row = knownProjects.find((item) => item.id === selectedScope);
		lists.push({
			id: selectedScope,
			label: typeof row?.name === "string" ? String(row.name) : selectedScope,
			readOnly: false,
			revision: typeof data.revision === "number" ? data.revision : 0,
			count: typeof data.total === "number" ? data.total : entries.length,
			entries,
			truncated: data.truncated === true
		});
	}
	const selected = lists.find((row) => row.id === selectedScope) ?? lists[lists.length - 1];
	const cacheKey = `${summary ? "summary" : "full"}:${selectedScope}:${options.session ?? ""}:${entriesOffset}:${entriesLimit}:${effectiveOffset}:${effectiveLimit}:${includeEffective ? 1 : 0}`;
	const signature = lists.map((row) => `${row.id}:${row.revision}:${row.count}`).join("|") + `|projects:${knownProjects.map((row) => String(row.id ?? "")).join(",")}|documents:${options.stamp ?? ""}`;
	const cached = options.cache?.get(cacheKey);
	if (cached && cached.signature === signature) return cached.data;
	let runtimeData = {};
	let snapshotData = {};
	let diagnosticData = {};
	if (!summary) [runtimeData, snapshotData, diagnosticData] = await Promise.all([
		safeInvoke(tools, "runtime_list", { scope: selectedScope }, warnings),
		safeInvoke(tools, "env_rollback", {}, warnings),
		safeInvoke(tools, "env_diagnose", { scope: selectedScope }, warnings)
	]);
	let journal = [];
	let journalTotal = 0;
	let jobs = [];
	let effective = [];
	if (!summary) {
		const [journalData, jobData] = await Promise.all([safeInvoke(tools, "env_journal", {
			scope: selectedScope,
			limit: 20
		}, warnings), safeInvoke(tools, "runtime_job", { action: "list" }, warnings)]);
		journal = Array.isArray(journalData.records) ? journalData.records : [];
		journalTotal = typeof journalData.total === "number" ? journalData.total : 0;
		jobs = Array.isArray(jobData.jobs) ? jobData.jobs : [];
		if (typeof jobData.warning === "string" && jobData.warning) warnings.push(jobData.warning);
		effective = await buildEffectiveEntries(core, selectedScope, lists, warnings);
	}
	let scopeNodes = [];
	try {
		scopeNodes = await core?.listScopes?.() ?? [];
	} catch (error) {
		warnings.push(`envCore.listScopes: ${errorBody(error).message}`);
	}
	const effectivePage = summary ? [] : effective.slice(effectiveOffset, effectiveOffset + effectiveLimit);
	const journalPage = summary ? [] : journal.map((row) => {
		const record = row && typeof row === "object" ? row : {};
		const keys = Array.isArray(record.keys) ? record.keys.filter((key) => typeof key === "string") : [];
		return {
			...record.seq !== void 0 ? { seq: record.seq } : {},
			...record.ts !== void 0 ? { ts: record.ts } : {},
			...record.op !== void 0 ? { op: record.op } : {},
			...record.scope !== void 0 ? { scope: record.scope } : {},
			...record.after !== void 0 ? { after: record.after } : {},
			...record.actor !== void 0 ? { actor: record.actor } : {},
			...record.result !== void 0 ? { result: record.result } : {},
			...Array.isArray(record.warnings) && record.warnings.length > 0 ? { warnings: record.warnings } : {},
			...keys.length > 0 ? { keys: keys.slice(0, 6) } : {},
			keyCount: keys.length
		};
	});
	const data = {
		version: VERSION,
		platform: process.platform,
		scopes: lists.map(({ entries: _entries, ...row }) => {
			const node = scopeNodes.find((item) => item.id === row.id);
			return {
				...row,
				readOnly: node?.readOnly ?? row.readOnly
			};
		}),
		selectedScope,
		revision: selected.revision,
		partial: summary,
		entries: summary ? [] : selected.entries.slice(entriesOffset, entriesOffset + entriesLimit),
		entriesOffset,
		entriesLimit,
		entriesTotal: selected.count,
		entriesCap: selected.entries.length,
		effective: summary || !includeEffective ? void 0 : effectivePage,
		effectiveOffset,
		effectiveLimit,
		effectiveCount: effective.length,
		effectiveTotal: effective.length,
		truncated: summary ? false : selected.truncated || entriesOffset + entriesLimit < selected.entries.length,
		runtimes: Array.isArray(runtimeData.runtimes) ? runtimeData.runtimes : [],
		jobs,
		projects: Array.isArray(projectData.projects) ? projectData.projects : [],
		activeProject: currentProject && typeof currentProject === "object" && "active" in currentProject ? currentProject.active : null,
		projectFile: currentProject && typeof currentProject === "object" && "file" in currentProject ? currentProject.file : null,
		snapshots: Array.isArray(snapshotData.snapshots) ? snapshotData.snapshots : [],
		diagnostics: Array.isArray(diagnosticData.diagnostics) ? diagnosticData.diagnostics : [],
		journal: journalPage,
		journalTotal,
		warnings
	};
	if (options.cache && warnings.length === 0) {
		if (options.cache.size >= 12) {
			const oldest = options.cache.keys().next().value;
			if (oldest !== void 0 && oldest !== cacheKey) options.cache.delete(oldest);
		}
		options.cache.set(cacheKey, {
			signature,
			data
		});
	}
	return data;
}
/** Build the PATH probe payload: saved selection plus the probed segments. */
async function buildPaths(tools, options = {}) {
	const warnings = [];
	let scope = scopeOf(options.scope ?? null);
	if (isNamedProjectScope(scope)) {
		const projectData = await safeInvoke(tools, "env_project", { action: "list" }, warnings);
		if (!(Array.isArray(projectData.projects) ? projectData.projects : []).some((row) => row.id === scope)) scope = "project";
	}
	const settings = await safeInvoke(tools, "runtime_path_config", { action: "show" }, warnings);
	const probe = await safeInvoke(tools, "runtime_path_probe", {
		scope,
		sources: options.sources,
		verify: options.verify,
		runtimeIds: options.runtimeId ? [options.runtimeId] : void 0
	}, warnings);
	const probeWarnings = Array.isArray(probe.warnings) ? probe.warnings : [];
	return {
		scope,
		settings: settings.settings ?? null,
		segments: Array.isArray(probe.segments) ? probe.segments : [],
		sources: Array.isArray(probe.sources) ? probe.sources : [],
		conflicts: Array.isArray(probe.conflicts) ? probe.conflicts : [],
		summary: probe.summary ?? null,
		platform: probe.platform ?? process.platform,
		warnings: [...warnings, ...probeWarnings]
	};
}
/** Domain names accepted by the status-only endpoint. */
const OS_DOMAIN_IDS = /* @__PURE__ */ new Set([
	"process",
	"user",
	"sys",
	"volatile",
	"shell"
]);
function statusDomainFilter(ids) {
	if (!ids?.length) return {
		domains: void 0,
		rejected: []
	};
	const domains = [];
	const rejected = [];
	for (const id of ids) if (!OS_DOMAIN_IDS.has(id)) rejected.push(id);
	else if (!domains.includes(id)) domains.push(id);
	return {
		domains,
		rejected
	};
}
/** Build the OS-domain inventory payload: domains, drift rows and warnings. */
async function buildOsView(tools, options = {}) {
	const warnings = [];
	const scope = scopeOf(options.scope ?? null);
	const readScan = async (domains) => options.system?.scanStatus === void 0 ? null : await options.system.scanStatus(domains).catch((error) => {
		warnings.push(`envSystem.scanStatus: ${errorBody(error).message}`);
		return null;
	});
	if (options.statusOnly) {
		const filtered = statusDomainFilter(options.domains);
		if (filtered.rejected.length > 0) warnings.push(`ignored unknown OS domains: ${filtered.rejected.join(", ")}`);
		return {
			scope,
			platform: process.platform,
			scan: filtered.domains?.length === 0 ? null : await readScan(filtered.domains),
			warnings
		};
	}
	const args = {
		action: "read",
		scope
	};
	if (options.refresh === true) args.refresh = true;
	if (options.domains && options.domains.length > 0) args.domains = options.domains;
	const data = await safeInvoke(tools, "env_os", args, warnings);
	const safety = options.system?.safetyReport === void 0 ? null : await options.system.safetyReport().catch((error) => {
		warnings.push(`envSystem.safetyReport: ${errorBody(error).message}`);
		return null;
	});
	return {
		scope,
		platform: data.platform ?? process.platform,
		domains: Array.isArray(data.domains) ? data.domains : [],
		rows: Array.isArray(data.rows) ? data.rows : [],
		summary: data.summary ?? null,
		osDuplicates: Array.isArray(data.osDuplicates) ? data.osDuplicates : [],
		safety,
		scan: await readScan(options.domains),
		warnings
	};
}
// src/routes.ts
/** Create the exact routes this panel owns. Exported for contract tests. */
function createRoutes(ctx, config, lifecycle) {
	const tools = toolsOf(ctx);
	const core = coreOf(ctx);
	const runtime = runtimeOf(ctx);
	const overviewCache = /* @__PURE__ */ new Map();
	/**
	* Services can register after this plugin's `apply` runs, so resolve their
	* faces per request instead of caching the first (possibly undefined) value.
	*/
	const liveCore = () => coreOf(ctx) ?? core;
	const liveRuntime = () => runtimeOf(ctx) ?? runtime;
	/**
	* `config.dataDir` is often unset in a stock install; both services resolve
	* their own default, so prefer the effective path they expose. The feed is
	* created lazily for the same load-order reason and rebuilt once the path
	* becomes known.
	*/
	const currentDataDir = () => {
		const rt = liveRuntime();
		const co = liveCore();
		return rt?.dataDir ?? rt?.config?.dataDir ?? co?.dataDir ?? co?.config?.dataDir;
	};
	let feed;
	let feedDir;
	const changeFeed = () => {
		const dir = currentDataDir();
		if (feed && feedDir !== dir) {
			feed.close();
			feed = void 0;
		}
		if (!feed) {
			feedDir = dir;
			feed = createChangeFeed({
				dataDir: dir,
				pollMs: config.eventPollMs,
				fallbackPollMs: config.eventFallbackPollMs,
				watchRetryMs: config.eventWatchRetryMs,
				watch: config.eventWatch,
				heartbeatMs: config.eventHeartbeatMs
			});
			const created = feed;
			if (lifecycle) {
				if (lifecycle.aborted) created.close();
				else lifecycle.addEventListener("abort", () => created.close(), { once: true });
			}
		}
		return feed;
	};
	/**
	* Core emits `env/changed` after a durable commit. Listening on the host bus
	* makes a same-process panel independent of the marker file, so a read-only
	* data directory still refreshes the UI. Cross-process changes keep using the
	* marker and the polling/watcher path.
	*/
	const bus = ctx;
	let offEnvChanged;
	try {
		offEnvChanged = bus.on?.("env/changed", () => {
			systemOf(ctx)?.invalidate?.();
			feed?.bump();
		});
	} catch {}
	if (offEnvChanged && lifecycle) {
		if (lifecycle.aborted) offEnvChanged();
		else lifecycle.addEventListener("abort", () => offEnvChanged?.(), { once: true });
	}
	/**
	* Read the panel's session marker. It is only a lookup key into core's
	* session table, so a forged or stale value yields an empty session rather
	* than another session's project.
	*/
	const requestSession = (req) => {
		const raw = req.headers["x-dsh-env-session"];
		if (typeof raw !== "string") return void 0;
		const id = raw.trim();
		return /^[A-Za-z0-9._:-]{1,128}$/u.test(id) ? id : void 0;
	};
	const inSession = (req, run) => {
		const id = requestSession(req);
		const co = liveCore();
		if (id && co?.runInSession) return co.runInSession(id, run);
		return Promise.resolve().then(run);
	};
	/**
	* Build one structured failure response. Errors that already carry a trace
	* id (from the tool wrapper) were audited at their source; local validation
	* and HTTP failures are appended here exactly once.
	*/
	const recordRouteFailure = (op, error, traceId) => {
		try {
			const co = liveCore();
			if (typeof co?.recordFailure !== "function") return;
			const code = error?.code ?? (error instanceof EnvError ? error.code : ErrorCode.providerFailed);
			co.recordFailure({
				traceId,
				source: "http",
				op,
				code: typeof code === "string" && code.length > 0 ? code : ErrorCode.providerFailed,
				message: error instanceof Error ? error.message : String(error),
				level: code === ErrorCode.aborted ? "info" : "warn"
			});
		} catch {}
	};
	const sendFailure = (res, error, status, op) => {
		const existing = traceIdFromError(error);
		const traceId = existing ?? createTraceId();
		if (existing === void 0) recordRouteFailure(op, error, traceId);
		if (!res.destroyed) json(res, status, {
			ok: false,
			error: errorBody(error, traceId)
		});
	};
	return [
		{
			kind: "exact",
			path: "/api/dsh-env/health",
			auth: "anonymous",
			handler: (req, res) => {
				if (!guard(req, res, "GET", config)) return;
				const traceId = createTraceId();
				const warnings = [];
				const co = liveCore();
				const rt = liveRuntime();
				let host;
				try {
					host = co?.hostContract?.();
				} catch (error) {
					host = void 0;
					warnings.push("host capability probe unavailable");
					try {
						co?.recordDiagnostic?.({
							level: "warn",
							event: "health.host_probe_failed",
							source: "http",
							traceId,
							message: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error))
						});
					} catch {}
				}
				let coreHealth;
				try {
					coreHealth = typeof co?.healthSnapshot === "function" ? co.healthSnapshot() : void 0;
				} catch (error) {
					warnings.push("core health snapshot unavailable");
					try {
						co?.recordDiagnostic?.({
							level: "warn",
							event: "health.core_snapshot_failed",
							source: "http",
							traceId,
							message: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error))
						});
					} catch {}
				}
				for (const warning of coreHealth?.warnings ?? []) warnings.push(warning);
				let runtimeHealth;
				try {
					runtimeHealth = typeof rt?.healthSnapshot === "function" ? rt.healthSnapshot() : void 0;
				} catch (error) {
					warnings.push("runtime health snapshot unavailable");
					try {
						co?.recordDiagnostic?.({
							level: "warn",
							event: "health.runtime_snapshot_failed",
							source: "http",
							traceId,
							message: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error))
						});
					} catch {}
				}
				if (runtimeHealth?.persistenceFailure) warnings.push(`runtime persistence: ${runtimeHealth.persistenceFailure}`);
				let status = coreHealth?.status === "locked" ? "locked" : coreHealth?.status === "degraded" ? "degraded" : "ok";
				if (status === "ok" && (runtimeHealth?.status === "degraded" || warnings.length > 0)) status = "degraded";
				const safeWarnings = [...new Set(warnings.map((item) => sanitizeDiagnosticText(item, 240)))].filter((item) => item.length > 0).slice(0, 12);
				json(res, 200, {
					ok: true,
					data: {
						name: PLUGIN_NAME,
						version: VERSION,
						platform: process.platform,
						host,
						status,
						degraded: status !== "ok",
						ready: coreHealth?.ready ?? true,
						state: coreHealth?.state ?? (co ? "unknown" : "absent"),
						warnings: safeWarnings,
						auditArchiveErrors: coreHealth?.auditArchive?.errors ?? [],
						auditArchive: coreHealth?.auditArchive,
						failures: coreHealth?.diagnostics?.recentFailures ?? 0,
						lastFailure: coreHealth?.diagnostics?.lastFailure,
						runtime: runtimeHealth,
						traceId
					}
				});
			}
		},
		{
			kind: "exact",
			path: "/api/dsh-env/machine",
			auth: "anonymous",
			handler: async (req, res) => {
				if (req.method === "GET") {
					if (!guard(req, res, "GET", config)) return;
					try {
						json(res, 200, {
							ok: true,
							data: await buildMachineStatus(ctx)
						});
					} catch (error) {
						sendFailure(res, error, 500, "http:GET /api/dsh-env/machine");
					}
					return;
				}
				if (!guard(req, res, "POST", config)) return;
				try {
					const body = JSON.parse(await readBody(req, panelBodyLimit(config.maxBodyBytes)));
					if (typeof body.enabled !== "boolean") throw new EnvError(ErrorCode.valueInvalid, "enabled must be a boolean");
					const core = coreOf(ctx);
					const system = systemOf(ctx);
					if (!core?.setMachineWriteEnabled || !system?.isElevated) {
						json(res, 501, {
							ok: false,
							error: {
								code: "E_SCOPE_NOT_WRITABLE",
								message: "the host did not expose a machine-write controller"
							}
						});
						return;
					}
					if (body.enabled === true) {
						if ((system.capabilities?.()?.platform ?? process.platform) !== "win32") {
							json(res, 501, {
								ok: false,
								error: {
									code: "E_SCOPE_NOT_WRITABLE",
									message: "machine-wide writes are supported only on Windows"
								}
							});
							return;
						}
						if (body.confirm !== "ENABLE_MACHINE_WRITE") {
							json(res, 400, {
								ok: false,
								error: {
									code: "E_CONFIRMATION_REQUIRED",
									message: "explicit human confirmation is required"
								}
							});
							return;
						}
						if (!await system.isElevated()) {
							json(res, 403, {
								ok: false,
								error: {
									code: "E_ELEVATION_REQUIRED",
									message: "restart DSH as administrator, then enable machine writes again; no automatic UAC is attempted"
								}
							});
							return;
						}
					}
					await core.setMachineWriteEnabled(body.enabled);
					overviewCache.clear();
					json(res, 200, {
						ok: true,
						data: await buildMachineStatus(ctx)
					});
				} catch (error) {
					sendFailure(res, error, requestErrorStatus(error), "http:POST /api/dsh-env/machine");
				}
			}
		},
		{
			kind: "exact",
			path: "/api/dsh-env/overview",
			auth: "anonymous",
			handler: async (req, res) => {
				if (!guard(req, res, "GET", config)) return;
				try {
					const url = new URL(req.url ?? "/", "http://localhost");
					const session = requestSession(req);
					const stamp = await documentStamp(currentDataDir());
					const rawEntriesLimit = url.searchParams.get("entriesLimit");
					const rawEntriesOffset = url.searchParams.get("entriesOffset");
					const rawEffective = url.searchParams.get("effective");
					const rawEffectiveOffset = url.searchParams.get("effectiveOffset");
					const rawEffectiveLimit = url.searchParams.get("effectiveLimit");
					conditionalJson(req, res, await inSession(req, () => buildOverview(tools, url.searchParams.get("scope") ?? "project", liveCore(), {
						mode: url.searchParams.get("mode") === "summary" ? "summary" : "full",
						entriesLimit: rawEntriesLimit === null ? void 0 : Number(rawEntriesLimit),
						entriesOffset: rawEntriesOffset === null ? void 0 : Number(rawEntriesOffset),
						includeEffective: rawEffective !== "0" && rawEffective !== "false",
						effectiveLimit: rawEffectiveLimit === null ? void 0 : Number(rawEffectiveLimit),
						effectiveOffset: rawEffectiveOffset === null ? void 0 : Number(rawEffectiveOffset),
						cache: overviewCache,
						session,
						stamp
					})));
				} catch (error) {
					sendFailure(res, error, 500, "http:GET /api/dsh-env/overview");
				}
			}
		},
		{
			kind: "exact",
			path: "/api/dsh-env/paths",
			auth: "anonymous",
			handler: async (req, res) => {
				if (!guard(req, res, "GET", config)) return;
				try {
					const url = new URL(req.url ?? "/", "http://localhost");
					const sources = (url.searchParams.get("sources") ?? "").split(",").map((item) => item.trim()).filter(Boolean);
					const rawVerify = url.searchParams.get("verify");
					conditionalJson(req, res, await inSession(req, () => buildPaths(tools, {
						scope: url.searchParams.get("scope") ?? void 0,
						sources: sources.length > 0 ? sources : void 0,
						verify: rawVerify === null ? void 0 : rawVerify !== "0" && rawVerify !== "false",
						runtimeId: url.searchParams.get("runtimeId") ?? void 0
					})));
				} catch (error) {
					sendFailure(res, error, 500, "http:GET /api/dsh-env/paths");
				}
			}
		},
		{
			kind: "exact",
			path: "/api/dsh-env/os",
			auth: "anonymous",
			handler: async (req, res) => {
				if (!guard(req, res, "GET", config)) return;
				try {
					const url = new URL(req.url ?? "/", "http://localhost");
					const domains = (url.searchParams.get("domains") ?? "").split(",").map((item) => item.trim()).filter(Boolean);
					const statusOnly = url.searchParams.get("status") === "1" || url.searchParams.get("status") === "true";
					const force = url.searchParams.get("refresh") === "1" || url.searchParams.get("refresh") === "true";
					if (force) systemOf(ctx)?.invalidate?.();
					conditionalJson(req, res, await inSession(req, () => buildOsView(tools, {
						scope: url.searchParams.get("scope") ?? void 0,
						domains,
						statusOnly,
						refresh: force,
						system: systemOf(ctx)
					})));
				} catch (error) {
					sendFailure(res, error, 500, "http:GET /api/dsh-env/os");
				}
			}
		},
		{
			kind: "exact",
			path: "/api/dsh-env/tool",
			auth: "anonymous",
			handler: async (req, res) => {
				if (!guard(req, res, "POST", config)) return;
				const abort = requestAbortSignal(req, res, panelTimeoutMs(config.timeoutMs));
				try {
					const body = JSON.parse(await readBody(req, panelBodyLimit(config.maxBodyBytes)));
					if (typeof body.name !== "string") throw new EnvError(ErrorCode.valueInvalid, "name is required");
					const args = body.args === void 0 ? {} : body.args;
					if (args === null || typeof args !== "object" || Array.isArray(args)) throw new EnvError(ErrorCode.valueInvalid, "args must be an object");
					const data = await inSession(req, () => invokeTool(tools, body.name, args, abort.signal));
					overviewCache.clear();
					if (!res.destroyed) json(res, 200, {
						ok: true,
						data
					});
				} catch (error) {
					sendFailure(res, error, requestErrorStatus(error), "http:POST /api/dsh-env/tool");
				} finally {
					abort.dispose();
				}
			}
		},
		...createStreamRoutes({
			config,
			changeFeed,
			liveRuntime,
			overviewCache,
			recordRouteFailure,
			sendFailure
		})
	];
}
// src/config.ts
/** Schemastery schema of {@link Config}. */
const Config = Schema.object({
	enabled: Schema.boolean().default(true),
	maxBodyBytes: Schema.number().default(262144).volatile().description("Maximum JSON request body accepted by the panel bridge"),
	timeoutMs: Schema.number().default(6e4).volatile().description("Abort a panel request after this many milliseconds"),
	eventPollMs: Schema.natural().default(750),
	eventFallbackPollMs: Schema.natural().default(250),
	eventWatchRetryMs: Schema.natural().default(3e4),
	eventWatch: Schema.boolean().default(true),
	eventHeartbeatMs: Schema.natural().default(15e3),
	eventWaitMs: Schema.natural().default(25e3)
});
// src/index.ts
/** Plugin name used in logs. */
const name = PLUGIN_NAME;
/** The panel needs the tool registry; the web server is optional for headless hosts. */
const inject = ["tools"];
/** Mount the browser bridge when a web server is part of this host. */
function apply(ctx, config) {
	configureSettings(ctx, "dsh-env-client: settings page");
	const live = liveConfig(config);
	if (!live.enabled) return;
	const webServer = webServerOf(ctx);
	if (!webServer?.register) return;
	ctx.effect(() => {
		const lifecycle = new AbortController();
		const disposers = createRoutes(ctx, live, lifecycle.signal).map((route) => webServer.register(route));
		return () => {
			lifecycle.abort();
			for (const dispose of disposers) dispose();
		};
	}, "dsh-env-client: routes");
}
export { Config, apply, buildEffectiveEntries, buildOsView, buildOverview, buildPaths, createRoutes, inject, invokeTool, name, panelBodyLimit, panelTimeoutMs, requestAbortSignal, traceIdFromError };
