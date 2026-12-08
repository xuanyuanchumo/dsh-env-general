import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import Schema from "@deepseek-ai/schemastery";
// src/index.ts
/** Plugin name used in logs. */
const name = "dsh-env-client";
/** The panel needs the tool registry; the web server is optional for headless hosts. */
const inject = ["tools"];
/** Schemastery schema of {@link Config}. */
const Config = Schema.object({
	enabled: Schema.boolean().default(true),
	maxBodyBytes: Schema.number().default(262144),
	timeoutMs: Schema.number().default(6e4)
});
const VERSION = (() => {
	try {
		return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version ?? "0.0.0";
	} catch {
		return "0.0.0";
	}
})();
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
	"runtime_install",
	"runtime_remove",
	"runtime_use",
	"runtime_detect",
	"runtime_lock",
	"runtime_job",
	"runtime_add",
	"source_list",
	"source_add",
	"source_test"
]);
function toolsOf(ctx) {
	return ctx.tools ?? ctx.get?.("tools", false) ?? {};
}
function webServerOf(ctx) {
	return ctx.get?.("webServer", false) ?? void 0;
}
function coreOf(ctx) {
	return ctx.get?.("envCore", false) ?? void 0;
}
function canonicalKey(key) {
	return process.platform === "win32" ? key.toUpperCase() : key;
}
function json(res, status, body) {
	const payload = JSON.stringify(body);
	res.statusCode = status;
	res.setHeader("content-type", "application/json; charset=utf-8");
	res.setHeader("cache-control", "no-store");
	res.setHeader("content-length", Buffer.byteLength(payload));
	res.end(payload);
}
function errorBody(error) {
	const value = error;
	return {
		code: typeof value?.code === "string" ? value.code : "E_CLIENT_FAILED",
		message: typeof value?.message === "string" ? value.message : String(error)
	};
}
function isLoopback(req) {
	const raw = req.socket.remoteAddress ?? "";
	const address = raw.startsWith("::ffff:") ? raw.slice(7) : raw;
	return address === "::1" || address === "127.0.0.1" || address.startsWith("127.");
}
function isSameOrigin(req) {
	const origin = req.headers.origin;
	if (!origin) return true;
	try {
		return new URL(origin).host === req.headers.host;
	} catch {
		return false;
	}
}
function guard(req, res, method, config) {
	if (!isLoopback(req) || !isSameOrigin(req)) {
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
		if (Number.isFinite(length) && length > config.maxBodyBytes) {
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
		if (size > max) throw new Error("body too large");
		chunks.push(buffer);
	}
	return Buffer.concat(chunks).toString("utf8");
}
function scopeOf(value) {
	if (!value) return "project";
	return SCOPE_DEFS.some((scope) => scope.id === value) ? value : "project";
}
/** Invoke one of the plugin's registered tools by its wire name. */
async function invokeTool(tools, toolName, args, signal) {
	if (!TOOL_NAMES.has(toolName)) throw new Error(`tool is not exposed by the panel: ${toolName}`);
	const tool = tools.get?.(toolName);
	if (!tool?.execute) throw new Error(`tool is not registered: ${toolName}`);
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
async function buildOverview(tools, requestedScope, core) {
	const selectedScope = scopeOf(requestedScope);
	const warnings = [];
	const lists = await Promise.all(SCOPE_DEFS.map(async (scope) => {
		const data = await safeInvoke(tools, "env_list", {
			scope: scope.id,
			limit: 500
		}, warnings);
		return {
			id: scope.id,
			label: scope.label,
			readOnly: scope.readOnly,
			revision: typeof data.revision === "number" ? data.revision : 0,
			count: Array.isArray(data.entries) ? data.entries.length : 0,
			entries: Array.isArray(data.entries) ? data.entries : [],
			truncated: data.truncated === true
		};
	}));
	const selected = lists.find((row) => row.id === selectedScope) ?? lists[lists.length - 1];
	const [runtimeData, snapshotData, diagnosticData, journalData, jobData, projectData, effective] = await Promise.all([
		safeInvoke(tools, "runtime_list", { scope: selectedScope }, warnings),
		safeInvoke(tools, "env_rollback", { scope: selectedScope }, warnings),
		safeInvoke(tools, "env_diagnose", { scope: selectedScope }, warnings),
		safeInvoke(tools, "env_journal", {
			scope: selectedScope,
			limit: 20
		}, warnings),
		safeInvoke(tools, "runtime_job", { action: "list" }, warnings),
		safeInvoke(tools, "env_project", { action: "list" }, warnings),
		buildEffectiveEntries(core, selectedScope, lists, warnings)
	]);
	let scopeNodes = [];
	try {
		scopeNodes = await core?.listScopes?.() ?? [];
	} catch (error) {
		warnings.push(`envCore.listScopes: ${errorBody(error).message}`);
	}
	return {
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
		entries: selected.entries,
		effective,
		effectiveCount: effective.length,
		truncated: selected.truncated,
		runtimes: Array.isArray(runtimeData.runtimes) ? runtimeData.runtimes : [],
		jobs: Array.isArray(jobData.jobs) ? jobData.jobs : [],
		projects: Array.isArray(projectData.projects) ? projectData.projects : [],
		snapshots: Array.isArray(snapshotData.snapshots) ? snapshotData.snapshots : [],
		diagnostics: Array.isArray(diagnosticData.diagnostics) ? diagnosticData.diagnostics : [],
		journal: Array.isArray(journalData.records) ? journalData.records : [],
		journalTotal: typeof journalData.total === "number" ? journalData.total : 0,
		warnings
	};
}
/** Create the exact routes this panel owns. Exported for contract tests. */
function createRoutes(ctx, config) {
	const tools = toolsOf(ctx);
	return [
		{
			kind: "exact",
			path: "/api/dsh-env/health",
			auth: "anonymous",
			handler: (req, res) => {
				if (!guard(req, res, "GET", config)) return;
				json(res, 200, {
					ok: true,
					data: {
						name,
						version: VERSION,
						platform: process.platform
					}
				});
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
					json(res, 200, {
						ok: true,
						data: await buildOverview(tools, url.searchParams.get("scope") ?? "project", coreOf(ctx))
					});
				} catch (error) {
					json(res, 500, {
						ok: false,
						error: errorBody(error)
					});
				}
			}
		},
		{
			kind: "exact",
			path: "/api/dsh-env/tool",
			auth: "anonymous",
			handler: async (req, res) => {
				if (!guard(req, res, "POST", config)) return;
				try {
					const body = JSON.parse(await readBody(req, config.maxBodyBytes));
					if (typeof body.name !== "string") throw new Error("name is required");
					const args = body.args === void 0 ? {} : body.args;
					if (args === null || typeof args !== "object" || Array.isArray(args)) throw new Error("args must be an object");
					json(res, 200, {
						ok: true,
						data: await invokeTool(tools, body.name, args, AbortSignal.timeout(config.timeoutMs))
					});
				} catch (error) {
					json(res, 400, {
						ok: false,
						error: errorBody(error)
					});
				}
			}
		}
	];
}
/** Mount the browser bridge when a web server is part of this host. */
function apply(ctx, config) {
	if (!config.enabled) return;
	const webServer = webServerOf(ctx);
	if (!webServer?.register) return;
	ctx.effect(() => {
		const disposers = createRoutes(ctx, config).map((route) => webServer.register(route));
		return () => {
			for (const dispose of disposers) dispose();
		};
	}, "dsh-env-client: routes");
}
export { Config, apply, buildEffectiveEntries, buildOverview, createRoutes, inject, invokeTool, name };
