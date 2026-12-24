import Schema from "@deepseek-ai/schemastery";
import { EnvError, ErrorCode, configureSettings, createEntry, createTraceId, defaultDataDir, describeLaunchEnvironment, diffScopeWithOs, formatEnvExport, isEnvError, isPathKey, isTraceId, keyId, liveConfig, runWithSession, toDotenv, updateOwnVolatileSettings, validateKey } from "dsh-env-core";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { OS_DOMAINS, isSecretName, mergeDomains, mergeScopePath, readOsDomains, syncSystemScope } from "dsh-env-system";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ADAPTER_COMMAND_ENV_KEYS } from "dsh-env-runtime";
// src/helpers.ts
/** Open object output schema shared by every tool. */
const OUT = {
	type: "object",
	additionalProperties: true
};
/** Render any canonical value as pretty JSON text. */
function renderJson(_args, value) {
	return [{
		type: "text",
		text: JSON.stringify(value, null, 2)
	}];
}
/** Cast a typed result into the canonical output type declared by {@link OUT}. */
function asJson(value) {
	const normalized = losslessJson(value);
	if (normalized === void 0) throw new TypeError("tool output must be a JSON value");
	return normalized;
}
/**
* The host snapshots every tool result with its lossless-JSON predicate.
* Plain `JSON.stringify` drops `undefined` object fields and turns array holes
* into null, so a value that looks fine over HTTP can fail inside a real chat
* tool call. Normalize once at the tool boundary: omit undefined object fields,
* null-fill undefined array slots, and reject values JSON cannot represent.
*/
function losslessJson(value, seen = /* @__PURE__ */ new Set()) {
	if (value === null) return null;
	if (value === void 0) return void 0;
	if (typeof value === "string" || typeof value === "boolean") return value;
	if (typeof value === "number") {
		if (!Number.isFinite(value)) throw new TypeError("tool output contains a non-finite number");
		return Object.is(value, -0) ? 0 : value;
	}
	if (typeof value === "bigint" || typeof value === "function" || typeof value === "symbol") throw new TypeError(`tool output contains a non-JSON ${typeof value}`);
	if (value instanceof Date) return value.toISOString();
	if (Array.isArray(value)) {
		if (seen.has(value)) throw new TypeError("tool output contains a circular array");
		seen.add(value);
		const out = Array.from(value, (item) => losslessJson(item, seen) ?? null);
		seen.delete(value);
		return out;
	}
	if (typeof value === "object") {
		const prototype = Object.getPrototypeOf(value);
		if (prototype !== Object.prototype && prototype !== null) throw new TypeError("tool output contains a non-plain object");
		if (seen.has(value)) throw new TypeError("tool output contains a circular object");
		seen.add(value);
		const out = {};
		for (const [key, item] of Object.entries(value)) {
			const normalized = losslessJson(item, seen);
			if (normalized !== void 0) out[key] = normalized;
		}
		seen.delete(value);
		return out;
	}
}
/** Engine service or a loud failure. */
function coreOf(ctx) {
	const core = ctx.envCore;
	if (!core) throw new EnvError(ErrorCode.stateInconsistent, "envCore service is not available");
	return core;
}
/** Runtime service or a loud failure. */
function runtimeOf(ctx) {
	const runtime = ctx.envRuntime;
	if (!runtime) throw new EnvError(ErrorCode.stateInconsistent, "envRuntime service is not available");
	return runtime;
}
/** Reuse the host call id as trace id when it is log-safe, else generate one. */
function traceIdForCall(exec) {
	const callId = exec?.callId;
	return isTraceId(callId) ? callId : createTraceId();
}
/** Read a trace id already attached to an error (details first, then own field). */
function traceIdOfError(error) {
	if (!error || typeof error !== "object") return void 0;
	const value = error;
	if (isTraceId(value.traceId)) return value.traceId;
	if (value.details && typeof value.details === "object" && !Array.isArray(value.details)) {
		const nested = value.details.traceId;
		if (isTraceId(nested)) return nested;
	}
}
/**
* Attach a trace id to an error without changing its stable code/message.
* `EnvError` is cloned so `details` stays immutable; other extensible errors
* receive an own `traceId` field. Unknown primitives are returned untouched.
*/
function attachTraceId(error, traceId) {
	if (isEnvError(error)) {
		if (traceIdOfError(error)) return error;
		const base = error.details;
		const details = base && typeof base === "object" && !Array.isArray(base) ? {
			...base,
			traceId
		} : base !== void 0 ? {
			traceId,
			detail: base
		} : { traceId };
		return new EnvError(error.code, error.message, {
			cause: error.cause ?? error,
			details
		});
	}
	if (error && typeof error === "object" && Object.isExtensible(error)) {
		if (!traceIdOfError(error)) try {
			error.traceId = traceId;
		} catch {}
	}
	return error;
}
/**
* Extract only non-value metadata from tool arguments for failure audit:
* scope and key names, never `value`, `lines`, commands or secrets.
*/
function failureFields(args) {
	if (!args || typeof args !== "object" || Array.isArray(args)) return {};
	const record = args;
	const keys = [];
	const pushKey = (value) => {
		if (typeof value === "string" && value.trim().length > 0) keys.push(value);
	};
	const scope = typeof record.scope === "string" ? record.scope : void 0;
	pushKey(record.key);
	pushKey(record.name);
	if (Array.isArray(record.keys)) for (const key of record.keys) pushKey(key);
	if (Array.isArray(record.changes)) {
		for (const change of record.changes) if (change && typeof change === "object" && !Array.isArray(change)) pushKey(change.key);
	}
	return {
		...scope !== void 0 ? { scope } : {},
		...keys.length > 0 ? { keys } : {}
	};
}
// src/present.ts
function record(raw) {
	return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {};
}
function text(value) {
	return typeof value === "string" ? value : "";
}
function size(value) {
	return Array.isArray(value) ? value.length : 0;
}
function short(value) {
	const id = text(value);
	return id.length > 8 ? `${id.slice(0, 8)}…` : id || "?";
}
function card(title, kind, rawInput) {
	return {
		card: "generic",
		kind,
		title,
		...rawInput === void 0 ? {} : { rawInput }
	};
}
/**
* Card for one `env_*` call. Unknown tools return `undefined`, which keeps the
* host's default argument rendering.
*/
function presentEnvCall(tool, raw) {
	const args = record(raw);
	const scope = text(args.scope) || "project";
	switch (tool) {
		case "env_set": return card(`Set ${text(args.key) || "(missing key)"} in ${scope}`, "edit", {
			scope,
			strategy: text(args.strategy) || "replace",
			secret: args.secret === true
		});
		case "env_unset": return card(`Remove ${size(args.keys)} variable(s) from ${scope}`, "delete", { keys: Array.isArray(args.keys) ? args.keys : [] });
		case "env_bundle": return card(`Apply ${size(args.changes)} change(s) to ${scope}`, "edit");
		case "env_import": return card(`Import .env into ${scope}`, "edit");
		case "env_apply": return card(`Apply plan ${short(args.planId)}`, "edit");
		case "env_rollback": return args.snapshotRef ? card(`Roll back to snapshot ${short(args.snapshotRef)}`, "move") : card("List environment snapshots", "read");
		case "env_export": return card(`Export ${scope} as ${text(args.format) || "json"}${args.includeSecrets === true ? " with secrets" : ""}`, "read");
		case "env_vault_set": return card(`Store secret ${text(args.key) || "?"} in the vault (${scope})`, "edit");
		case "env_vault_import": return card(`Move ${text(args.key) || "?"} into the vault (${scope})`, "move");
		case "env_vault_remove": return card(`Remove vault reference ${text(args.key) || "?"} (${scope})`, "delete");
		default: return;
	}
}
/** Card for one `runtime_*` call that changes installed versions or PATH. */
function presentRuntimeCall(tool, raw) {
	const args = record(raw);
	const runtime = text(args.runtimeId) || text(args.id) || text(args.runtime) || "runtime";
	switch (tool) {
		case "runtime_install": return card(`Install ${runtime} ${text(args.version) || "latest"}`, "execute");
		case "runtime_use": return card(`Switch ${runtime} to ${text(args.version) || "current"}`, "execute");
		case "runtime_use_path": return card(`Use ${runtime} from ${text(args.dir) || "a directory"}`, "move");
		case "runtime_update": return card(`Update ${runtime}${args.dryRun === false ? "" : " (preview)"}`, "execute");
		case "runtime_lockfile": return card(`Runtime lockfile: ${text(args.action) || "read"}`, "edit");
		default: return;
	}
}
// src/shell-env.ts
/** Contributor name registered with `ctx.shellEnv`. */
const SHELL_ENV_CONTRIBUTOR = "dsh-env-general";
/**
* Built-in runtime homes exposed to model shells. The keys are fixed at
* registration because the host requires every contributor to declare its
* complete key set before the first command. Java/Maven/Gradle use a `DSH_*`
* mirror because their conventional homes (`JAVA_HOME`, ...) are outside the
* managed namespace and cannot be contributed.
*/
const RUNTIME_SHELL_ENV = [
	{
		runtimeId: "go",
		key: "DSH_GO_HOME",
		description: "Active Go home managed by dsh-env-general (user scope)"
	},
	{
		runtimeId: "gradle",
		key: "DSH_GRADLE_HOME",
		description: "Active Gradle home managed by dsh-env-general (user scope)"
	},
	{
		runtimeId: "java",
		key: "DSH_JAVA_HOME",
		description: "Active Java home managed by dsh-env-general (user scope)"
	},
	{
		runtimeId: "maven",
		key: "DSH_MAVEN_HOME",
		description: "Active Maven home managed by dsh-env-general (user scope)"
	},
	{
		runtimeId: "node",
		key: "DSH_NODE_HOME",
		description: "Active Node.js home managed by dsh-env-general (user scope)"
	},
	{
		runtimeId: "npm",
		key: "DSH_NPM_HOME",
		description: "Active npm home managed by dsh-env-general (user scope)"
	},
	{
		runtimeId: "pnpm",
		key: "DSH_PNPM_HOME",
		description: "Active pnpm home managed by dsh-env-general (user scope)"
	},
	{
		runtimeId: "python",
		key: "DSH_PYTHON_HOME",
		description: "Active Python home managed by dsh-env-general (user scope)"
	},
	{
		runtimeId: "rust",
		key: "DSH_RUST_HOME",
		description: "Active Rust home managed by dsh-env-general (user scope)"
	}
];
/** Declared `variables` object passed to `ctx.shellEnv.register`. */
const RUNTIME_SHELL_ENV_DECLARATIONS = Object.fromEntries([...RUNTIME_SHELL_ENV].sort((left, right) => left.key.localeCompare(right.key)).map((row) => [row.key, { description: row.description }]));
/**
* Documented boundary for PATH injection. Plain-language details are kept in
* one place so the tool output, the terminal page and the docs agree.
*/
const PATH_INJECTION_BOUNDARY = {
	key: "PATH",
	allowed: false,
	namespace: "DSH_*",
	reasonCode: "host_managed_namespace",
	reason: "DSH model shell tools pass only the managed DSH_* snapshot (ctx.shellEnv.collect) as dshEnv. Contributor registration rejects any key that does not start with DSH_, PATH is not in that namespace, and the bootstrap .env loader forbids PATH.",
	options: [
		"Write OS user/system PATH or a POSIX shell managed block: after a verified write the plugin incrementally syncs only PATH into the running DSH process (and reconciles an already-matching PATH on request), so model shells and subprocesses see it without waiting for a restart. ctx.shellEnv still rejects PATH.",
		"Select the shell binary through DSH Settings -> Shell when the host executor exposes a path field.",
		"Expose managed runtime homes as DSH_* facts through ctx.shellEnv instead of rewriting PATH."
	]
};
/**
* Pick the injectable `DSH_*` runtime home values from a resolved user scope.
*
* For each built-in runtime the spec's current `envKey` is preferred (so a
* user override such as `NODE_HOME` is still honored) with the canonical
* `DSH_*` key as fallback. Secret, ref and empty entries are never copied.
*/
function pickRuntimeShellEnv(values, specOf, platform = process.platform) {
	const windows = platform === "win32";
	const index = /* @__PURE__ */ new Map();
	for (const [key, row] of Object.entries(values)) if (row && typeof row === "object") index.set(keyId(key, windows), row);
	const out = {};
	for (const binding of RUNTIME_SHELL_ENV) {
		const specKey = specOf(binding.runtimeId)?.envKey;
		const candidates = [.../* @__PURE__ */ new Set([...specKey ? [specKey] : [], binding.key])];
		for (const candidate of candidates) {
			const row = index.get(keyId(candidate, windows));
			if (!row || row.secret === true || row.kind === "secret" || row.kind === "ref") continue;
			if (typeof row.value === "string" && row.value.length > 0) {
				out[binding.key] = row.value;
				break;
			}
		}
	}
	return out;
}
function messageOf$1(error) {
	return error instanceof Error ? error.message : String(error);
}
function shellEnvOf(ctx) {
	const host = ctx;
	try {
		const resolved = host.get?.("shellEnv", false);
		if (resolved && typeof resolved === "object") return resolved;
	} catch {}
	return host.shellEnv;
}
/**
* Cached, event-refreshed contributor for the host managed shell environment.
*/
var RuntimeShellEnvBridge = class {
	ctx;
	options;
	platform;
	refreshTtlMs;
	now;
	snapshot = {};
	updatedAt;
	lastRefreshAt = 0;
	refreshing;
	disposed = false;
	available = false;
	registered = false;
	reason;
	lastError;
	disposeRegistration;
	unsubscribers = [];
	constructor(ctx, options) {
		this.ctx = ctx;
		this.options = options;
		this.platform = options.platform ?? process.platform;
		this.refreshTtlMs = Math.max(0, options.refreshTtlMs ?? 1e3);
		this.now = options.now ?? (() => Date.now());
	}
	/** Register the contributor and listeners; returns a disposer for the effect. */
	start() {
		if (this.disposed) return () => {};
		const service = shellEnvOf(this.ctx);
		if (!service || typeof service.register !== "function") {
			this.available = false;
			this.reason = "host_unavailable";
			return () => {};
		}
		this.available = true;
		try {
			const dispose = service.register({
				name: SHELL_ENV_CONTRIBUTOR,
				variables: RUNTIME_SHELL_ENV_DECLARATIONS,
				resolve: () => this.resolve()
			});
			this.disposeRegistration = typeof dispose === "function" ? dispose : () => {};
			this.registered = true;
			this.reason = void 0;
		} catch (error) {
			this.registered = false;
			this.lastError = messageOf$1(error);
			this.reason = /already registered/u.test(this.lastError) ? "name_conflict" : /already owned/u.test(this.lastError) ? "key_conflict" : "registration_failed";
			return () => {};
		}
		this.subscribe();
		this.refresh();
		return () => {
			this.disposed = true;
			for (const off of this.unsubscribers.splice(0)) try {
				off();
			} catch {}
			try {
				this.disposeRegistration?.();
			} catch {}
			this.disposeRegistration = void 0;
			this.registered = false;
		};
	}
	subscribe() {
		const host = this.ctx;
		if (typeof host.on !== "function") return;
		for (const event of [
			"env/changed",
			"runtime/activated",
			"runtime/installed",
			"runtime/removed",
			"runtime/removed-family",
			"runtime/path-settings"
		]) try {
			const off = host.on(event, () => {
				this.refresh();
			});
			if (typeof off === "function") this.unsubscribers.push(off);
		} catch {}
	}
	/** Synchronous resolver called by `ctx.shellEnv.collect` per shell call. */
	resolve() {
		if (this.disposed || !this.options.isEnabled()) return {};
		if (this.now() - this.lastRefreshAt > this.refreshTtlMs) this.refresh();
		const out = {};
		for (const binding of RUNTIME_SHELL_ENV) {
			const value = this.snapshot[binding.key];
			if (typeof value === "string" && value.length > 0) out[binding.key] = value;
		}
		return out;
	}
	/** Recompute the snapshot from the user scope; never rejects. */
	refresh() {
		if (this.refreshing) return this.refreshing;
		this.refreshing = Promise.resolve().then(async () => {
			try {
				const values = pickRuntimeShellEnv((await this.options.core().resolve("user")).values, (runtimeId) => {
					try {
						const spec = this.options.runtime().spec(runtimeId);
						return { envKey: typeof spec?.envKey === "string" ? spec.envKey : void 0 };
					} catch {
						return;
					}
				}, this.platform);
				if (this.disposed) return;
				this.snapshot = values;
				this.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
				this.lastError = void 0;
			} catch (error) {
				this.lastError = messageOf$1(error);
			} finally {
				this.lastRefreshAt = this.now();
				this.refreshing = void 0;
			}
		});
		return this.refreshing;
	}
	/** Current values-free status plus the active non-secret homes. */
	report() {
		const enabled = this.options.isEnabled();
		const declared = RUNTIME_SHELL_ENV.map((binding) => {
			const value = this.snapshot[binding.key];
			return {
				key: binding.key,
				description: binding.description,
				...typeof value === "string" && value.length > 0 ? { value } : {}
			};
		});
		return {
			available: this.available,
			registered: this.registered,
			enabled,
			contributor: SHELL_ENV_CONTRIBUTOR,
			namespace: "DSH_*",
			declared,
			values: enabled && this.registered ? { ...this.snapshot } : {},
			...this.updatedAt ? { updatedAt: this.updatedAt } : {},
			...this.lastError ? { lastError: this.lastError } : {},
			...this.reason ? { reason: this.reason } : {},
			pathInjection: PATH_INJECTION_BOUNDARY
		};
	}
};
/** Persist the `shellEnvContribution` switch through the host settings page. */
function configureShellEnvContribution(ctx, enabled) {
	return updateOwnVolatileSettings(ctx, { shellEnvContribution: enabled });
}
/** Build the bridge for one plugin mount. */
function createShellEnvBridge(ctx, options) {
	return new RuntimeShellEnvBridge(ctx, options);
}
// src/vault.ts
/**
* Vault helpers: translate `ref` entries to `ctx.credentials` references.
* @module dsh-env-tools/vault
*/
/** Credential provider, when the host composes one. */
function credentialsOf(ctx) {
	return ctx.get?.("credentials", false);
}
/** Approval service, when the host composes one. */
function approvalOf(ctx) {
	return ctx.get?.("approval", false);
}
/**
* Deterministic vault address for one scoped variable.
*
* The readable prefix alone is lossy: `A-B` and `A_B` (or `profile:work` +
* `X` and `profile` + `work_X`) collapse to the same POSIX name and would
* share one stored secret across scopes or keys. A stable digest of the exact
* `(scope, key)` pair appended to the readable part keeps the id POSIX-valid
* and collision-free while remaining deterministic across processes.
*/
function vaultRef(scope, key) {
	return `DSH_ENV_${scope.replace(/[^A-Za-z0-9]+/gu, "_").toUpperCase()}_${key.replace(/[^A-Za-z0-9]+/gu, "_").toUpperCase()}_${createHash("sha256").update(`${scope}\0${key}`, "utf8").digest("hex").slice(0, 8).toUpperCase()}`;
}
/**
* Find the newest successful vault write for `key` and classify its age.
* `maxAgeDays <= 0` disables the policy; a missing journal entry is unknown,
* not stale, because old state may predate journal retention.
*/
function vaultRotation(records, key, maxAgeDays, now = Date.now()) {
	const wanted = keyId(key);
	let newest;
	for (const record of records) {
		if (record.result !== "ok" || !record.actor.includes("vault")) continue;
		if (!record.keys?.some((item) => keyId(item) === wanted)) continue;
		const time = Date.parse(record.ts);
		if (!Number.isFinite(time)) continue;
		if (!newest || time > newest.time) newest = {
			ts: record.ts,
			time
		};
	}
	if (!newest) return { rotationDue: false };
	const ageDays = Math.max(0, Math.floor((now - newest.time) / 864e5));
	return {
		rotatedAt: newest.ts,
		ageDays,
		rotationDue: maxAgeDays > 0 && ageDays >= maxAgeDays
	};
}
/** Resolve one vault reference; `undefined` when unconfigured or no provider exists. */
async function resolveVaultRef(ctx, ref) {
	const credentials = credentialsOf(ctx);
	if (!credentials) return void 0;
	try {
		return await credentials.resolve(ref);
	} catch {
		return;
	}
}
/** Store one secret under a vault reference. */
async function storeVaultRef(ctx, ref, value) {
	const credentials = credentialsOf(ctx);
	if (!credentials) throw new EnvError(ErrorCode.secretUnavailable, "the host does not expose ctx.credentials; cannot store this secret");
	if (value.length === 0) throw new EnvError(ErrorCode.valueInvalid, "a stored secret must not be empty");
	await credentials.set(ref, value);
}
/** Remove one vault reference; a missing record is a no-op. */
async function removeVaultRef(ctx, ref) {
	const credentials = credentialsOf(ctx);
	if (!credentials) throw new EnvError(ErrorCode.secretUnavailable, "the host does not expose ctx.credentials; cannot remove this secret");
	await credentials.unset(ref);
}
/**
* Replace `ref` entries with their vault values before an OS write.
* Missing references are omitted and reported; plaintext never enters state.
*/
async function materializeEntries(ctx, entries, keys) {
	const values = /* @__PURE__ */ new Map();
	const warnings = [];
	const byKey = new Map(Object.values(entries).map((entry) => [keyId(entry.key), entry]));
	for (const key of keys) {
		const entry = byKey.get(keyId(key));
		if (!entry) continue;
		if (entry.kind !== "ref") {
			values.set(entry.key, entry.value);
			continue;
		}
		const resolved = await resolveVaultRef(ctx, entry.value);
		if (!resolved) {
			warnings.push(`${entry.key}: vault reference ${entry.value} is not configured`);
			continue;
		}
		values.set(entry.key, resolved.value);
	}
	return {
		values,
		warnings
	};
}
/** Reveal approval gate shared by `env_get` and vault tools. */
async function approveReveal(ctx, exec, options, toolName, reason) {
	if (!options.revealRequiresApproval) return true;
	const approval = approvalOf(ctx);
	const agent = exec?.agent;
	if (approval && agent) return await approval.request({
		agent,
		toolName,
		callId: exec?.callId,
		reason
	}) === "allowed-once";
	return options.confirmReveal === true;
}
// src/env-tool-params.ts
const scopeParam = {
	type: "string",
	description: "Scope id: sys, user, dshGlobal, profile, session or project.",
	required: true
};
/**
* Read tools accept an omitted scope and fall back to the plugin's
* `defaultScope`. Write tools keep the scope required so a missing field can
* never land a variable in an unexpected layer.
*/
const readScopeParam = {
	type: "string",
	description: "Scope id: sys, user, dshGlobal, profile, session or project. Defaults to the plugin defaultScope."
};
function csvCell(value) {
	const text = value === void 0 || value === null ? "" : String(value);
	return /[",\n\r]/u.test(text) ? `"${text.replaceAll("\"", "\"\"")}"` : text;
}
function journalCsv(records) {
	const columns = [
		"seq",
		"ts",
		"op",
		"scope",
		"actor",
		"result",
		"before",
		"after",
		"keys",
		"warnings"
	];
	const lines = [columns.join(",")];
	for (const record of records) lines.push(columns.map((column) => {
		const value = record[column];
		if (Array.isArray(value)) return csvCell(value.join(" "));
		return csvCell(value);
	}).join(","));
	return `${lines.join("\n")}\n`;
}
const dryRunParam = {
	type: "boolean",
	description: "Stage a plan without writing (default depends on plugin config)."
};
/**
* Defensively validate env_bundle rows. The public tool schema rejects bad
* shapes first with INVALID_ARGS; this guard keeps direct/internal callers on
* the same E_VALUE_INVALID contract before any core state is touched.
*/
function parseBundleChanges(raw) {
	if (!Array.isArray(raw) || raw.length === 0) throw new EnvError(ErrorCode.valueInvalid, "changes must contain at least one row");
	return raw.map((entry, index) => {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new EnvError(ErrorCode.valueInvalid, `changes[${index}] must be an object with a string key`);
		const row = entry;
		if (typeof row.key !== "string") throw new EnvError(ErrorCode.valueInvalid, `changes[${index}].key must be a string`);
		if (row.value !== void 0 && typeof row.value !== "string") throw new EnvError(ErrorCode.valueInvalid, `changes[${index}].value must be a string when provided`);
		return row;
	});
}
// src/env-tool-support.ts
/** Values-free status used when the host has no ctx.shellEnv service. */
function shellEnvUnavailableReport(enabled) {
	return {
		available: false,
		registered: false,
		enabled,
		contributor: SHELL_ENV_CONTRIBUTOR,
		namespace: "DSH_*",
		declared: RUNTIME_SHELL_ENV.map((row) => ({
			key: row.key,
			description: row.description
		})),
		values: {},
		reason: "host_unavailable",
		pathInjection: PATH_INJECTION_BOUNDARY
	};
}
function fallbackTerminalReport(system) {
	const capability = system?.capabilities?.();
	const platform = capability?.platform ?? process.platform;
	return {
		platform,
		shells: [],
		profiles: [],
		sampling: {
			enabled: false,
			mode: "clean",
			capable: false
		},
		capabilities: {
			platform,
			reads: capability?.reads ?? [],
			writes: capability?.writes ?? []
		},
		profileWritable: platform !== "win32",
		error: "terminal_service_unavailable"
	};
}
function systemOf(ctx) {
	return ctx.get?.("envSystem");
}
/** Domains to read when the caller names none: follow the host's own contract. */
function defaultOsDomains(ctx) {
	const picked = (systemOf(ctx)?.capabilities?.().reads ?? []).filter((id) => OS_DOMAINS.includes(id));
	if (picked.length > 0) return picked;
	return process.platform === "win32" ? [
		"user",
		"sys",
		"volatile",
		"shell"
	] : ["user", "shell"];
}
/** Secret-classed keys whose clear text is visible in a revealed list row. */
function revealedSecretKeys(entries) {
	return entries.filter((entry) => entry.masked !== true && (entry.kind === "secret" || entry.kind === "ref")).map((entry) => entry.key);
}
/**
* Append a reveal audit row without failing a read the user already approved.
*
* The values are the caller's business; this only records which keys left the
* plugin. A session scope or a failed save is surfaced as a warning so the
* caller can tell "revealed and audited" from "revealed, trail incomplete".
*/
async function auditReveal(core, scope, keys, actor) {
	if (!keys || keys.length === 0) return [];
	try {
		const result = await core.recordReveal(scope, keys, actor);
		if (result.recorded || result.reason === "session") return [];
		return [`reveal audit not persisted (${result.reason ?? "unknown"})`];
	} catch (error) {
		return [`reveal audit failed: ${error.message}`];
	}
}
/**
* Windows variable names are case-insensitive: importing two spellings of the
* same key, or a spelling that already exists in the scope, would overwrite
* one of them. POSIX keeps them distinct. Extracted so both branches stay
* testable on either host platform.
*/
function importCaseConflict(windows, key, twin, clash) {
	if (!windows) return void 0;
	if (twin) return `${key}: 与 ${twin} 大小写重复，导入会互相覆盖`;
	if (clash && clash !== key) return `${key}: 作用域已有 ${clash}，Windows 下视为同一变量`;
}
/**
* True when the OS value for `key` is still an unresolved shell expression.
* Windows variable names are case-insensitive: a shell profile may report
* `Path` unresolved while the caller imports `PATH`. Extracted so the Windows
* branch stays testable from either host platform.
*/
function osValueUnresolved(unresolved, key, windows) {
	const wanted = keyId(key, windows);
	return unresolved.some((name) => keyId(name, windows) === wanted);
}
function normalizeOsDomains(input, fallback) {
	if (!input || input.length === 0) return {
		ok: true,
		domains: [...fallback]
	};
	const domains = [];
	for (const item of input) {
		const id = item.trim();
		if (!OS_DOMAINS.includes(id)) return {
			ok: false,
			message: `unknown domain ${item}; expected one of ${OS_DOMAINS.join(", ")}`
		};
		if (!domains.includes(id)) domains.push(id);
	}
	return {
		ok: true,
		domains
	};
}
async function readDomainRows(ctx, domains, options = {}) {
	const system = systemOf(ctx);
	if (system?.inventory && options.force === true) try {
		const inventory = await system.inventory(domains, {
			force: true,
			trigger: "refresh"
		});
		const scan = inventory.scan ?? (system.scanStatus ? await system.scanStatus(domains).catch(() => void 0) : void 0);
		return {
			rows: inventory.domains,
			platform: process.platform,
			...scan ? { scan } : {}
		};
	} catch {
		if (!system.domains) system.invalidate?.();
	}
	if (system?.domains) {
		if (options.force === true) system.invalidate?.();
		const rows = await system.domains(domains);
		const scan = system.scanStatus ? await system.scanStatus(domains).catch(() => void 0) : void 0;
		return {
			rows,
			platform: process.platform,
			...scan ? { scan } : {}
		};
	}
	if (system) return {
		rows: await readOsDomains(domains, { platform: process.platform }),
		platform: process.platform
	};
}
/** True when a value cannot be stored as a single-line environment entry. */
function hasControlChars(value) {
	for (const char of value) {
		const code = char.codePointAt(0) ?? 0;
		if (code < 32 || code === 127) return true;
	}
	return false;
}
function findOsValue(values, key, windows) {
	if (Object.hasOwn(values, key)) return values[key];
	if (!windows) return void 0;
	const wanted = keyId(key, true);
	const match = Object.keys(values).find((name) => keyId(name, true) === wanted);
	return match === void 0 ? void 0 : values[match];
}
function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}
async function syncEnabled(ctx, scope, options) {
	const kind = scope.split(":", 1)[0];
	if (kind === "sys") return coreOf(ctx).machineWriteAllowed() === true;
	return kind === "user" && options.syncUserScope;
}
async function syncScope(ctx, core, scope, keys, options, removals = [], syncOptions = {}) {
	if (!await syncEnabled(ctx, scope, options)) return void 0;
	const system = systemOf(ctx);
	if (!system) return void 0;
	const raw = await core.rawEntries(scope);
	const byKey = new Map(Object.values(raw).map((entry) => [keyId(entry.key), entry]));
	const { values, warnings } = await materializeEntries(ctx, raw, keys);
	const windows = process.platform === "win32";
	const changes = [...keys.flatMap((key) => {
		const value = values.get(key);
		if (value === void 0) return [];
		const entry = byKey.get(keyId(key));
		const strategy = entry?.strategy === "prepend" || entry?.strategy === "append" || entry?.strategy === "mask" ? entry.strategy : "replace";
		return [{
			key,
			value,
			strategy,
			...isPathKey(key, windows) && strategy === "replace" && syncOptions.allowPathShrink === true ? { allowPathShrink: true } : {}
		}];
	}), ...removals.map((key) => ({ key }))];
	const result = await syncSystemScope(system, scope, changes);
	return result && warnings.length > 0 ? {
		...result,
		warnings
	} : result;
}
async function previousVaultValue(ctx, ref) {
	const credentials = credentialsOf(ctx);
	if (!credentials) return void 0;
	try {
		return (await credentials.resolve(ref))?.value;
	} catch {
		return;
	}
}
async function stateUsesRef(core, scope, key, ref) {
	try {
		const raw = await core.rawEntries(scope);
		const entry = Object.values(raw).find((row) => keyId(row.key) === keyId(key));
		return entry?.kind === "ref" && entry.value === ref;
	} catch {
		return;
	}
}
async function compensateVaultWrite(ctx, core, scope, key, ref, previous, applyError) {
	const credentials = credentialsOf(ctx);
	if (!credentials) return "kept";
	if (previous !== void 0) try {
		await credentials.set(ref, previous);
		return "restored";
	} catch (error) {
		if (await stateUsesRef(core, scope, key, ref) === true) return "kept-current";
		throw new EnvError(ErrorCode.providerFailed, `apply failed (${messageOf(applyError)}); the previous vault value could not be restored: ${messageOf(error)}`, { cause: error });
	}
	const referenced = await stateUsesRef(core, scope, key, ref);
	if (referenced === true) return "kept-current";
	if (referenced === void 0) return "kept";
	try {
		await credentials.unset(ref);
		return "cleared";
	} catch (error) {
		throw new EnvError(ErrorCode.providerFailed, `apply failed (${messageOf(applyError)}); the staged vault value could not be removed: ${messageOf(error)}`, { cause: error });
	}
}
async function storeVaultForPlan(ctx, core, planId, ref, value) {
	try {
		await storeVaultRef(ctx, ref, value);
	} catch (error) {
		try {
			await core.discardPlan(planId);
		} catch (cleanupError) {
			throw new EnvError(ErrorCode.stateInconsistent, `${messageOf(error)}; staged plan ${planId} could not be discarded: ${messageOf(cleanupError)}`, { cause: error });
		}
		const code = error instanceof EnvError ? error.code : ErrorCode.providerFailed;
		throw new EnvError(code, messageOf(error), { cause: error });
	}
}
async function applyVaultPlan(ctx, core, planId, scope, key, ref, actor, options, previous) {
	try {
		return await applyPlan(ctx, core, planId, actor, options);
	} catch (error) {
		const note = {
			restored: "previous vault value was restored",
			cleared: "staged vault value was removed",
			"kept-current": "the new vault value was kept because its reference remains configured",
			kept: "vault value was kept because the current reference state is uncertain"
		}[await compensateVaultWrite(ctx, core, scope, key, ref, previous, error)];
		const code = error instanceof EnvError ? error.code : ErrorCode.providerFailed;
		throw new EnvError(code, `${messageOf(error)}; ${note}`, { cause: error });
	}
}
async function applyPlan(ctx, core, planId, actor, options) {
	const plan = await core.getPlan(planId);
	const result = await core.apply(planId, actor);
	const keys = plan.diff.filter((row) => row.action !== "remove").map((row) => row.key);
	const removals = plan.diff.filter((row) => row.action === "remove").map((row) => row.key);
	try {
		const mirror = await syncScope(ctx, core, plan.scope, keys, options, removals, { allowPathShrink: true });
		return mirror ? {
			...result,
			system: mirror
		} : { ...result };
	} catch (error) {
		if (!result.snapshotRef) throw error;
		try {
			await core.rollback(result.snapshotRef, "tool:auto-rollback");
		} catch (rollbackError) {
			throw new EnvError(ErrorCode.stateInconsistent, `system mirror failed and the plugin snapshot could not be restored: ${messageOf(rollbackError)}`, { cause: error });
		}
		const code = error instanceof EnvError ? error.code : ErrorCode.providerFailed;
		throw new EnvError(code, `${messageOf(error)}; plugin state was restored`, { cause: error });
	}
}
// src/env-project-vault-tools.ts
/** Build the project-binding and vault tools; kept apart from variable CRUD. */
function projectVaultTools(ctx, options) {
	return [
		defineTool({
			name: "env_project",
			description: "Bind, list or resolve project scopes by directory. A working directory matches the deepest project root; globs (`**`, `*`, `?`) are relative to that root. `discover` reads the nearest .dshenv.toml; `preview` reports the bind target and the [env] diff without changing state; `activate` binds it, copies `[env]` entries and starts watching the marker; `deactivate` clears the active binding without deleting the project scope; `remove` deletes a project scope and its entries (requires force when entries exist, and refuses while the project is active); `watch`/`unwatch` manage that watcher explicitly.",
			parameters: {
				action: {
					type: "string",
					description: "bind, list, match, discover, preview, activate, deactivate, remove, watch, unwatch or current.",
					required: true
				},
				name: {
					type: "string",
					description: "Project scope name (without the project: prefix)."
				},
				origin: {
					type: "string",
					description: "Absolute project directory."
				},
				globs: {
					type: "array",
					items: { type: "string" },
					description: "Relative directory globs, e.g. packages/**."
				},
				cwd: {
					type: "string",
					description: "Working directory to resolve for match/discover/activate."
				},
				file: {
					type: "string",
					description: "Marker file name, default .dshenv.toml."
				},
				apply: {
					type: "boolean",
					description: "For activate/watch, commit the parsed [env] entries and re-apply on marker changes. Defaults to true."
				},
				force: {
					type: "boolean",
					description: "For remove, also delete the project's variables. Without it a non-empty project is refused."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				if (args.action === "current") return asJson(await core.currentProject());
				if (args.action === "discover") {
					const cwd = args.cwd || process.cwd();
					return asJson({
						cwd,
						file: await core.discoverProject(cwd, args.file) ?? null
					});
				}
				if (args.action === "preview") {
					const cwd = args.cwd || process.cwd();
					return asJson(await core.previewProjectActivation(cwd, { fileName: args.file }));
				}
				if (args.action === "activate") {
					const cwd = args.cwd || process.cwd();
					return asJson(await core.activateProject(cwd, {
						fileName: args.file,
						apply: args.apply !== false
					}));
				}
				if (args.action === "watch") {
					const cwd = args.cwd || process.cwd();
					return asJson(await core.watchProject(cwd, {
						fileName: args.file,
						apply: args.apply !== false
					}));
				}
				if (args.action === "deactivate") return asJson({
					removed: await core.deactivateProject(),
					current: await core.currentProject()
				});
				if (args.action === "unwatch") {
					const cwd = args.cwd || process.cwd();
					return asJson(await core.unwatchProject(cwd));
				}
				if (args.action === "remove") {
					if (!args.name) throw new EnvError(ErrorCode.valueInvalid, "name is required for remove");
					return asJson(await core.removeProject(args.name, { force: args.force === true }));
				}
				if (args.action === "bind") {
					if (!args.name || !args.origin) throw new EnvError(ErrorCode.valueInvalid, "name and origin are required for bind");
					return asJson({ project: await core.bindProject(args.name, args.origin, args.globs ?? []) });
				}
				if (args.action === "list") return asJson({ projects: await core.projects() });
				if (args.action === "match") {
					if (!args.cwd) throw new EnvError(ErrorCode.valueInvalid, "cwd is required for match");
					const node = await core.projectFor(args.cwd);
					return asJson({
						cwd: args.cwd,
						project: node ?? null,
						scope: node?.id ?? null
					});
				}
				throw new EnvError(ErrorCode.valueInvalid, `unknown project action: ${args.action}`);
			}
		}),
		defineTool({
			name: "env_vault_set",
			presentCall: (args) => presentEnvCall("env_vault_set", args),
			description: "Store a secret in the host credential vault and reference it by a stable refId. The vault value never enters plugin state; only the refId is planned. Writing an existing ref rotates the secret in place.",
			parameters: {
				scope: scopeParam,
				key: {
					type: "string",
					description: "Variable name.",
					required: true
				},
				value: {
					type: "string",
					description: "Secret value to store.",
					required: true
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				let ref = vaultRef(args.scope, args.key);
				try {
					const raw = await core.rawEntries(args.scope);
					const existing = Object.values(raw).find((row) => keyId(row.key) === keyId(args.key));
					if (existing?.kind === "ref" && existing.value) ref = existing.value;
				} catch {}
				const plan = await core.planSet(args.scope, args.key, ref, {
					actor: "tool:env_vault_set",
					kind: "ref"
				});
				const previous = await previousVaultValue(ctx, ref);
				await storeVaultForPlan(ctx, core, plan.id, ref, args.value);
				return asJson({
					ref,
					rotated: previous !== void 0,
					...await applyVaultPlan(ctx, core, plan.id, args.scope, args.key, ref, "tool:env_vault_set", options, previous)
				});
			}
		}),
		defineTool({
			name: "env_vault_import",
			presentCall: (args) => presentEnvCall("env_vault_import", args),
			description: "Move a plaintext secret variable into the host credential vault and replace it in place with a ref entry. Already referenced entries are left untouched.",
			parameters: {
				scope: scopeParam,
				key: {
					type: "string",
					description: "Variable name.",
					required: true
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const raw = await core.rawEntries(args.scope);
				const entry = Object.values(raw).find((row) => keyId(row.key) === keyId(args.key));
				if (!entry) throw new EnvError(ErrorCode.valueInvalid, `not found: ${args.key}`);
				if (entry.kind === "ref") return asJson({
					key: entry.key,
					ref: entry.value,
					changed: false
				});
				const ref = vaultRef(args.scope, entry.key);
				const plan = await core.planSet(args.scope, entry.key, ref, {
					actor: "tool:env_vault_import",
					kind: "ref"
				});
				const previous = await previousVaultValue(ctx, ref);
				await storeVaultForPlan(ctx, core, plan.id, ref, entry.value);
				return asJson({
					ref,
					changed: true,
					...await applyVaultPlan(ctx, core, plan.id, args.scope, entry.key, ref, "tool:env_vault_import", options, previous)
				});
			}
		}),
		defineTool({
			name: "env_vault_remove",
			presentCall: (args) => presentEnvCall("env_vault_remove", args),
			description: "Delete a referenced variable and its stored vault secret.",
			parameters: {
				scope: scopeParam,
				key: {
					type: "string",
					description: "Variable name.",
					required: true
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const raw = await core.rawEntries(args.scope);
				const entry = Object.values(raw).find((row) => keyId(row.key) === keyId(args.key));
				if (!entry) throw new EnvError(ErrorCode.valueInvalid, `not found: ${args.key}`);
				if (entry.kind !== "ref") throw new EnvError(ErrorCode.valueInvalid, `${entry.key} is not a vault reference`);
				if (!credentialsOf(ctx)) throw new EnvError(ErrorCode.secretUnavailable, "the host does not expose ctx.credentials; cannot remove this secret");
				const applied = await applyPlan(ctx, core, (await core.planUnset(args.scope, [entry.key], "tool:env_vault_remove")).id, "tool:env_vault_remove", options);
				try {
					await removeVaultRef(ctx, entry.value);
					return asJson({
						removed: entry.value,
						...applied
					});
				} catch (error) {
					return asJson({
						removed: entry.value,
						warning: `variable removed, but vault cleanup failed: ${messageOf(error)}`,
						...applied
					});
				}
			}
		}),
		defineTool({
			name: "env_vault_list",
			description: "List referenced variables, whether each vault record is configured, and rotation age.",
			parameters: {
				scope: scopeParam,
				reveal: {
					type: "boolean",
					description: "Ask the host for a masked preview."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const refs = (await core.list(args.scope, { limit: 500 })).entries.filter((entry) => entry.kind === "ref");
				const credentials = credentialsOf(ctx);
				const journal = await core.journal({
					scope: args.scope,
					limit: 500
				});
				const maxAgeDays = options.vaultMaxAgeDays ?? 90;
				const rows = await Promise.all(refs.map(async (entry) => {
					const info = credentials?.describe ? await credentials.describe(entry.value).catch(() => void 0) : void 0;
					const rotation = vaultRotation(journal.records, entry.key, maxAgeDays);
					return {
						key: entry.key,
						ref: entry.value,
						configured: info?.configured === true,
						source: info?.source,
						masked: args.reveal === true ? info?.masked : void 0,
						...rotation.rotatedAt ? {
							rotatedAt: rotation.rotatedAt,
							ageDays: rotation.ageDays,
							rotationDue: rotation.rotationDue
						} : {}
					};
				}));
				return asJson({
					scope: args.scope,
					refs: rows,
					count: rows.length,
					rotationDue: rows.filter((row) => row.rotationDue === true).length,
					maxAgeDays
				});
			}
		})
	];
}
// src/env-audit-tools.ts
function envAuditTools(ctx, options) {
	return [
		defineTool({
			name: "env_diagnose",
			description: "Report shadowed keys, case collisions, PATH duplicates, missing paths, runtime PATH version conflicts (C_ver), engine health and recent failure/diagnostic summaries. With fix=true, stage a plan that removes case duplicates and dangling PATH segments.",
			parameters: {
				scope: {
					type: "string",
					description: "Scope to inspect. Omit to check every scope."
				},
				fix: {
					type: "boolean",
					description: "Stage a reversible repair plan for the given scope."
				},
				runtime: {
					type: "boolean",
					description: "Include runtime PATH conflicts from the runtime probe. Defaults to true; set false to keep diagnostics purely scope-local."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const diagnostics = await core.diagnose(args.scope);
				let runtimeView;
				if (args.runtime !== false) {
					const runtime = ctx.envRuntime;
					if (runtime) try {
						const probe = await runtime.pathProbe({
							scope: args.scope ?? "user",
							verify: false
						});
						const conflicts = probe.conflicts.filter((row) => row.code === "C_ver");
						const scope = args.scope ?? "user";
						const extra = conflicts.map((row) => ({
							code: "C_ver",
							severity: "warning",
							scope,
							key: "PATH",
							message: `${row.runtimeId}: ${row.message}`,
							fix: row.autoFixable ? `runtime_use_path ${row.runtimeId} to put the newest copy first` : `review the ${row.runtimeId} segments in runtime_path`
						}));
						diagnostics.push(...extra);
						runtimeView = {
							conflicts: probe.conflicts,
							warnings: probe.warnings
						};
					} catch (error) {
						runtimeView = {
							conflicts: [],
							warnings: [error.message]
						};
					}
				}
				const repair = args.fix && args.scope ? await core.fixIssues(args.scope) : void 0;
				let host;
				try {
					host = typeof core.hostContract === "function" ? core.hostContract() : void 0;
				} catch {
					host = void 0;
				}
				let health;
				let failures;
				let logs;
				try {
					const capability = core;
					health = typeof capability.healthSnapshot === "function" ? capability.healthSnapshot() : void 0;
					failures = typeof capability.recentFailures === "function" ? capability.recentFailures(10) : void 0;
					logs = typeof capability.recentDiagnostics === "function" ? capability.recentDiagnostics(10) : void 0;
				} catch {}
				return asJson({
					diagnostics,
					runtime: runtimeView,
					host,
					health,
					failures,
					logs,
					plan: repair?.plan ? {
						planId: repair.plan.id,
						diff: repair.plan.diff,
						actions: repair.actions
					} : repair ? { actions: repair.actions } : void 0
				});
			}
		}),
		defineTool({
			name: "env_journal",
			description: "List recent audit records with the keys and masked diff of each committed change. Use offset to page older records; export writes the complete filtered trail.",
			parameters: {
				scope: {
					type: "string",
					description: "Only records of this scope."
				},
				op: {
					type: "string",
					description: "Filter by operation: apply, rollback, external, reveal."
				},
				limit: {
					type: "integer",
					description: "Maximum rows per page, default 50, max 500."
				},
				offset: {
					type: "integer",
					description: "Skip this many newest matching records, default 0."
				},
				format: {
					type: "string",
					description: "json (default) or csv."
				},
				export: {
					type: "boolean",
					description: "Write the complete filtered audit trail to a JSON or CSV file in the data directory; offset is ignored for exports."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const journal = await core.journal({
					scope: args.scope,
					op: args.op,
					limit: args.limit,
					offset: args.offset,
					all: args.export === true
				});
				const format = args.format === "csv" ? "csv" : "json";
				if (args.export !== true) return asJson(format === "csv" ? {
					...journal,
					format,
					csv: journalCsv(journal.records)
				} : {
					...journal,
					format
				});
				const dir = join(core.config.dataDir ?? defaultDataDir(), "audit");
				await mkdir(dir, { recursive: true });
				const extension = format === "csv" ? "csv" : "json";
				const file = join(dir, `audit-${(args.scope ?? "all").replace(/[^a-z0-9_-]/gi, "_")}-${Date.now()}.${extension}`);
				const content = format === "csv" ? journalCsv(journal.records) : JSON.stringify({
					exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
					scope: args.scope ?? "all",
					summary: journal.summary,
					records: journal.records
				}, null, 2);
				await writeFile(file, content, { mode: 384 });
				return asJson({
					...journal,
					format,
					path: file
				});
			}
		}),
		defineTool({
			name: "env_export",
			presentCall: (args) => presentEnvCall("env_export", args),
			description: "Export a resolved scope as json, dotenv or yaml. Secrets are masked unless explicitly included.",
			parameters: {
				scope: scopeParam,
				format: {
					type: "string",
					description: "json (default), dotenv or yaml."
				},
				includeSecrets: {
					type: "boolean",
					description: "Write secret values in clear text."
				},
				confirmReveal: {
					type: "boolean",
					description: "Second confirmation for clear-text secrets, used when the host has no approval service."
				},
				inline: {
					type: "boolean",
					description: "Return the document text instead of writing only to disk."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args, exec) {
				const core = coreOf(ctx);
				const format = args.format ?? "json";
				if (![
					"json",
					"dotenv",
					"yaml"
				].includes(format)) throw new EnvError(ErrorCode.valueInvalid, `unsupported export format: ${args.format}`);
				const wantsSecrets = args.includeSecrets === true;
				const approved = wantsSecrets && await approveReveal(ctx, exec, {
					revealRequiresApproval: options.revealRequiresApproval,
					confirmReveal: args.confirmReveal
				}, "env_export", `export secrets from ${args.scope}`);
				const includeSecrets = wantsSecrets && approved;
				const data = await core.export(args.scope, includeSecrets);
				const warnings = [];
				if (wantsSecrets && !approved) warnings.push("secret export was not approved; values stay masked. Approve the prompt or pass confirmReveal.");
				if (includeSecrets) {
					for (const [key, ref] of Object.entries(data.refs)) {
						const resolved = await resolveVaultRef(ctx, ref);
						if (resolved) data.values[key] = resolved.value;
						else {
							data.values[key] = `@${ref}`;
							warnings.push(`${key}: vault reference ${ref} is not configured`);
						}
					}
					warnings.push(...await auditReveal(core, args.scope, data.secretKeys, "tool:env_export"));
				}
				const text = formatEnvExport(data.values, format);
				const inline = args.inline === true;
				let file;
				if (!inline) {
					const dir = join(core.config.dataDir ?? defaultDataDir(), "exports");
					await mkdir(dir, { recursive: true });
					const extension = format === "json" ? "json" : format === "yaml" ? "yaml" : "env";
					file = join(dir, `${args.scope.replace(/[^a-z0-9_-]/gi, "_")}-${Date.now()}.${extension}`);
					await writeFile(file, text, { mode: 384 });
				}
				return asJson({
					...file ? { path: file } : {},
					format,
					scopes: data.scopes,
					redacted: data.redacted,
					...wantsSecrets ? { approved } : {},
					keys: Object.keys(data.values).length,
					...warnings.length > 0 ? { warnings } : {},
					...inline ? { content: text } : {}
				});
			}
		}),
		defineTool({
			name: "env_bundle",
			presentCall: (args) => presentEnvCall("env_bundle", args),
			description: "Apply one atomic change bundle: every key lands in a single plan/revision. Use strategy=mask for tombstones; returns a plan when dryRun is true.",
			parameters: {
				scope: scopeParam,
				changes: {
					type: "array",
					description: "Bundle rows: {key,value?,kind?,strategy?,priority?}.",
					required: true,
					items: {
						type: "object",
						additionalProperties: true,
						properties: {
							key: {
								type: "string",
								required: true
							},
							value: { type: "string" },
							kind: {
								type: "string",
								description: "string, path, secret or ref."
							},
							strategy: {
								type: "string",
								description: "replace, prepend, append or mask."
							},
							priority: { type: "integer" }
						}
					}
				},
				dryRun: dryRunParam
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const ops = parseBundleChanges(args.changes).map((row) => {
					const key = row.key;
					if (row.strategy === "mask") return {
						op: "set",
						entry: createEntry(key, "", {
							kind: row.kind,
							strategy: "mask",
							priority: row.priority,
							actor: "tool:env_bundle"
						})
					};
					return {
						op: "set",
						entry: createEntry(key, row.value ?? "", {
							kind: row.kind,
							strategy: row.strategy,
							priority: row.priority,
							actor: "tool:env_bundle"
						})
					};
				});
				const plan = await core.planOps(args.scope, ops, "tool:env_bundle");
				if (args.dryRun ?? options.dryRunByDefault) return asJson({
					planId: plan.id,
					scope: plan.scope,
					baseRevision: plan.baseRevision,
					diff: plan.diff,
					expiresAt: plan.expiresAt
				});
				return asJson(await applyPlan(ctx, core, plan.id, "tool:env_bundle", options));
			}
		})
	];
}
// src/tool-env-get.ts
function envGetTool(ctx, options) {
	return defineTool({
		name: "env_get",
		description: "Read one resolved environment value with its provenance chain and one row per layer showing value, strategy, priority and whether it wins, is shadowed, composes PATH or is masked. A clear-text secret reveal is recorded in the audit journal by key name.",
		parameters: {
			key: {
				type: "string",
				description: "Variable name.",
				required: true
			},
			scope: readScopeParam,
			reveal: {
				type: "boolean",
				description: "Show a secret value in clear text."
			},
			confirmReveal: {
				type: "boolean",
				description: "Second confirmation required when the plugin protects secret reveal."
			}
		},
		output: {
			schema: OUT,
			render: renderJson
		},
		async execute(args, exec) {
			const core = coreOf(ctx);
			const scope = args.scope ?? options.defaultScope;
			const wantsReveal = args.reveal === true;
			const approved = wantsReveal && await approveReveal(ctx, exec, {
				revealRequiresApproval: options.revealRequiresApproval,
				confirmReveal: args.confirmReveal
			}, "env_get", `reveal ${args.key}`);
			if (wantsReveal && !approved) return asJson({
				...await core.get(args.key, scope, { reveal: false }),
				hint: "Secret reveal was not approved. Use the approval prompt or confirmReveal."
			});
			const value = await core.get(args.key, scope, { reveal: wantsReveal });
			const revealed = wantsReveal && value.masked === false;
			if (value.kind === "ref" && wantsReveal) {
				const ref = value.value;
				if (!ref) return asJson({
					...value,
					secret: true,
					masked: true
				});
				const resolved = await resolveVaultRef(ctx, ref);
				if (!resolved) return asJson({
					...value,
					value: void 0,
					secret: true,
					masked: true,
					ref,
					warning: `vault reference ${ref} is not configured`
				});
				const warnings = await auditReveal(core, scope, [args.key], "tool:env_get");
				return asJson({
					...value,
					value: resolved.value,
					secret: true,
					masked: false,
					ref,
					source: resolved.source,
					...warnings.length > 0 ? { warnings } : {}
				});
			}
			const warnings = revealed ? await auditReveal(core, scope, [args.key], "tool:env_get") : [];
			return asJson(warnings.length > 0 ? {
				...value,
				warnings
			} : value);
		}
	});
}
// src/tool-env-list.ts
function envListTool(ctx, options) {
	return defineTool({
		name: "env_list",
		description: "List entries owned by one environment scope, with secrets masked by default. Revealed clear-text secrets are recorded in the audit journal by key name.",
		parameters: {
			scope: readScopeParam,
			prefix: {
				type: "string",
				description: "Only keys that start with this prefix."
			},
			limit: {
				type: "integer",
				description: "Maximum rows to return, default 200."
			},
			reveal: {
				type: "boolean",
				description: "Show secret values in clear text."
			},
			confirmReveal: {
				type: "boolean",
				description: "Second confirmation required when the plugin protects secret reveal."
			}
		},
		output: {
			schema: OUT,
			render: renderJson
		},
		async execute(args, exec) {
			const core = coreOf(ctx);
			const scope = args.scope ?? options.defaultScope;
			const approved = args.reveal !== true || await approveReveal(ctx, exec, {
				revealRequiresApproval: options.revealRequiresApproval,
				confirmReveal: args.confirmReveal
			}, "env_list", `reveal secrets in ${scope}`);
			const revealed = args.reveal === true && approved;
			const data = await core.list(scope, {
				prefix: args.prefix,
				limit: args.limit,
				reveal: revealed
			});
			const warnings = revealed ? await auditReveal(core, scope, revealedSecretKeys(data.entries), "tool:env_list") : [];
			return asJson(warnings.length > 0 ? {
				...data,
				warnings
			} : data);
		}
	});
}
// src/tool-env-os.ts
function envOsTool(ctx, options) {
	return defineTool({
		name: "env_os",
		description: "Read the operating-system environment domains (process, user, sys, volatile, shell) without writing, compare them with one plugin scope, and stage a plan that imports selected OS values. The safety action reports the write guard's protected keys and a values-free PATH risk scan; extraUserDirs adds caller-supplied user-writable roots for that scan. The snapshots action lists retained encrypted pre-write OS snapshots (values-free metadata); restore previews or applies one snapshot back through the guard, scope lock and a pre-restore snapshot; pass dryRun=true to preview the set/unset keys without writing. Volatile and shell domains are read-only; import writes through the normal plan/apply path.",
		parameters: {
			action: {
				type: "string",
				description: "read (default) compares domains with a scope; import stages a plan; safety reports the write guard and PATH risk; snapshots lists retained OS snapshots; restore previews or applies one snapshot revision back to the OS (dryRun=true previews)."
			},
			scope: {
				type: "string",
				description: "Plugin scope to compare or import into; default user. For snapshots: omit for all, or user/sys. For restore: the OS scope (user or sys), default user."
			},
			domains: {
				type: "array",
				items: { type: "string" },
				description: "Domains to read: process, user, sys, volatile, shell. Defaults follow the host capabilities: user+sys+volatile+shell on Windows, user+shell elsewhere."
			},
			refresh: {
				type: "boolean",
				description: "Read the OS now instead of reusing the 30-second inventory cache. Best effort on hosts that expose only domains()."
			},
			keys: {
				type: "array",
				items: { type: "string" },
				description: "Keys to import. Defaults to keys that exist only in the OS."
			},
			secret: {
				type: "boolean",
				description: "Mark every imported value as a secret. Required when a key looks sensitive."
			},
			reveal: {
				type: "boolean",
				description: "Show values that are masked by default."
			},
			confirmReveal: {
				type: "boolean",
				description: "Second confirmation required when the plugin protects secret reveal."
			},
			dryRun: dryRunParam,
			revision: {
				type: "number",
				description: "Positive snapshot revision for the restore action (see action=snapshots). Required by restore."
			},
			extraUserDirs: {
				type: "array",
				items: { type: "string" },
				description: "Additional user-writable roots checked by action=safety (combined with configured roots and environment roots)."
			}
		},
		output: {
			schema: OUT,
			render: renderJson
		},
		async execute(args, exec) {
			const core = coreOf(ctx);
			const action = args.action ?? "read";
			if (action !== "read" && action !== "import" && action !== "safety" && action !== "snapshots" && action !== "restore") throw new EnvError(ErrorCode.valueInvalid, `unknown action ${JSON.stringify(String(action))}; use read, import, safety, snapshots, or restore`);
			if (action === "safety") {
				const system = systemOf(ctx);
				if (!system?.safetyReport) throw new EnvError(ErrorCode.providerFailed, "the host does not expose the environment write guard");
				const rawUserDirs = args.extraUserDirs;
				if (rawUserDirs !== void 0) {
					if (!Array.isArray(rawUserDirs) || !rawUserDirs.every((item) => typeof item === "string")) throw new EnvError(ErrorCode.valueInvalid, "extraUserDirs must be an array of strings");
					return asJson(await system.safetyReport({ extraUserDirs: rawUserDirs }));
				}
				return asJson(await system.safetyReport());
			}
			if (action === "snapshots") {
				const system = systemOf(ctx);
				if (!system?.osSnapshots) throw new EnvError(ErrorCode.providerFailed, "the host does not expose OS snapshot storage");
				const rawScope = args.scope;
				if (rawScope !== void 0 && rawScope !== "user" && rawScope !== "sys") throw new EnvError(ErrorCode.valueInvalid, `snapshots supports only the user or sys OS scope, got ${JSON.stringify(String(rawScope))}`);
				return asJson({ snapshots: await system.osSnapshots(rawScope) });
			}
			if (action === "restore") {
				const system = systemOf(ctx);
				if (!system?.restoreOsSnapshot) throw new EnvError(ErrorCode.providerFailed, "the host does not expose OS snapshot restore");
				const rawScope = args.scope ?? "user";
				if (rawScope !== "user" && rawScope !== "sys") throw new EnvError(ErrorCode.valueInvalid, `restore supports only the user or sys OS scope, got ${JSON.stringify(String(rawScope))}`);
				const revision = args.revision;
				if (typeof revision !== "number" || !Number.isInteger(revision) || revision <= 0) throw new EnvError(ErrorCode.valueInvalid, "restore requires a positive integer revision from action=snapshots");
				return asJson(args.dryRun === true ? await system.restoreOsSnapshot(rawScope, revision, { dryRun: true }) : await system.restoreOsSnapshot(rawScope, revision));
			}
			const wantsReveal = args.reveal === true;
			const approved = wantsReveal && await approveReveal(ctx, exec, {
				revealRequiresApproval: options.revealRequiresApproval,
				confirmReveal: args.confirmReveal
			}, "env_os", "reveal operating-system environment values");
			const requested = normalizeOsDomains(args.domains, defaultOsDomains(ctx));
			if (!requested.ok) throw new EnvError(ErrorCode.valueInvalid, requested.message);
			const scope = args.scope ?? "user";
			const read = await readDomainRows(ctx, requested.domains, { force: args.refresh === true });
			if (!read) throw new EnvError(ErrorCode.providerFailed, "the host does not expose an environment-domain reader");
			const windows = read.platform === "win32";
			const merged = mergeDomains(read.rows, windows);
			const entries = await core.rawEntries(scope);
			const diff = diffScopeWithOs(entries, merged, { windows });
			if (action === "import") {
				const selected = args.keys?.length ? args.keys.map((key) => validateKey(key)) : diff.rows.filter((row) => row.status === "os-only").map((row) => row.key);
				if (selected.length === 0) throw new EnvError(ErrorCode.valueInvalid, "nothing to import: pass keys, or the OS holds keys absent from the scope");
				const values = {};
				const skipped = [];
				const existing = new Map(Object.keys(entries).map((key) => [key.toLowerCase(), key]));
				const seen = /* @__PURE__ */ new Map();
				const unresolved = read.rows.flatMap((row) => row.available ? row.unresolved ?? [] : []);
				for (const key of selected) {
					const lower = key.toLowerCase();
					const conflict = importCaseConflict(windows, key, seen.get(lower), existing.get(lower));
					if (conflict) {
						skipped.push(conflict);
						continue;
					}
					seen.set(lower, key);
					const value = findOsValue(merged, key, windows);
					if (value === void 0) {
						skipped.push(`${key}: 系统域没有该变量`);
						continue;
					}
					if (hasControlChars(value)) {
						skipped.push(`${key}: 值包含控制字符，不能写入单行环境`);
						continue;
					}
					if (osValueUnresolved(unresolved, key, windows)) {
						skipped.push(`${key}: 值仍是 shell 表达式，未展开前不能导入`);
						continue;
					}
					values[key] = value;
				}
				const keys = Object.keys(values);
				if (keys.length === 0) throw new EnvError(ErrorCode.valueInvalid, `no importable values (${skipped.join("; ")})`);
				const sensitive = keys.filter((key) => isSecretName(key));
				if (sensitive.length > 0 && args.secret !== true) throw new EnvError(ErrorCode.valueInvalid, `keys look sensitive (${sensitive.join(", ")}); pass secret=true to store them masked`);
				const imported = await core.importEnv(scope, toDotenv(values), {
					kind: args.secret === true ? "secret" : void 0,
					actor: "tool:env_os"
				});
				const planRow = {
					planId: imported.plan.id,
					scope: imported.plan.scope,
					baseRevision: imported.plan.baseRevision,
					diff: imported.plan.diff,
					expiresAt: imported.plan.expiresAt,
					count: imported.count,
					keys: imported.keys,
					skipped
				};
				if (args.dryRun ?? options.dryRunByDefault) return asJson(planRow);
				return asJson(await applyPlan(ctx, core, imported.plan.id, "tool:env_os", options));
			}
			const showValues = wantsReveal && approved;
			const rows = diff.rows.map((row) => {
				const pluginMasked = !showValues && (row.pluginKind === "secret" || row.pluginKind === "ref");
				const osMasked = !showValues && isSecretName(row.key);
				const sources = read.rows.filter((domain) => domain.available && Object.keys(domain.values).some((name) => keyId(name, windows) === keyId(row.key, windows))).map((domain) => domain.id);
				return {
					key: row.key,
					status: row.status,
					plugin: row.pluginValue === void 0 ? void 0 : {
						value: pluginMasked ? "****" : row.pluginValue,
						masked: pluginMasked,
						kind: row.pluginKind,
						strategy: row.pluginStrategy
					},
					os: row.osValue === void 0 ? void 0 : {
						value: osMasked ? "****" : row.osValue,
						masked: osMasked,
						domains: sources
					}
				};
			});
			const auditKeys = [];
			for (const row of rows) {
				const secretPlugin = row.plugin !== void 0 && row.plugin.masked === false && (row.plugin.kind === "secret" || row.plugin.kind === "ref");
				const secretOs = row.os !== void 0 && row.os.masked === false && isSecretName(row.key);
				if (secretPlugin || secretOs) auditKeys.push(row.key);
			}
			const warnings = showValues ? await auditReveal(core, scope, auditKeys, "tool:env_os") : [];
			return asJson({
				platform: read.platform,
				scope,
				domains: read.rows.map((domain) => ({
					id: domain.id,
					available: domain.available,
					reason: domain.reason,
					writable: domain.writable,
					count: Object.keys(domain.values).length,
					source: domain.source,
					unresolved: domain.unresolved?.length ?? 0
				})),
				rows,
				summary: diff.summary,
				osDuplicates: diff.osDuplicates,
				reveal: showValues,
				...read.scan ? { scan: read.scan } : {},
				...warnings.length > 0 ? { warnings } : {},
				hint: wantsReveal && !approved ? "Reveal was not approved; values stay masked." : "Import os-only keys with action=import, or pass keys explicitly."
			});
		}
	});
}
// src/tool-env-terminal.ts
function envTerminalTool(ctx, options, shellEnv) {
	return defineTool({
		name: "env_terminal",
		description: "Inspect and configure the host terminal integration. action=read (default) returns detected local shells, startup-file metadata (never variable values), sampling state, the managed DSH_* runtime-home contributor, why PATH cannot be injected, and read-only launch environment provenance (source layer and file path for DSH_HOME, PATH and DSH_ENV_*_BIN; values are never returned). action=sample runs one fixed shell sample only when sampling is enabled and returns counts only. action=configure toggles samplingEnabled, samplingMode or shellEnvContribution through host settings when available.",
		parameters: {
			action: {
				type: "string",
				description: "read (default), sample, or configure."
			},
			samplingEnabled: {
				type: "boolean",
				description: "configure: enable or disable fixed-command shell sampling."
			},
			samplingMode: {
				type: "string",
				description: "configure: clean (skip rc files) or login (run login startup files)."
			},
			shellEnvContribution: {
				type: "boolean",
				description: "configure: expose managed runtime homes to model shells as DSH_* facts."
			}
		},
		output: {
			schema: OUT,
			render: renderJson
		},
		async execute(args) {
			const action = args.action ?? "read";
			if (action !== "read" && action !== "sample" && action !== "configure") throw new EnvError(ErrorCode.valueInvalid, `unknown action ${JSON.stringify(String(action))}; use read, sample or configure`);
			const system = systemOf(ctx);
			if (action === "configure") {
				const wantsSampling = typeof args.samplingEnabled === "boolean" || args.samplingMode !== void 0;
				const wantsContribution = typeof args.shellEnvContribution === "boolean";
				if (!wantsSampling && !wantsContribution) throw new EnvError(ErrorCode.valueInvalid, "configure needs shellEnvContribution, samplingEnabled or samplingMode");
				if (args.samplingMode !== void 0 && args.samplingMode !== "clean" && args.samplingMode !== "login") throw new EnvError(ErrorCode.valueInvalid, `unknown samplingMode ${JSON.stringify(String(args.samplingMode))}; use clean or login`);
				const results = [];
				if (wantsSampling) {
					if (!system?.configureSampling) results.push({
						field: "sampling",
						updated: false,
						reason: "host_service_unavailable"
					});
					else {
						const row = await system.configureSampling({
							...typeof args.samplingEnabled === "boolean" ? { enabled: args.samplingEnabled } : {},
							...args.samplingMode === "clean" || args.samplingMode === "login" ? { mode: args.samplingMode } : {}
						});
						results.push({
							field: "sampling",
							updated: row.updated,
							...row.namespace !== void 0 ? { namespace: row.namespace } : {},
							...row.reason !== void 0 ? { reason: row.reason } : {},
							...row.message !== void 0 ? { message: row.message } : {},
							...row.conflict !== void 0 ? { conflict: row.conflict } : {}
						});
					}
				}
				if (wantsContribution) {
					if (!shellEnv) results.push({
						field: "shellEnvContribution",
						updated: false,
						reason: "host_service_unavailable"
					});
					else {
						const row = await configureShellEnvContribution(ctx, args.shellEnvContribution === true);
						results.push({
							field: "shellEnvContribution",
							updated: row.updated,
							...row.namespace !== void 0 ? { namespace: row.namespace } : {},
							...row.reason !== void 0 ? { reason: row.reason } : {},
							...row.message !== void 0 ? { message: row.message } : {},
							...row.conflict !== void 0 ? { conflict: row.conflict } : {}
						});
						await shellEnv.refresh();
					}
				}
				return asJson({
					action: "configure",
					updated: results.some((row) => row.updated),
					results,
					sampling: (system?.terminalInfo ? await system.terminalInfo() : fallbackTerminalReport(system)).sampling,
					shellEnv: shellEnv?.report() ?? shellEnvUnavailableReport(options.shellEnvContribution !== false)
				});
			}
			if (action === "sample") {
				if (!system?.sampleTerminal) throw new EnvError(ErrorCode.providerFailed, "the host does not expose terminal sampling");
				const summary = await system.sampleTerminal();
				return asJson({
					action: "sample",
					...summary,
					hint: summary.sampled ? "Raw sampled values are not returned; only counts and PATH segment metadata leave the operation." : "Shell sampling is disabled; enable samplingEnabled with action=configure first."
				});
			}
			if (shellEnv) await shellEnv.refresh();
			return asJson({
				action: "read",
				terminal: system?.terminalInfo ? await system.terminalInfo() : fallbackTerminalReport(system),
				hostShell: {
					shellEnv: shellEnv?.report() ?? shellEnvUnavailableReport(options.shellEnvContribution !== false),
					pathInjection: PATH_INJECTION_BOUNDARY,
					launchEnvironment: describeLaunchEnvironment(ctx, [
						"DSH_HOME",
						"PATH",
						...ADAPTER_COMMAND_ENV_KEYS
					])
				}
			});
		}
	});
}
// src/env-core-tools.ts
function envCoreTools(ctx, options, shellEnv) {
	return [
		envListTool(ctx, options),
		envGetTool(ctx, options),
		envOsTool(ctx, options),
		envTerminalTool(ctx, options, shellEnv)
	];
}
// src/env-mutation-tools.ts
function envMutationTools(ctx, options) {
	return [
		defineTool({
			name: "env_set",
			presentCall: (args) => presentEnvCall("env_set", args),
			description: "Set one environment variable. Returns a plan by default; apply it with env_apply. strategy=mask hides every weaker definition of the key.",
			parameters: {
				scope: scopeParam,
				key: {
					type: "string",
					description: "Variable name.",
					required: true
				},
				value: {
					type: "string",
					description: "Variable value. Leave empty when strategy is mask.",
					required: true
				},
				strategy: {
					type: "string",
					description: "replace, prepend, append or mask. prepend/append apply to PATH; mask hides lower layers."
				},
				priority: {
					type: "integer",
					description: "Higher priority wins inside one scope."
				},
				secret: {
					type: "boolean",
					description: "Mark the value as a secret."
				},
				dryRun: dryRunParam
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const windows = process.platform === "win32";
				const scopeKind = args.scope.split(":", 1)[0];
				let strategy = args.strategy;
				let value = args.value;
				if (isPathKey(args.key, windows) && (scopeKind === "user" || scopeKind === "sys") && await syncEnabled(ctx, args.scope, options)) {
					const system = systemOf(ctx);
					if (system) {
						const requested = strategy ?? "replace";
						if (requested === "mask") throw new EnvError(ErrorCode.strategyInvalid, "PATH cannot be masked in an OS-synced scope; use replace, prepend, or append");
						if (requested === "prepend" || requested === "append") {
							const osWindows = ((system.capabilities?.())?.platform ?? process.platform) === "win32";
							const values = await system.read(scopeKind);
							const merged = mergeScopePath({
								current: findOsValue(values, args.key, osWindows),
								value: args.value,
								strategy: requested,
								windows: osWindows
							});
							if (merged.value === void 0) throw new EnvError(ErrorCode.valueInvalid, merged.warning ?? "PATH value is empty");
							value = merged.value;
							strategy = "replace";
						} else strategy = "replace";
					}
				}
				const setOptions = {
					strategy,
					priority: args.priority,
					kind: args.secret === true ? "secret" : void 0,
					actor: "tool:env_set"
				};
				const plan = await core.planSet(args.scope, args.key, value, setOptions);
				if (args.dryRun ?? options.dryRunByDefault) return asJson({
					planId: plan.id,
					scope: plan.scope,
					baseRevision: plan.baseRevision,
					diff: plan.diff,
					expiresAt: plan.expiresAt
				});
				return asJson(await applyPlan(ctx, core, plan.id, "tool:env_set", options));
			}
		}),
		defineTool({
			name: "env_import",
			presentCall: (args) => presentEnvCall("env_import", args),
			description: "Parse a .env document and stage every KEY=VALUE record as one plan. Supports comments, export prefixes and quoted values; values are never executed.",
			parameters: {
				scope: scopeParam,
				content: {
					type: "string",
					description: "Raw .env document text.",
					required: true
				},
				secret: {
					type: "boolean",
					description: "Mark every imported value as a secret (masked in output)."
				},
				dryRun: dryRunParam
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const imported = await core.importEnv(args.scope, args.content, {
					kind: args.secret === true ? "secret" : void 0,
					actor: "tool:env_import"
				});
				const dryRun = args.dryRun ?? options.dryRunByDefault;
				const planRow = {
					planId: imported.plan.id,
					scope: imported.plan.scope,
					baseRevision: imported.plan.baseRevision,
					diff: imported.plan.diff,
					expiresAt: imported.plan.expiresAt,
					count: imported.count,
					keys: imported.keys
				};
				if (dryRun) return asJson(planRow);
				return asJson(await applyPlan(ctx, core, imported.plan.id, "tool:env_import", options));
			}
		}),
		defineTool({
			name: "env_unset",
			presentCall: (args) => presentEnvCall("env_unset", args),
			description: "Remove environment variables. Returns a plan by default.",
			parameters: {
				scope: scopeParam,
				keys: {
					type: "array",
					items: { type: "string" },
					description: "Variable names to remove.",
					required: true
				},
				dryRun: dryRunParam
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const plan = await core.planUnset(args.scope, args.keys, "tool:env_unset");
				if (args.dryRun ?? options.dryRunByDefault) return asJson({
					planId: plan.id,
					scope: plan.scope,
					baseRevision: plan.baseRevision,
					diff: plan.diff,
					expiresAt: plan.expiresAt
				});
				return asJson(await applyPlan(ctx, core, plan.id, "tool:env_unset", options));
			}
		}),
		defineTool({
			name: "env_diff",
			description: "Preview the diff of a patch without writing anything. Use null to remove a key.",
			parameters: {
				scope: readScopeParam,
				patch: {
					type: "object",
					additionalProperties: true,
					description: "Map of variable name to new value, or null to remove it.",
					required: true
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const scope = args.scope ?? options.defaultScope;
				const patch = Object.fromEntries(Object.entries(args.patch).map(([key, value]) => [key, value === null ? null : String(value)]));
				const diff = await core.preview(scope, patch);
				return asJson({
					scope,
					diff,
					changed: diff.length
				});
			}
		}),
		defineTool({
			name: "env_apply",
			presentCall: (args) => presentEnvCall("env_apply", args),
			description: "Apply a staged plan by id.",
			parameters: { planId: {
				type: "string",
				description: "Plan id returned by env_set or env_unset.",
				required: true
			} },
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				return asJson(await applyPlan(ctx, coreOf(ctx), args.planId, "tool:env_apply", options));
			}
		}),
		defineTool({
			name: "env_rollback",
			presentCall: (args) => presentEnvCall("env_rollback", args),
			description: "Restore a scope snapshot, or list available snapshots when no ref is given.",
			parameters: {
				snapshotRef: {
					type: "string",
					description: "Snapshot reference. Omit to list snapshots."
				},
				scope: {
					type: "string",
					description: "Filter snapshots by scope when listing."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				if (!args.snapshotRef) return asJson({ snapshots: (await core.snapshots(args.scope)).map((snapshot) => ({
					ref: snapshot.ref,
					scope: snapshot.scope,
					revision: snapshot.revision,
					createdAt: snapshot.createdAt,
					keys: snapshot.keyCount ?? (snapshot.entries ? Object.keys(snapshot.entries).length : 0)
				})) });
				const result = await core.rollback(args.snapshotRef);
				const mirror = await syncEnabled(ctx, result.scope, options) ? await syncScope(ctx, core, result.scope, result.diff.filter((row) => row.action !== "unchanged" && row.action !== "remove").map((row) => row.key), options, result.diff.filter((row) => row.action === "remove").map((row) => row.key), { allowPathShrink: true }) : void 0;
				return asJson(mirror ? {
					...result,
					system: mirror
				} : result);
			}
		})
	];
}
// src/env-tools.ts
/** Build the nineteen env_* tools. */
function envTools(ctx, options, shellEnv) {
	return [
		...envCoreTools(ctx, options, shellEnv),
		...envMutationTools(ctx, options),
		...envAuditTools(ctx, options),
		...projectVaultTools(ctx, options)
	];
}
// src/runtime-tools-common.ts
/** Shared runtime id parameter schema for runtime tools. */
const runtimeIdParam = {
	type: "string",
	description: "Runtime id, for example node, python, go or rust.",
	required: true
};
// src/runtime-tools-install.ts
function runtimeInstallTools(ctx) {
	return [
		defineTool({
			name: "runtime_list",
			description: "List runtime families with the resolved adapter, installed versions and the active version.",
			parameters: { scope: {
				type: "string",
				description: "Also report the active version of this scope."
			} },
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const runtime = runtimeOf(ctx);
				const rows = await runtime.list();
				const scoped = args.scope ? typeof runtime.currentMany === "function" ? await runtime.currentMany(rows.map((row) => row.id), args.scope) : void 0 : void 0;
				return asJson({ runtimes: args.scope ? await Promise.all(rows.map(async (row) => ({
					...row,
					scopeVersion: scoped ? scoped[row.id] : await runtime.current(row.id, args.scope)
				}))) : rows });
			}
		}),
		defineTool({
			name: "runtime_import",
			description: "Preview or apply runtime versions pinned by a project's ecosystem files (.nvmrc, .node-version, .python-version, .ruby-version, mise.toml, .tool-versions, rust-toolchain.toml, global.json, .sdkmanrc, .java-version, package.json Volta/packageManager/engines). Preview is the default and never writes the files or installs anything. Apply only switches runtimes whose exact version is already installed; missing versions are reported for runtime_install.",
			parameters: {
				cwd: {
					type: "string",
					description: "Project directory to scan; defaults to the current directory."
				},
				scope: {
					type: "string",
					description: "Scope to change when apply is true: project (default), session, profile, dshGlobal or user."
				},
				apply: {
					type: "boolean",
					description: "Switch installed pins. Defaults to false (preview only)."
				},
				runtimes: {
					type: "array",
					items: { type: "string" },
					description: "Only apply these runtime ids; omit to apply every installed pin."
				},
				force: {
					type: "boolean",
					description: "Switch even when a runtime is pinned to another version."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const runtime = runtimeOf(ctx);
				const core = coreOf(ctx);
				const cwd = args.cwd?.trim() || process.cwd();
				let scope = args.scope?.trim() || "project";
				if (scope === "project") {
					const project = await core.projectFor(cwd).catch(() => void 0);
					if (project) scope = project.id;
				}
				return asJson(await runtime.applyVersionFiles(cwd, scope, {
					apply: args.apply === true,
					...args.runtimes ? { runtimes: args.runtimes } : {},
					force: args.force === true
				}));
			}
		}),
		defineTool({
			name: "runtime_select",
			description: "Choose which runtime families belong to the user-configured environment. Selection never installs missing versions; an empty list clears the selection.",
			parameters: { runtimeIds: {
				type: "array",
				items: { type: "string" },
				description: "Runtime ids to keep, for example node, python or java.",
				required: true
			} },
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const runtimes = await runtimeOf(ctx).select(args.runtimeIds);
				return asJson({
					selected: runtimes.filter((row) => row.selected).map((row) => row.id),
					runtimes
				});
			}
		}),
		defineTool({
			name: "runtime_versions",
			description: "List installed and remote versions of one runtime.",
			parameters: {
				runtimeId: runtimeIdParam,
				prerelease: {
					type: "boolean",
					description: "Include rc, beta and nightly versions in the remote rows."
				},
				refresh: {
					type: "boolean",
					description: "Bypass the remote index cache and fetch every source again."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const result = await runtimeOf(ctx).versions(args.runtimeId, {
					prerelease: args.prerelease === true,
					...args.refresh === true ? { force: true } : {}
				});
				return asJson({
					runtimeId: args.runtimeId,
					...result
				});
			}
		}),
		defineTool({
			name: "runtime_check_updates",
			description: "Check configured runtimes for newer versions in one batch. Each row reports update, current, available or unavailable without installing anything.",
			parameters: {
				runtimeIds: {
					type: "array",
					items: { type: "string" },
					description: "Only check these runtime ids; omit to check every configured family."
				},
				prerelease: {
					type: "boolean",
					description: "Treat rc, beta and nightly rows as candidates."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				return asJson(await runtimeOf(ctx).checkUpdates({
					runtimeIds: args.runtimeIds,
					prerelease: args.prerelease === true
				}));
			}
		}),
		defineTool({
			name: "runtime_update",
			presentCall: (args) => presentRuntimeCall("runtime_update", args),
			description: "Preview or apply a same-major runtime update. The current version stays installed for rollback; a newer major is reported as major-available instead of being installed. Applying installs the target when needed and switches the scope in one step.",
			parameters: {
				runtimeId: runtimeIdParam,
				scope: {
					type: "string",
					description: "Scope to switch after the update: project, session, profile, dshGlobal or user.",
					required: true
				},
				dryRun: {
					type: "boolean",
					description: "Preview current, target and installed state without installing or switching. Defaults to true; set false to install and switch."
				},
				allowMajor: {
					type: "boolean",
					description: "Allow a newer major version to become the target."
				},
				force: {
					type: "boolean",
					description: "Update even when the runtime is pinned to another version."
				},
				prerelease: {
					type: "boolean",
					description: "Treat rc, beta and nightly rows as candidates."
				},
				sourceId: {
					type: "string",
					description: "Source id used when the target must be installed."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				return asJson(await runtimeOf(ctx).update(args.runtimeId, {
					scope: args.scope,
					apply: args.dryRun === false,
					allowMajor: args.allowMajor === true,
					force: args.force === true,
					prerelease: args.prerelease === true,
					sourceId: args.sourceId
				}));
			}
		}),
		defineTool({
			name: "runtime_install",
			presentCall: (args) => presentRuntimeCall("runtime_install", args),
			description: "Install one runtime version through its adapter: native download, nvm, sdkman, pyenv, gvm or rustup. Native accepts exact versions, major/minor prefixes such as 18.x, comparator ranges such as >=18 <20, caret/tilde ranges, and lts/latest/stable.",
			parameters: {
				runtimeId: runtimeIdParam,
				version: {
					type: "string",
					description: "Exact version, prefix (18.x), comparator/caret/tilde range (>=18 <20), or lts/latest/stable.",
					required: true
				},
				sourceId: {
					type: "string",
					description: "Source id; defaults to the first configured source."
				},
				background: {
					type: "boolean",
					description: "Start a pollable background job instead of waiting for the install."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const runtime = runtimeOf(ctx);
				if (args.background === true) {
					const jobId = runtime.installBackground(args.runtimeId, args.version, args.sourceId);
					return asJson({
						runtimeId: args.runtimeId,
						version: args.version,
						jobId,
						status: "running"
					});
				}
				return asJson(await runtime.install(args.runtimeId, args.version, args.sourceId));
			}
		}),
		defineTool({
			name: "runtime_remove",
			description: "Delete one installed runtime version through its adapter. The active version is protected.",
			parameters: {
				runtimeId: runtimeIdParam,
				version: {
					type: "string",
					description: "Exact installed version.",
					required: true
				},
				allowExternal: {
					type: "boolean",
					description: "Also delete a copy under installRoots. External versions stay read-only unless this flag is set explicitly."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				await runtimeOf(ctx).remove(args.runtimeId, args.version, { allowExternal: args.allowExternal === true });
				return asJson({
					runtimeId: args.runtimeId,
					version: args.version,
					removed: true
				});
			}
		}),
		defineTool({
			name: "runtime_use",
			presentCall: (args) => presentRuntimeCall("runtime_use", args),
			description: "Point a scope at an installed version by rewriting PATH and the runtime home variable. project, session, profile, dshGlobal and user scopes never require administrator rights; user writes the current-user environment (HKCU on Windows and user shell profiles on POSIX).",
			parameters: {
				runtimeId: runtimeIdParam,
				version: {
					type: "string",
					description: "Exact installed version.",
					required: true
				},
				scope: {
					type: "string",
					description: "Scope to change: project, session, profile, dshGlobal or user (none requires administrator rights).",
					required: true
				},
				force: {
					type: "boolean",
					description: "Switch even when the runtime is pinned to another version."
				},
				dryRun: {
					type: "boolean",
					description: "Preview the PATH/home change as a plan without writing it. Defaults to true; apply the returned planId with env_apply to switch for real."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				return asJson(await runtimeOf(ctx).use(args.runtimeId, args.version, args.scope, {
					force: args.force === true,
					dryRun: args.dryRun !== false
				}));
			}
		})
	];
}
// src/runtime-tools-path.ts
function runtimePathTools(ctx) {
	return [
		defineTool({
			name: "runtime_path_config",
			description: "Inspect or change the manual PATH probe selection: which environment scopes to scan (process, user, sys) plus directories the user picked by hand.",
			parameters: {
				action: {
					type: "string",
					description: "show (default), or a write through sources, roots, addRoot, removeRoot."
				},
				sources: {
					type: "array",
					items: { type: "string" },
					description: "Scopes to scan, in order: process, user, sys."
				},
				roots: {
					type: "array",
					items: { type: "string" },
					description: "Replace the manual directory list with these paths."
				},
				addRoot: {
					type: "string",
					description: "Add one existing directory to the manual list."
				},
				removeRoot: {
					type: "string",
					description: "Remove one directory from the manual list."
				},
				verify: {
					type: "boolean",
					description: "Run each binary to read its version during probes. Defaults to true."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const runtime = runtimeOf(ctx);
				return asJson({ settings: args.action === "set" || args.action === "addRoot" || args.action === "removeRoot" || args.sources !== void 0 || args.roots !== void 0 || args.addRoot !== void 0 || args.removeRoot !== void 0 || args.verify !== void 0 ? await runtime.setPathSettings({
					sources: args.sources,
					roots: args.roots,
					verify: args.verify,
					addRoot: args.addRoot,
					removeRoot: args.removeRoot
				}) : await runtime.pathSettings() });
			}
		}),
		defineTool({
			name: "runtime_path_probe",
			description: "Probe PATH segments of the selected scopes and manual directories without writing anything: report runtime hits with per-directory versions, shadowed copies, missing directories and multi-version conflicts.",
			parameters: {
				sources: {
					type: "array",
					items: { type: "string" },
					description: "Scopes to read: process, user, sys. Defaults to the saved selection."
				},
				roots: {
					type: "array",
					items: { type: "string" },
					description: "Probe these directories instead of the saved manual list."
				},
				runtimeIds: {
					type: "array",
					items: { type: "string" },
					description: "Only look for these runtimes; defaults to every configured family."
				},
				verify: {
					type: "boolean",
					description: "Run each binary to read its version; defaults to the saved setting."
				},
				scope: {
					type: "string",
					description: "Scope whose ledger marks plugin-owned segments, defaults to user."
				},
				timeoutMs: {
					type: "integer",
					description: "Per-binary probe timeout in milliseconds."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const runtime = runtimeOf(ctx);
				return asJson({
					settings: await runtime.pathSettings(),
					...await runtime.pathProbe({
						sources: args.sources,
						roots: args.roots,
						runtimeIds: args.runtimeIds,
						verify: args.verify,
						scope: args.scope,
						timeoutMs: args.timeoutMs
					})
				});
			}
		}),
		defineTool({
			name: "runtime_scan",
			description: "Recognise every version of one runtime across the install root, manual directories and PATH; mark the PATH winner and compare the folder version with the reported version.",
			parameters: {
				runtimeId: runtimeIdParam,
				verify: {
					type: "boolean",
					description: "Execute each version to confirm the reported version."
				},
				sources: {
					type: "array",
					items: { type: "string" },
					description: "PATH scopes to include: process, user, sys."
				},
				includePath: {
					type: "boolean",
					description: "Include PATH hits; defaults to true."
				},
				scope: {
					type: "string",
					description: "Scope whose ledger marks the active row, defaults to user."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				return asJson(await runtimeOf(ctx).scanVersions(args.runtimeId, {
					verify: args.verify,
					sources: args.sources,
					includePath: args.includePath,
					scope: args.scope
				}));
			}
		}),
		defineTool({
			name: "runtime_use_path",
			presentCall: (args) => presentRuntimeCall("runtime_use_path", args),
			description: "Make a directory that PATH or a manual probe found the active version: prepend it to PATH, write the home variable, read back the result and roll back on mismatch. Use dryRun=true to preview the plan without touching PATH.",
			parameters: {
				runtimeId: runtimeIdParam,
				dir: {
					type: "string",
					description: "Directory holding the executable, for example .../v24.11.0 or .../jdk/bin.",
					required: true
				},
				scope: {
					type: "string",
					description: "Scope to change: project, session, profile, dshGlobal, user or sys.",
					required: true
				},
				home: {
					type: "string",
					description: "Home variable value; defaults to the parent of a bin directory."
				},
				force: {
					type: "boolean",
					description: "Switch even when the runtime is pinned to another version."
				},
				verify: {
					type: "boolean",
					description: "Run the binary after switching; defaults to true."
				},
				dryRun: {
					type: "boolean",
					description: "Preview the PATH/home change as a plan without writing it. Defaults to false; apply the returned planId with env_apply to switch for real."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				return asJson(await runtimeOf(ctx).usePath(args.runtimeId, args.dir, args.scope, {
					home: args.home,
					force: args.force === true,
					verify: args.verify,
					dryRun: args.dryRun === true
				}));
			}
		}),
		defineTool({
			name: "runtime_lock",
			description: "Pin a runtime to one installed version. Omit version to unlock; locked runtimes reject removal and silent switching.",
			parameters: {
				runtimeId: runtimeIdParam,
				version: {
					type: "string",
					description: "Installed version to pin. Omit to unlock."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				return asJson(await runtimeOf(ctx).lockVersion(args.runtimeId, args.version?.trim() || null));
			}
		}),
		defineTool({
			name: "runtime_lockfile",
			presentCall: (args) => presentRuntimeCall("runtime_lockfile", args),
			description: "Export, verify or apply a portable dsh-env.runtime.lock.json with exact versions, source ids and archive checksums. Export and verify are read-only by default; apply only installs/switches the versions named in the file and never edits the lock.",
			parameters: {
				action: {
					type: "string",
					description: "export, verify or apply.",
					required: true
				},
				cwd: {
					type: "string",
					description: "Project directory; defaults to the current directory."
				},
				file: {
					type: "string",
					description: "Lock path, relative to cwd. Defaults to dsh-env.runtime.lock.json in cwd."
				},
				runtimes: {
					type: "array",
					items: { type: "string" },
					description: "Runtime ids to export; defaults to the selected runtime families."
				},
				scope: {
					type: "string",
					description: "Scope whose current versions are exported or applied: project (default), session, profile, dshGlobal or user."
				},
				write: {
					type: "boolean",
					description: "Action=export: write the lock file. Defaults to false (preview only)."
				},
				apply: {
					type: "boolean",
					description: "Action=apply: perform installs/switches. Defaults to false (preview only)."
				},
				force: {
					type: "boolean",
					description: "Action=apply: override a conflicting per-runtime runtime_lock."
				},
				strict: {
					type: "boolean",
					description: "Action=apply: refuse any row without a matching local checksum."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const runtime = runtimeOf(ctx);
				const core = coreOf(ctx);
				const cwd = args.cwd?.trim() || process.cwd();
				let scope = args.scope?.trim() || "project";
				if (scope === "project") {
					const project = await core.projectFor(cwd).catch(() => void 0);
					if (project) scope = project.id;
				}
				const action = args.action?.trim().toLowerCase();
				if (action === "export") return asJson(await runtime.exportRuntimeLock({
					cwd,
					...args.file ? { file: args.file } : {},
					...args.runtimes ? { runtimes: args.runtimes } : {},
					scope,
					write: args.write === true
				}));
				if (action === "verify") return asJson(await runtime.verifyRuntimeLock({
					cwd,
					...args.file ? { file: args.file } : {},
					scope
				}));
				if (action === "apply") return asJson(await runtime.applyRuntimeLock({
					cwd,
					...args.file ? { file: args.file } : {},
					scope,
					apply: args.apply === true,
					force: args.force === true,
					strict: args.strict === true
				}));
				throw new EnvError(ErrorCode.valueInvalid, `unknown lockfile action: ${args.action}`);
			}
		}),
		defineTool({
			name: "runtime_job",
			description: "Inspect, cancel or retry background runtime jobs: list, get, cancel or retry. Install jobs report a live progress line and keep the terminal result; retry replays a failed or interrupted install.",
			parameters: {
				action: {
					type: "string",
					description: "list, get, cancel or retry.",
					required: true
				},
				jobId: {
					type: "string",
					description: "Job id returned by runtime_install."
				},
				reason: {
					type: "string",
					description: "Cancellation reason."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const runtime = runtimeOf(ctx);
				if (args.action === "list") return asJson({
					jobs: runtime.jobList(),
					warning: typeof runtime.persistenceWarning === "function" ? runtime.persistenceWarning() : void 0
				});
				if (!args.jobId) throw new EnvError(ErrorCode.valueInvalid, "jobId is required");
				if (args.action === "cancel") {
					const cancelled = runtime.jobCancel(args.jobId, args.reason);
					return asJson({
						jobId: args.jobId,
						cancelled,
						job: runtime.jobGet(args.jobId) ?? null
					});
				}
				if (args.action === "retry") {
					const jobId = runtime.jobRetry(args.jobId);
					return asJson({
						jobId,
						job: runtime.jobGet(jobId) ?? null
					});
				}
				if (args.action === "get") return asJson({ job: runtime.jobGet(args.jobId) ?? null });
				throw new EnvError(ErrorCode.valueInvalid, `unknown job action: ${args.action}`);
			}
		})
	];
}
// src/runtime-admin-tools.ts
function runtimeAddTool(ctx) {
	return defineTool({
		name: "runtime_add",
		description: "Register a custom runtime family (envKey, root, executable, version args, sources) without changing plugin code. Re-registering the same id replaces it.",
		parameters: {
			runtimeId: runtimeIdParam,
			displayName: {
				type: "string",
				description: "Label shown in the panel.",
				required: true
			},
			envKey: {
				type: "string",
				description: "Home variable, e.g. MY_SDK_HOME.",
				required: true
			},
			root: {
				type: "string",
				description: "Primary directory holding <version> folders.",
				required: true
			},
			installRoots: {
				type: "array",
				items: { type: "string" },
				description: "Additional read-only directories that already hold <version> folders; versions there stay visible and can be activated but are not deleted by runtime_remove."
			},
			env: {
				type: "array",
				description: "Auxiliary variables written on activation: [{key,value}]. Values support {home} and {version}; adapter-owned keys win on conflict.",
				items: {
					type: "object",
					additionalProperties: true
				}
			},
			exe: {
				type: "string",
				description: "Executable path relative to the version root.",
				required: true
			},
			binSubdir: {
				type: "string",
				description: "Executable subdirectory, e.g. bin."
			},
			versionArgs: {
				type: "array",
				items: { type: "string" },
				description: "Arguments that print a version; defaults to --version."
			},
			adapter: {
				type: "string",
				description: "native, auto, nvm, fnm, volta, sdkman, pyenv, pyenv-win, gvm or rustup."
			},
			pathTemplate: {
				type: "string",
				description: "PATH segment template; tokens {env}/{home} expand to the variable reference and {bin} to the executable subdirectory. Defaults to the variable reference."
			},
			pathSegments: {
				type: "array",
				items: { type: "string" },
				description: "Multiple PATH segments (first is primary); {env:NAME} references another variable, e.g. {env}/{bin} plus {env:CARGO_HOME}/{bin} for Rust."
			},
			pathPriority: {
				type: "number",
				description: "Managed PATH ordering weight; higher stays ahead. Package managers use 100 so their shims survive a later Node switch."
			},
			launchers: {
				type: "array",
				description: "Command shims for package-manager archives: [{name,script}], script relative to the version root. npm/pnpm tarballs need these because they carry JS entry points.",
				items: {
					type: "object",
					additionalProperties: true
				}
			},
			probeHidden: {
				type: "boolean",
				description: "Hide the console window while running the version command; default true."
			},
			probeUnknown: {
				type: "boolean",
				description: "Probe the executable for an exact version when a version directory has no full semver name; default false."
			},
			sources: {
				type: "array",
				description: "Version indexes: {id,url,format,kind}.",
				items: {
					type: "object",
					additionalProperties: true
				}
			}
		},
		output: {
			schema: OUT,
			render: renderJson
		},
		async execute(args) {
			const runtime = runtimeOf(ctx);
			const spec = {
				id: args.runtimeId,
				displayName: args.displayName,
				adapter: args.adapter ?? "auto",
				envKey: args.envKey,
				root: args.root,
				installRoots: (args.installRoots ?? []).map((item) => item.trim()).filter(Boolean),
				binSubdir: args.binSubdir ?? "",
				exe: args.exe,
				versionArgs: args.versionArgs?.length ? args.versionArgs : ["--version"],
				env: (args.env ?? []).map((item) => ({
					key: String(item.key ?? "").trim(),
					value: String(item.value ?? "").trim()
				})).filter((item) => item.key),
				pathTemplate: args.pathTemplate?.trim() || void 0,
				pathSegments: (args.pathSegments ?? []).map((item) => item.trim()).filter(Boolean),
				pathPriority: args.pathPriority ?? 0,
				launchers: (args.launchers ?? []).map((item) => ({
					name: String(item.name ?? "").trim(),
					script: String(item.script ?? "").trim()
				})).filter((item) => item.name && item.script),
				probeHidden: args.probeHidden ?? true,
				probeUnknown: args.probeUnknown === true,
				sources: (args.sources ?? []).map((source) => ({
					id: String(source.id ?? ""),
					kind: String(source.kind ?? "custom"),
					url: String(source.url ?? ""),
					format: String(source.format ?? "json")
				}))
			};
			return asJson({ runtime: await runtime.addRuntime(spec) });
		}
	});
}
function runtimeUnregisterTool(ctx) {
	return defineTool({
		name: "runtime_unregister",
		description: "Forget one user-added runtime family. Built-in families stay in Config; a family with installed versions requires force.",
		parameters: {
			runtimeId: runtimeIdParam,
			force: {
				type: "boolean",
				description: "Forget the family even when installed versions remain on disk."
			}
		},
		output: {
			schema: OUT,
			render: renderJson
		},
		async execute(args) {
			return asJson(await runtimeOf(ctx).removeRuntime(args.runtimeId, { force: args.force }));
		}
	});
}
function runtimeSetRootTool(ctx) {
	return defineTool({
		name: "runtime_set_root",
		description: "Configure a built-in runtime family: set the primary install root (native adapter), add or remove an additional read-only scan root (any adapter), change the home environment variable (for example NODE_HOME to NODEJS_HOME), or switch the adapter mode (auto / native / a manager). Existing versions are not moved and changing the home variable does not rewrite previously activated variables until the next runtime_use.",
		parameters: {
			runtimeId: runtimeIdParam,
			action: {
				type: "string",
				description: "set (default) configures the family, add adds a read-only scan root, remove deletes a user-added scan root."
			},
			root: {
				type: "string",
				description: "Directory for set/add/remove; empty set restores the default root. Additional roots are scanned but never receive installs or deletion."
			},
			envKey: {
				type: "string",
				description: "Home environment variable name for action=set; empty restores the built-in name. Must be a valid variable name and must not collide with another runtime."
			},
			adapter: {
				type: "string",
				description: "Adapter setting for action=set: auto, native, nvm, fnm, volta, sdkman, pyenv, pyenv-win, gvm or rustup; empty restores the built-in setting."
			}
		},
		output: {
			schema: OUT,
			render: renderJson
		},
		async execute(args) {
			const runtime = runtimeOf(ctx);
			const root = args.root?.trim() || "";
			const action = args.action === "add" || args.action === "remove" ? args.action : "set";
			if (action === "add") {
				if (!root) throw new EnvError(ErrorCode.valueInvalid, "root is required for action=add");
				return asJson({ runtime: await runtime.addInstallRoot(args.runtimeId, root) });
			}
			if (action === "remove") {
				if (!root) throw new EnvError(ErrorCode.valueInvalid, "root is required for action=remove");
				return asJson({ runtime: await runtime.removeInstallRoot(args.runtimeId, root) });
			}
			const hasEnvKey = args.envKey !== void 0;
			const hasAdapter = args.adapter !== void 0;
			if (hasEnvKey || hasAdapter) {
				const patch = {};
				if (args.root !== void 0) patch.root = root || null;
				if (hasEnvKey) patch.envKey = args.envKey?.trim() || null;
				if (hasAdapter) {
					const adapter = args.adapter?.trim() || "";
					patch.adapter = adapter ? adapter : null;
				}
				return asJson({ runtime: await runtime.configureRuntime(args.runtimeId, patch) });
			}
			return asJson({ runtime: await runtime.setInstallRoot(args.runtimeId, root || null) });
		}
	});
}
function runtimeDetectTool(ctx) {
	return defineTool({
		name: "runtime_detect",
		description: "Run the installed binary to detect the version it reports.",
		parameters: { runtimeId: runtimeIdParam },
		output: {
			schema: OUT,
			render: renderJson
		},
		async execute(args) {
			const found = await runtimeOf(ctx).detect(args.runtimeId);
			return asJson({
				runtimeId: args.runtimeId,
				found: found ?? null
			});
		}
	});
}
function runtimeMetricsTool(ctx) {
	return defineTool({
		name: "runtime_metrics",
		description: "Read aggregate trust/index observability counters (signature attempts/accepted/rejected, revoked/expired keys, threshold failures, GPG attempts, cache hits/misses, replay rejections). Counters carry no URLs, key material or payloads. Set export=true for the canonical audit rows.",
		parameters: { export: {
			type: "boolean",
			description: "Return the canonical audit export rows with a generation timestamp."
		} },
		output: {
			schema: OUT,
			render: renderJson
		},
		async execute(args) {
			const runtime = runtimeOf(ctx);
			return asJson(args.export === true ? { audit: runtime.metricsAudit() } : { metrics: runtime.metrics() });
		}
	});
}
// src/runtime-source-tools.ts
function sourceListTool(ctx) {
	return defineTool({
		name: "source_list",
		description: "List version sources of one runtime.",
		parameters: { runtimeId: runtimeIdParam },
		output: {
			schema: OUT,
			render: renderJson
		},
		async execute(args) {
			const runtime = runtimeOf(ctx);
			return asJson({
				runtimeId: args.runtimeId,
				sources: await runtime.sources(args.runtimeId)
			});
		}
	});
}
function sourceAddTool(ctx) {
	return defineTool({
		name: "source_add",
		description: "Add or update a custom version index to one runtime.",
		parameters: {
			runtimeId: runtimeIdParam,
			id: {
				type: "string",
				description: "Source id; re-adding the same id updates it.",
				required: true
			},
			url: {
				type: "string",
				description: "HTTP(S) URL of the index.",
				required: true
			},
			format: {
				type: "string",
				description: "Index format: node, go, maven, gradle, npm, adoptium, python, github, html, json or text.",
				required: true
			},
			kind: {
				type: "string",
				description: "official, custom or mirror. Defaults to custom."
			},
			priority: {
				type: "number",
				description: "Higher values are tried first when installing. Defaults to 0."
			},
			checksumPolicy: {
				type: "string",
				description: "inherit (default), off, warn or require. require refuses artifacts without SHA-256/SHA-512."
			},
			signatureAlgorithm: {
				type: "string",
				description: "Optional detached signature algorithm: ed25519-sha256 (default) or gpg. ed25519-sha256 requires signaturePublicKey/signaturePublicKeys and signatureUrl; gpg requires signatureGpgKeyring and signatureUrl and verifies the archive file with the system gpg."
			},
			signaturePublicKey: {
				type: "string",
				description: "Ed25519 public key: PEM SPKI or base64 raw 32-byte key. Required with signatureAlgorithm unless signaturePublicKeys supplies keys."
			},
			signaturePublicKeys: {
				type: "array",
				description: "Additional trusted Ed25519 keys for overlap rotation: [{id?,publicKey,notAfter?,revoked?}]. Any one active key may verify; at most 8 keys total including signaturePublicKey. ids are unique labels. notAfter is a canonical UTC ISO expiry; revoked:true keeps the key for audit but never verifies.",
				items: {
					type: "object",
					additionalProperties: true
				}
			},
			signatureUrl: {
				type: "string",
				description: "Signature URL template; {url} is replaced with the archive's full URL. Use {url}.sig for a sibling signature. Required with signatureAlgorithm."
			},
			indexSignatureAlgorithm: {
				type: "string",
				description: "Optional detached signature over the index body: ed25519-sha256. Requires indexSignaturePublicKey and indexSignatureUrl."
			},
			indexSignaturePublicKey: {
				type: "string",
				description: "Ed25519 public key for the index signature: PEM SPKI or base64 raw 32-byte key."
			},
			indexSignaturePublicKeys: {
				type: "array",
				description: "Additional trusted Ed25519 keys for index-signature overlap rotation: [{id?,publicKey,notAfter?,revoked?}]. Any one active key may verify; at most 8 keys total including indexSignaturePublicKey. notAfter is a canonical UTC ISO expiry; revoked:true never verifies.",
				items: {
					type: "object",
					additionalProperties: true
				}
			},
			indexSignatureUrl: {
				type: "string",
				description: "Index signature URL template; {url} is replaced with the index URL. Use {url}.sig for a sibling signature."
			},
			indexSignatureFormat: {
				type: "string",
				description: "Index signature format: raw (default) or manifest. manifest verifies a JSON envelope with issuedAt, expiresAt and a monotonic sequence to reject stale replays."
			},
			indexSignatureMaxValidityMs: {
				type: "number",
				description: "Manifest only: maximum accepted expiresAt-issuedAt window in milliseconds. Defaults to 30 days; 0 disables the cap explicitly."
			},
			signatureRevokedKeyIds: {
				type: "array",
				description: "Offline revocation list for the archive signature: key ids revoked source-wide. A key whose id appears here never verifies, even without a per-key revoked flag.",
				items: { type: "string" }
			},
			signatureThreshold: {
				type: "number",
				description: "Raw Ed25519 only: require at least this many distinct active keys (M-of-N), 1-8, default 1. Above 1 the signature payload is a JSON {signatures:[{keyId?,signature}]} bundle."
			},
			signatureGpgKeyring: {
				type: "string",
				description: "GPG only (signatureAlgorithm=gpg): path to a trusted keyring file used as the trust root. Verification fails closed when gpg or the keyring is unavailable."
			},
			signatureGpgHome: {
				type: "string",
				description: "GPG only: optional GNUPGHOME directory; a temporary home is used otherwise."
			},
			indexSignatureRevokedKeyIds: {
				type: "array",
				description: "Offline revocation list for the index signature: key ids revoked source-wide.",
				items: { type: "string" }
			},
			indexSignatureThreshold: {
				type: "number",
				description: "Raw Ed25519 index signature only: require at least this many distinct active keys (M-of-N), 1-8, default 1."
			}
		},
		output: {
			schema: OUT,
			render: renderJson
		},
		async execute(args) {
			const runtime = runtimeOf(ctx);
			const keyList = (value) => {
				if (!Array.isArray(value) || value.length === 0) return void 0;
				return value.map((item) => {
					const record = item;
					const id = String(record.id ?? "").trim();
					const notAfter = String(record.notAfter ?? "").trim();
					return {
						...id ? { id } : {},
						publicKey: String(record.publicKey ?? "").trim(),
						...notAfter ? { notAfter } : {},
						...record.revoked === true ? { revoked: true } : {}
					};
				});
			};
			const stringList = (value) => {
				if (!Array.isArray(value) || value.length === 0) return void 0;
				const rows = value.map((item) => String(item).trim()).filter(Boolean);
				return rows.length ? rows : void 0;
			};
			const signatureKeys = keyList(args.signaturePublicKeys);
			const signatureRevoked = stringList(args.signatureRevokedKeyIds);
			const signature = args.signatureAlgorithm || args.signaturePublicKey || args.signatureUrl || signatureKeys || signatureRevoked || args.signatureGpgKeyring || args.signatureThreshold !== void 0 ? {
				algorithm: args.signatureAlgorithm ?? "ed25519-sha256",
				...args.signaturePublicKey ? { publicKey: args.signaturePublicKey } : {},
				...signatureKeys ? { publicKeys: signatureKeys } : {},
				url: args.signatureUrl ?? "",
				...signatureRevoked ? { revokedKeyIds: signatureRevoked } : {},
				...args.signatureThreshold !== void 0 ? { threshold: args.signatureThreshold } : {},
				...args.signatureGpgKeyring ? { gpgKeyring: args.signatureGpgKeyring } : {},
				...args.signatureGpgHome ? { gpgHome: args.signatureGpgHome } : {}
			} : void 0;
			const indexKeys = keyList(args.indexSignaturePublicKeys);
			const indexRevoked = stringList(args.indexSignatureRevokedKeyIds);
			const indexSignature = args.indexSignatureAlgorithm || args.indexSignaturePublicKey || args.indexSignatureUrl || args.indexSignatureFormat || indexKeys || indexRevoked || args.indexSignatureThreshold !== void 0 || args.indexSignatureMaxValidityMs !== void 0 ? {
				algorithm: args.indexSignatureAlgorithm ?? "ed25519-sha256",
				...args.indexSignaturePublicKey ? { publicKey: args.indexSignaturePublicKey } : {},
				...indexKeys ? { publicKeys: indexKeys } : {},
				url: args.indexSignatureUrl ?? "",
				format: args.indexSignatureFormat ?? "raw",
				...args.indexSignatureMaxValidityMs !== void 0 ? { maxValidityMs: args.indexSignatureMaxValidityMs } : {},
				...indexRevoked ? { revokedKeyIds: indexRevoked } : {},
				...args.indexSignatureThreshold !== void 0 ? { threshold: args.indexSignatureThreshold } : {}
			} : void 0;
			return asJson({ added: await runtime.addSource(args.runtimeId, {
				id: args.id,
				url: args.url,
				format: args.format,
				kind: args.kind ?? "custom",
				priority: args.priority,
				checksumPolicy: args.checksumPolicy ?? "inherit",
				...signature ? { signature } : {},
				...indexSignature ? { indexSignature } : {}
			}) });
		}
	});
}
function sourceRemoveTool(ctx) {
	return defineTool({
		name: "source_remove",
		description: "Remove one user-added version index; built-in sources stay in Config.",
		parameters: {
			runtimeId: runtimeIdParam,
			sourceId: {
				type: "string",
				description: "Source id to remove.",
				required: true
			}
		},
		output: {
			schema: OUT,
			render: renderJson
		},
		async execute(args) {
			return asJson(await runtimeOf(ctx).removeSource(args.runtimeId, args.sourceId));
		}
	});
}
function sourceTestTool(ctx) {
	return defineTool({
		name: "source_test",
		description: "Probe one or every source of a runtime, reporting entry counts and the measured index round-trip latency in milliseconds; successful probes feed the latency-aware source score.",
		parameters: {
			runtimeId: runtimeIdParam,
			sourceId: {
				type: "string",
				description: "Probe only this source."
			}
		},
		output: {
			schema: OUT,
			render: renderJson
		},
		async execute(args) {
			const runtime = runtimeOf(ctx);
			return asJson({
				runtimeId: args.runtimeId,
				probes: await runtime.testSources(args.runtimeId, args.sourceId)
			});
		}
	});
}
// src/runtime-tools-registry.ts
function runtimeRegistryTools(ctx) {
	return [
		runtimeAddTool(ctx),
		runtimeUnregisterTool(ctx),
		runtimeSetRootTool(ctx),
		runtimeDetectTool(ctx),
		sourceListTool(ctx),
		sourceAddTool(ctx),
		sourceRemoveTool(ctx),
		sourceTestTool(ctx),
		runtimeMetricsTool(ctx)
	];
}
// src/runtime-tools.ts
/** Build the runtime_* and source_* tools. */
function runtimeTools(ctx) {
	return [
		...runtimeInstallTools(ctx),
		...runtimePathTools(ctx),
		...runtimeRegistryTools(ctx)
	];
}
// src/index.ts
/** Schemastery schema of {@link Config}. */
const Config = Schema.object({
	dryRunByDefault: Schema.boolean().default(true).volatile().description("Default tools to a preview unless the caller passes dryRun:false"),
	revealRequiresApproval: Schema.boolean().default(true).volatile().description("Require approval before revealing secret values"),
	defaultScope: Schema.string().default("project").volatile().description("Scope used when a tool call omits one"),
	syncUserScope: Schema.boolean().default(true).volatile().description("Mirror user-scope changes into the OS environment"),
	allowSystemWrite: Schema.boolean().default(false),
	vaultMaxAgeDays: Schema.natural().default(90).volatile().description("Warn when a vault secret is older than this many days (0 disables)"),
	shellEnvContribution: Schema.boolean().default(true).volatile().description("Expose active user-scope runtime homes to host model shells as managed DSH_* facts (the host namespace allows DSH_* only; PATH is never injected)")
});
/** Plugin name used in logs. */
const name = "dsh-env-tools";
/** Wait for the tool registry and the services the tools call. */
const inject = [
	"tools",
	"envCore",
	"envRuntime"
];
/** Register the 44 model-facing tools. */
function apply(ctx, config) {
	configureSettings(ctx, "dsh-env-tools: settings page");
	const live = liveConfig(config);
	const shellEnv = createShellEnvBridge(ctx, {
		core: () => liveCore(ctx),
		runtime: () => liveRuntime(ctx),
		isEnabled: () => live.shellEnvContribution !== false
	});
	const bindSession = (definition) => {
		const execute = definition.execute.bind(definition);
		return {
			...definition,
			execute(args, exec) {
				const session = exec.agent?.session;
				const traceId = traceIdForCall(exec);
				return runWithSession(session && typeof session === "object" ? session : void 0, async () => {
					try {
						return await execute(args, exec);
					} catch (error) {
						const code = isEnvError(error) ? error.code : typeof error?.code === "string" ? String(error.code) : ErrorCode.providerFailed;
						const message = error instanceof Error ? error.message : String(error);
						const fields = failureFields(args);
						try {
							optionalCore(ctx)?.recordFailure?.({
								traceId,
								source: "tool",
								op: definition.name,
								code,
								message,
								...fields.scope !== void 0 ? { scope: fields.scope } : {},
								...fields.keys ? { keys: fields.keys } : {},
								level: code === ErrorCode.aborted ? "info" : "warn"
							});
						} catch {}
						throw attachTraceId(error, traceId);
					}
				});
			}
		};
	};
	const definitions = [...envTools(ctx, live, shellEnv), ...runtimeTools(ctx)].map(bindSession);
	ctx.effect(() => {
		const disposers = [...definitions.map((definition) => ctx.tools.register(definition)), shellEnv.start()];
		return () => {
			for (const dispose of disposers) dispose();
		};
	});
}
function optionalCore(ctx) {
	const host = ctx;
	return host.envCore ?? host.get?.("envCore");
}
function liveCore(ctx) {
	const host = ctx;
	const core = host.envCore ?? host.get?.("envCore");
	if (!core) throw new Error("envCore service is not available");
	return core;
}
function liveRuntime(ctx) {
	const host = ctx;
	const runtime = host.envRuntime ?? host.get?.("envRuntime");
	if (!runtime) throw new Error("envRuntime service is not available");
	return runtime;
}
export { Config, apply, inject, name };
