import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { Service } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { HarnessError } from "@deepseek-ai/dsh-llm";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
// src/errors.ts
/** Stable failure codes of dsh-env-general. */
const ErrorCode = {
	scopeNotFound: "E_SCOPE_NOT_FOUND",
	scopeNotWritable: "E_SCOPE_NOT_WRITABLE",
	conflictRevision: "E_CONFLICT_REVISION",
	strategyInvalid: "E_STRATEGY_INVALID",
	valueInvalid: "E_VALUE_INVALID",
	planExpired: "E_PLAN_EXPIRED",
	secretUnavailable: "E_SECRET_UNAVAILABLE",
	referenceCycle: "E_REFERENCE_CYCLE",
	elevationRequired: "E_ELEVATION_REQUIRED",
	providerFailed: "E_PROVIDER_FAILED",
	verifyFailed: "E_VERIFY_FAILED",
	checksumMismatch: "E_CHECKSUM_MISMATCH",
	network: "E_NETWORK",
	versionNotFound: "E_VERSION_NOT_FOUND",
	versionLocked: "E_VERSION_LOCKED",
	diskFull: "E_DISK_FULL",
	journalGap: "E_JOURNAL_GAP",
	stateInconsistent: "E_STATE_INCONSISTENT",
	snapshotMissing: "E_SNAPSHOT_MISSING",
	aborted: "E_ABORTED"
};
/** Error type shared by every dsh-env-general package. */
var EnvError = class extends HarnessError {
	constructor(code, message, options) {
		super(message, code, options);
		this.name = "EnvError";
	}
};
/** True when the value is an EnvError carrying a stable code. */
function isEnvError(value) {
	return value instanceof EnvError;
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
/** Normalize one segment for equality checks: trailing separators and case. */
function normalizeSegment(segment, windows = isWindowsPlatform()) {
	let value = segment.trim();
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
		seq: 0,
		mirrors: {}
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
/** Ordered ancestry from the weakest existing root to the scope itself. */
function scopeChain(state, id) {
	const target = ensureScope(state, id);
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
	return chain.reverse();
}
// src/diagnose.ts
/** Inspect one scope for the four supported conflict classes. */
function diagnoseScope(state, scope) {
	const diagnostics = [];
	const chain = scopeChain(state, scope);
	const seen = /* @__PURE__ */ new Map();
	for (const node of chain) {
		const entries = state.entries[node.id] ?? {};
		const local = /* @__PURE__ */ new Map();
		for (const entry of Object.values(entries)) {
			const id = keyId(entry.key);
			if (local.has(id)) diagnostics.push({
				code: "C_case",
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
				value: entry.value
			});
			seen.set(id, list);
		}
	}
	for (const list of seen.values()) {
		if (list.length < 2) continue;
		if (new Set(list.map((item) => item.value)).size > 1) {
			const last = list[list.length - 1];
			diagnostics.push({
				code: "C_shadow",
				severity: "info",
				scope,
				key: last?.key,
				message: `${last?.key} is defined in ${list.length} scopes; ${last?.scope} wins`,
				fix: "remove the weaker definition when it is no longer needed"
			});
		}
	}
	const pathList = seen.get("PATH") ?? [];
	if (pathList.length > 0) {
		const segments = pathList.flatMap((item) => splitPath(item.value));
		const counts = /* @__PURE__ */ new Map();
		for (const segment of segments) {
			const key = normalizeSegment(segment);
			counts.set(key, (counts.get(key) ?? 0) + 1);
		}
		for (const [segment, count] of counts) if (count > 1) diagnostics.push({
			code: "C_path",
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
			code: "C_missing",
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
function diagnoseAll(state) {
	const out = [];
	for (const scope of Object.keys(state.scopes)) out.push(...diagnoseScope(state, scope));
	return out;
}
// src/plan.ts
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_VALUE_BYTES = 32767;
/** Validate and normalize an entry key. */
function validateKey(key) {
	if (!KEY_RE.test(key)) throw new EnvError(ErrorCode.valueInvalid, `invalid environment variable name: ${key}`);
	return key;
}
/** Validate a value against size and NUL constraints. */
function validateValue(value) {
	if (value.includes("\0")) throw new EnvError(ErrorCode.valueInvalid, "value must not contain NUL");
	if (Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES) throw new EnvError(ErrorCode.valueInvalid, `value exceeds ${MAX_VALUE_BYTES} bytes`);
	return value;
}
/** Build one entry from user input. */
function createEntry(key, value, options = {}) {
	const strategy = options.strategy ?? "replace";
	const kind = options.kind ?? "string";
	if ((strategy === "prepend" || strategy === "append") && keyId(key) !== "PATH") throw new EnvError(ErrorCode.strategyInvalid, `strategy ${strategy} is only valid for PATH; use replace or mask for ${key}`);
	return {
		key: validateKey(key),
		value: validateValue(value),
		kind,
		strategy,
		priority: options.priority ?? 0,
		updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
		updatedBy: options.actor ?? "tool"
	};
}
/** Apply plan operations to one scope's entries, returning a new map. */
function applyOps(entries, ops) {
	const next = { ...entries };
	for (const op of ops) if (op.op === "set") next[op.entry.key] = op.entry;
	else for (const key of Object.keys(next)) if (keyId(key) === keyId(op.key)) delete next[key];
	return next;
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
			before: a.kind === "secret" ? "****" : a.value,
			masked: a.kind === "secret"
		});
		else if (!a && b) items.push({
			key: b.key,
			action: "add",
			after: b.kind === "secret" ? "****" : b.value,
			masked: b.kind === "secret"
		});
		else if (a && b) {
			const before = a.kind === "secret" ? "****" : a.value;
			const after = b.kind === "secret" ? "****" : b.value;
			items.push(a.value === b.value ? {
				key: b.key,
				action: "unchanged",
				before,
				after,
				masked: b.kind === "secret"
			} : {
				key: b.key,
				action: "update",
				before,
				after,
				masked: b.kind === "secret"
			});
		}
	}
	return items;
}
/** Create an immutable plan for a scope. */
function createPlan(state, scope, ops, diff, actor, ttlMs = 6e5) {
	const now = /* @__PURE__ */ new Date();
	return {
		id: randomUUID().replace(/-/g, "").slice(0, 22),
		scope,
		baseRevision: state.revisions[scope] ?? 0,
		createdAt: now.toISOString(),
		expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
		ops,
		diff,
		actor
	};
}
// src/envfile.ts
const ASSIGN_RE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;
function unquoteDouble(raw) {
	return raw.replace(/\\([nrt"\\])/g, (_match, code) => {
		if (code === "n") return "\n";
		if (code === "r") return "\r";
		if (code === "t") return "	";
		return code;
	});
}
/**
* Parse a `.env` document. Supports comments, `export` prefixes, single and
* double quotes, empty values and duplicate keys (last one wins).
* Values are never executed or interpolated; `${VAR}` stays literal.
*/
function parseEnvFile(text) {
	const rows = /* @__PURE__ */ new Map();
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	for (const [index, rawLine] of lines.entries()) {
		const line = rawLine.trim();
		if (line.length === 0 || line.startsWith("#")) continue;
		const match = ASSIGN_RE.exec(line);
		if (!match) throw new EnvError(ErrorCode.valueInvalid, `line ${index + 1}: expected KEY=VALUE, got "${line.slice(0, 40)}"`);
		const key = validateKey(match[1]);
		let raw = (match[2] ?? "").trim();
		let value;
		if (raw.startsWith("'")) {
			const match = /^'([^']*)'(\s*(?:#.*)?)?$/.exec(raw);
			if (!match) throw new EnvError(ErrorCode.valueInvalid, `line ${index + 1}: unterminated quote`);
			value = match[1] ?? "";
		} else if (raw.startsWith("\"")) {
			const match = /^"((?:\\.|[^"\\])*)"(\s*(?:#.*)?)?$/.exec(raw);
			if (!match) throw new EnvError(ErrorCode.valueInvalid, `line ${index + 1}: unterminated quote`);
			value = unquoteDouble(match[1] ?? "");
		} else {
			const inline = raw.search(/\s#/);
			if (inline >= 0) raw = raw.slice(0, inline);
			value = raw.trimEnd();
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
// src/interpolate.ts
/**
* `${VAR}` interpolation over a resolved value map.
* @module dsh-env-core/interpolate
*/
const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/;
const ESCAPE = "\0";
function expand(text, values, windows) {
	const stack = [];
	const expandOne = (current) => {
		let output = current;
		let guard = 0;
		while (true) {
			const match = REFERENCE.exec(output);
			if (!match) return output;
			const id = keyId(match[1], windows);
			const found = values.get(id);
			if (!found) return output;
			if (stack.includes(id)) throw new EnvError(ErrorCode.referenceCycle, `circular reference: ${[...stack, id].join(" -> ")}`);
			guard += 1;
			if (guard > 64) throw new EnvError(ErrorCode.referenceCycle, "reference expansion exceeded 64 steps");
			stack.push(id);
			const replacement = expandOne(found.value);
			stack.pop();
			output = output.slice(0, match.index) + replacement + output.slice(match.index + match[0].length);
		}
	};
	return expandOne(text);
}
/**
* Expand `${VAR}` in every resolved value.
*
* Unknown names stay literal so OS templates such as `${HOME}` are not
* destroyed; a cycle throws {@link ErrorCode.referenceCycle}. Escaped
* `$${VAR}` is unescaped after expansion and never treated as a reference.
*/
function interpolateValues(values, windows = process.platform === "win32") {
	for (const [key, item] of values) {
		const escaped = item.value.replaceAll("$${", `${ESCAPE}{`);
		values.set(key, {
			...item,
			value: expand(escaped, values, windows).replaceAll(`${ESCAPE}{`, "${")
		});
	}
}
// src/merge.ts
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
				if (entry.strategy === "replace" || pathSegments.length === 0) next = incoming;
				else if (entry.strategy === "prepend") next = [...incoming, ...pathSegments];
				else next = [...pathSegments, ...incoming];
				pathSegments.length = 0;
				pathSegments.push(...next);
				pathKind = entry.kind;
				pathSecret = entry.kind === "secret";
				pathSources = [...pathSources, layer.scope];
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
		values.set(keyId("PATH", windows), {
			key: "PATH",
			value: joinPath(pathSegments, windows),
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
// src/project.ts
function slash(path) {
	return path.replaceAll("\\", "/").replace(/\/+$/u, "");
}
/** Compile one glob pattern (`*`, `**`, `?`); all other regex characters are literal. */
function globToRegExp(pattern) {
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
	return new RegExp(`^${source}$`, process.platform === "win32" ? "iu" : "u");
}
function isAbsolute(pattern) {
	return pattern.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(pattern);
}
/** True when one project node matches the working directory. */
function projectMatches(node, cwd) {
	if (node.kind !== "project" || !node.origin) return false;
	const origin = slash(node.origin);
	const candidate = slash(cwd);
	if (candidate === origin) return true;
	const globs = node.globs ?? [];
	if (globs.length === 0) return candidate.startsWith(`${origin}/`);
	return globs.some((pattern) => {
		const normalized = slash(pattern);
		if (isAbsolute(normalized)) return globToRegExp(normalized).test(candidate);
		return globToRegExp(`${origin}/${normalized}`).test(candidate);
	});
}
/** Deepest matching project scope for a directory, if any. */
function matchProjectScope(state, cwd) {
	return Object.values(state.scopes).filter((node) => projectMatches(node, cwd)).sort((left, right) => (right.origin?.length ?? 0) - (left.origin?.length ?? 0))[0];
}
// src/store.ts
/** Normalize a parsed state so older documents keep loading. */
function normalizeState(raw) {
	const base = createState();
	if (!raw || typeof raw !== "object") return base;
	const input = raw;
	const scopes = { ...base.scopes };
	if (input.scopes && typeof input.scopes === "object") for (const [id, node] of Object.entries(input.scopes)) {
		const fallback = base.scopes[id];
		scopes[id] = fallback ? {
			...fallback,
			...node,
			parent: node.parent ?? fallback.parent
		} : node;
	}
	if (scopes.sys) scopes.sys = {
		...scopes.sys,
		readOnly: true
	};
	return {
		version: 1,
		scopes,
		entries: input.entries && typeof input.entries === "object" ? {
			...base.entries,
			...input.entries
		} : base.entries,
		revisions: input.revisions && typeof input.revisions === "object" ? {
			...base.revisions,
			...input.revisions
		} : base.revisions,
		ledgers: input.ledgers && typeof input.ledgers === "object" ? {
			...base.ledgers,
			...input.ledgers
		} : base.ledgers,
		snapshots: input.snapshots ?? {},
		plans: input.plans ?? {},
		journal: Array.isArray(input.journal) ? input.journal : [],
		seq: typeof input.seq === "number" ? input.seq : 0,
		mirrors: input.mirrors ?? {}
	};
}
/** Default data directory. */
function defaultDataDir() {
	const home = process.env.DSH_HOME?.trim();
	return join(home && home.length > 0 ? home : join(homedir(), ".dsh"), "env");
}
/** In-memory store used by tests and previews. */
var MemoryStateStore = class {
	state;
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
	constructor(dataDir = defaultDataDir()) {
		this.file = join(dataDir, "state.json");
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
		await mkdir(dirname(this.file), {
			recursive: true,
			mode: 448
		});
		const tmp = `${this.file}.tmp-${randomUUID().slice(0, 8)}`;
		await writeFile(tmp, JSON.stringify(state, null, 2), { mode: 384 });
		await rename(tmp, this.file);
	}
};
/** KV-backed store used when the host registers a storage backend. */
var KvStateStore = class {
	unit;
	constructor(unit) {
		this.unit = unit;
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
async function openKvStore(storage, backendName = "json") {
	try {
		const backend = storage.backend.get(backendName);
		if (!backend.kv) return void 0;
		return new KvStateStore(await backend.kv.open({
			name: "env_state",
			version: 1,
			tables: ["state"],
			hasGlobal: false,
			layout: "single"
		}));
	} catch {
		return;
	}
}
// src/service.ts
/** Schemastery schema of {@link Config}. */
const Config = Schema.object({
	dataDir: Schema.string(),
	storageBackend: Schema.string().default("json"),
	defaultProjectFile: Schema.string().default(".dshenv.toml"),
	planTtlMs: Schema.natural().default(6e5),
	maxSnapshots: Schema.natural().default(5),
	journalLimit: Schema.natural().default(1e3),
	allowSystemWrite: Schema.boolean().default(false)
});
/** Engine API exposed as `ctx.envCore`. */
var EnvService = class extends Service {
	config;
	store;
	state;
	now;
	initialized = false;
	initPromise;
	constructor(ctx, config, deps = {}) {
		super(ctx, "envCore");
		this.config = config;
		this.now = deps.now ?? (() => /* @__PURE__ */ new Date());
		const dataDir = config.dataDir ?? defaultDataDir();
		this.store = deps.store ?? new FileStateStore(dataDir);
		this.initPromise = this.init(deps.store !== void 0, config.storageBackend);
	}
	async init(hasExplicitStore, backendName) {
		if (!hasExplicitStore) {
			const storage = this.ctx.get?.("storage");
			if (storage) {
				const kv = await openKvStore(storage, backendName);
				if (kv) this.store = kv;
			}
		}
		this.state = await this.store.load();
		this.initialized = true;
	}
	/** Resolve after the state document is loaded. */
	async ready() {
		await this.initPromise;
		if (!this.initialized) throw new EnvError(ErrorCode.stateInconsistent, "engine failed to initialize");
		const sys = ensureScope(this.state, "sys");
		sys.readOnly = this.config.allowSystemWrite !== true;
	}
	stamp() {
		return this.now().toISOString();
	}
	get entries() {
		return this.state.entries;
	}
	/** Current revision of one scope. */
	async revision(scope) {
		await this.ready();
		const id = normalizeScopeId(scope);
		ensureScope(this.state, id);
		return this.state.revisions[id] ?? 0;
	}
	/** Known scopes. */
	async listScopes() {
		await this.ready();
		return Object.values(this.state.scopes).sort((a, b) => a.id.localeCompare(b.id));
	}
	/**
	* Register or update a project scope with a directory root and optional
	* relative globs. The deepest matching root wins during resolution.
	*/
	async bindProject(name, origin, globs = []) {
		await this.ready();
		const id = normalizeScopeId(`project:${name}`);
		const node = ensureScope(this.state, id);
		node.origin = origin;
		node.globs = globs.map((glob) => glob.trim()).filter((glob) => glob.length > 0);
		node.label = name;
		this.state.revisions[id] = (this.state.revisions[id] ?? 0) + 1;
		await this.store.save(this.state);
		return structuredClone(node);
	}
	/** Project scopes with a registered directory root. */
	async projects() {
		await this.ready();
		return Object.values(this.state.scopes).filter((node) => node.kind === "project" && node.origin).sort((left, right) => left.id.localeCompare(right.id)).map((node) => structuredClone(node));
	}
	/** Deepest project scope matching one working directory. */
	async projectFor(cwd) {
		await this.ready();
		const match = matchProjectScope(this.state, cwd);
		return match ? structuredClone(match) : void 0;
	}
	/** Resolve every visible value of a scope. */
	async resolve(scope, windows) {
		await this.ready();
		const id = normalizeScopeId(scope);
		const merged = resolveLayers(scopeChain(this.state, id).map((node) => ({
			scope: node.id,
			entries: this.state.entries[node.id] ?? {}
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
			revision: this.state.revisions[id] ?? 0,
			values
		};
	}
	/** List entries owned by one scope. */
	async list(scope, options = {}) {
		await this.ready();
		const id = normalizeScopeId(scope);
		ensureScope(this.state, id);
		const all = Object.values(this.state.entries[id] ?? {}).filter((entry) => options.prefix ? entry.key.toLowerCase().startsWith(options.prefix.toLowerCase()) : true).sort((a, b) => a.key.localeCompare(b.key));
		const limit = options.limit ?? 200;
		const sliced = all.slice(0, limit);
		const entries = sliced.map((entry) => this.toView(entry, options.reveal === true));
		return {
			scope: id,
			revision: this.state.revisions[id] ?? 0,
			entries,
			truncated: all.length > sliced.length
		};
	}
	toView(entry, reveal) {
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
	/** Read one resolved value with provenance. */
	async get(key, scope, options = {}) {
		await this.ready();
		const id = normalizeScopeId(scope);
		const found = (await this.resolve(id)).values[keyId(key)];
		if (!found) throw new EnvError(ErrorCode.valueInvalid, `environment variable not found: ${key}`);
		const masked = found.secret && options.reveal !== true;
		return {
			key,
			kind: found.kind,
			value: masked ? void 0 : found.value,
			masked,
			sources: found.sources
		};
	}
	layersFor(id) {
		return scopeChain(this.state, id).map((node) => ({
			scope: node.id,
			entries: this.state.entries[node.id] ?? {}
		}));
	}
	diffFor(scope, nextEntries) {
		const chain = scopeChain(this.state, scope);
		const beforeLayers = chain.map((node) => ({
			scope: node.id,
			entries: this.state.entries[node.id] ?? {}
		}));
		const afterLayers = chain.map((node) => ({
			scope: node.id,
			entries: node.id === scope ? nextEntries : this.state.entries[node.id] ?? {}
		}));
		return diffValues(new Map([...resolveLayers(beforeLayers).values].map(([id, value]) => [id, {
			key: value.key,
			value: value.value,
			kind: value.kind
		}])), new Map([...resolveLayers(afterLayers).values].map(([id, value]) => [id, {
			key: value.key,
			value: value.value,
			kind: value.kind
		}])));
	}
	savePlan(plan) {
		this.state.plans[plan.id] = plan;
	}
	/** Stage one entry write; returns a plan that must be applied. */
	async planSet(scope, key, value, options = {}) {
		await this.ready();
		const id = normalizeScopeId(scope);
		if (ensureScope(this.state, id).readOnly) throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
		const entry = createEntry(key, value, options);
		const nextEntries = applyOps(this.state.entries[id] ?? {}, [{
			op: "set",
			entry
		}]);
		const diff = this.diffFor(id, nextEntries);
		const plan = createPlan(this.state, id, [{
			op: "set",
			entry
		}], diff, options.actor ?? "tool:env_set", this.config.planTtlMs);
		this.savePlan(plan);
		await this.store.save(this.state);
		return plan;
	}
	/** Stage one or more removals. */
	async planUnset(scope, keys, actor = "tool:env_unset") {
		await this.ready();
		const id = normalizeScopeId(scope);
		if (ensureScope(this.state, id).readOnly) throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
		const ops = keys.map((key) => ({
			op: "unset",
			key: validateKey(key)
		}));
		const nextEntries = applyOps(this.state.entries[id] ?? {}, ops);
		const diff = this.diffFor(id, nextEntries);
		const plan = createPlan(this.state, id, ops, diff, actor, this.config.planTtlMs);
		this.savePlan(plan);
		await this.store.save(this.state);
		return plan;
	}
	/** Compute the diff a patch would produce without storing a plan. */
	async preview(scope, patch, options = {}) {
		await this.ready();
		const id = normalizeScopeId(scope);
		ensureScope(this.state, id);
		const ops = Object.entries(patch).map(([key, value]) => value === null ? {
			op: "unset",
			key: validateKey(key)
		} : {
			op: "set",
			entry: createEntry(key, value, options)
		});
		return this.diffFor(id, applyOps(this.state.entries[id] ?? {}, ops));
	}
	/** Snapshots, newest first. */
	async snapshots(scope) {
		await this.ready();
		const id = scope ? normalizeScopeId(scope) : void 0;
		return Object.values(this.state.snapshots).filter((snapshot) => id ? snapshot.scope === id : true).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	}
	/** Ledger of PATH segments managed in one scope. */
	async ledger(scope) {
		await this.ready();
		return structuredClone(this.state.ledgers[normalizeScopeId(scope)] ?? {
			managed: {},
			order: []
		});
	}
	/** Stage several entry writes in one revision-safe plan. */
	async planBatch(scope, values, options = {}) {
		await this.ready();
		const id = normalizeScopeId(scope);
		if (ensureScope(this.state, id).readOnly) throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
		const ops = Object.entries(values).map(([key, value]) => ({
			op: "set",
			entry: createEntry(key, value, {
				...options,
				kind: keyId(key) === "PATH" ? "path" : options.kind ?? "string",
				strategy: keyId(key) === "PATH" ? "replace" : options.strategy
			})
		}));
		if (options.managed) {
			const previous = this.state.ledgers[id] ?? {
				managed: {},
				order: []
			};
			this.state.ledgers[id] = {
				managed: {
					...previous.managed,
					...options.managed
				},
				order: [.../* @__PURE__ */ new Set([...previous.order, ...options.order ?? Object.keys(options.managed)])]
			};
		}
		const nextEntries = applyOps(this.state.entries[id] ?? {}, ops);
		const diff = this.diffFor(id, nextEntries);
		const plan = createPlan(this.state, id, ops, diff, options.actor ?? "tool:env_set", this.config.planTtlMs);
		this.savePlan(plan);
		await this.store.save(this.state);
		return plan;
	}
	/** Stage an arbitrary set of validated operations in one revision-safe plan. */
	async planOps(scope, ops, actor = "tool:env_fix") {
		await this.ready();
		const id = normalizeScopeId(scope);
		if (ensureScope(this.state, id).readOnly) throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
		const nextEntries = applyOps(this.state.entries[id] ?? {}, ops);
		const diff = this.diffFor(id, nextEntries);
		const plan = createPlan(this.state, id, ops, diff, actor, this.config.planTtlMs);
		this.savePlan(plan);
		await this.store.save(this.state);
		return plan;
	}
	/** Parse a `.env` document and stage every record as one plan. */
	async importEnv(scope, content, options = {}) {
		const records = parseEnvFile(content);
		if (records.length === 0) throw new EnvError(ErrorCode.valueInvalid, "no KEY=VALUE records found in the document");
		const values = Object.fromEntries(records.map((row) => [row.key, row.value]));
		return {
			plan: await this.planBatch(scope, values, {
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
	async fixIssues(scope) {
		await this.ready();
		const id = normalizeScopeId(scope);
		if (ensureScope(this.state, id).readOnly) throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
		const actions = [];
		const ops = [];
		const entries = this.state.entries[id] ?? {};
		const seen = /* @__PURE__ */ new Map();
		for (const entry of Object.values(entries).sort((a, b) => a.key.localeCompare(b.key))) {
			const normalized = keyId(entry.key);
			const first = seen.get(normalized);
			if (first !== void 0 && first !== entry.key) {
				ops.push({
					op: "unset",
					key: entry.key
				});
				actions.push(`remove case-duplicate key ${entry.key} (keeping ${first})`);
			} else seen.set(normalized, entry.key);
		}
		const pathEntry = Object.values(entries).find((entry) => keyId(entry.key) === "PATH");
		if (pathEntry) {
			const ledger = this.state.ledgers[id] ?? {
				managed: {},
				order: []
			};
			const missing = [];
			for (const [runtimeId, segment] of Object.entries(ledger.managed)) if (!existsSync(segment)) {
				missing.push(segment);
				delete ledger.managed[runtimeId];
				ledger.order = ledger.order.filter((item) => item !== runtimeId);
				actions.push(`drop dangling PATH ledger entry for ${runtimeId}: ${segment}`);
			}
			this.state.ledgers[id] = ledger;
			const windows = isWindowsPlatform();
			const seenSegments = /* @__PURE__ */ new Set();
			const next = joinPath(splitPath(pathEntry.value).filter((segment) => {
				const normalized = normalizeSegment(segment, windows);
				if (!normalized || seenSegments.has(normalized)) {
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
				entry: createEntry("PATH", next, {
					kind: "path",
					strategy: "replace",
					actor: "tool:env_fix"
				})
			});
		}
		if (ops.length === 0) return { actions };
		return {
			plan: await this.planOps(id, ops, "tool:env_fix"),
			actions
		};
	}
	/** Recent audit records, newest first. */
	async journal(options = {}) {
		await this.ready();
		const scope = options.scope ? normalizeScopeId(options.scope) : void 0;
		const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
		const all = this.state.journal.filter((record) => (scope ? record.scope === scope || record.scope.startsWith(`${scope}:`) : true) && (options.op ? record.op === options.op : true));
		const byOp = {};
		const byScope = {};
		for (const record of this.state.journal) {
			byOp[record.op] = (byOp[record.op] ?? 0) + 1;
			byScope[record.scope] = (byScope[record.scope] ?? 0) + 1;
		}
		return {
			records: all.slice(-limit).reverse(),
			total: all.length,
			summary: {
				byOp,
				byScope,
				lastAt: this.state.journal.at(-1)?.ts
			}
		};
	}
	/** Stage a PATH rewrite that replaces managed segments. */
	async planPath(scope, value, managed, order, actor = "tool:runtime_use") {
		await this.ready();
		const id = normalizeScopeId(scope);
		ensureScope(this.state, id);
		const entry = createEntry("PATH", value, {
			kind: "path",
			strategy: "replace",
			actor
		});
		const previous = this.state.ledgers[id] ?? {
			managed: {},
			order: []
		};
		this.state.ledgers[id] = {
			managed: {
				...previous.managed,
				...managed
			},
			order: [.../* @__PURE__ */ new Set([...previous.order, ...order])]
		};
		const nextEntries = applyOps(this.state.entries[id] ?? {}, [{
			op: "set",
			entry
		}]);
		const diff = this.diffFor(id, nextEntries);
		const plan = createPlan(this.state, id, [{
			op: "set",
			entry
		}], diff, actor, this.config.planTtlMs);
		this.savePlan(plan);
		await this.store.save(this.state);
		return plan;
	}
	/** Read a staged plan. */
	async getPlan(planId) {
		await this.ready();
		const plan = this.state.plans[planId];
		if (!plan) throw new EnvError(ErrorCode.planExpired, `plan not found: ${planId}`);
		return plan;
	}
	/** Apply a staged plan. */
	async apply(planId, actor = "tool:env_apply") {
		await this.ready();
		const plan = this.state.plans[planId];
		if (!plan) throw new EnvError(ErrorCode.planExpired, `plan not found: ${planId}`);
		if (new Date(plan.expiresAt).getTime() < this.now().getTime()) {
			delete this.state.plans[planId];
			await this.store.save(this.state);
			throw new EnvError(ErrorCode.planExpired, `plan expired: ${planId}`);
		}
		const current = this.state.revisions[plan.scope] ?? 0;
		if (current !== plan.baseRevision) throw new EnvError(ErrorCode.conflictRevision, `scope changed since the plan was created (expected ${plan.baseRevision}, got ${current})`);
		const before = this.state.entries[plan.scope] ?? {};
		const snapshot = this.takeSnapshot(plan.scope, before);
		const next = applyOps(before, plan.ops);
		this.state.entries[plan.scope] = next;
		this.state.revisions[plan.scope] = current + 1;
		delete this.state.plans[planId];
		const keys = plan.ops.map((op) => op.op === "set" ? op.entry.key : op.key);
		this.state.seq += 1;
		this.state.journal.push({
			seq: this.state.seq,
			ts: this.stamp(),
			op: "apply",
			scope: plan.scope,
			before: snapshot,
			after: keys.join(","),
			actor,
			result: "ok",
			warnings: [],
			keys,
			diff: plan.diff
		});
		if (this.state.journal.length > this.config.journalLimit) this.state.journal = this.state.journal.slice(-this.config.journalLimit);
		await this.store.save(this.state);
		this.emit("env/changed", {
			scope: plan.scope,
			keys,
			revision: this.state.revisions[plan.scope],
			op: "apply"
		});
		return {
			scope: plan.scope,
			revision: this.state.revisions[plan.scope] ?? 0,
			applied: plan.ops.filter((op) => op.op === "set").length,
			skipped: 0,
			diff: plan.diff
		};
	}
	emit(name, payload) {
		const ctx = this.ctx;
		try {
			ctx.emit?.(name, payload);
		} catch {}
	}
	takeSnapshot(scope, entries) {
		const ref = `${this.stamp().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
		const snapshot = {
			ref,
			scope,
			revision: this.state.revisions[scope] ?? 0,
			createdAt: this.stamp(),
			entries: structuredClone(entries),
			ledger: structuredClone(this.state.ledgers[scope] ?? {
				managed: {},
				order: []
			})
		};
		this.state.snapshots[ref] = snapshot;
		const refs = Object.values(this.state.snapshots).filter((item) => item.scope === scope).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
		while (refs.length > this.config.maxSnapshots) {
			const oldest = refs.shift();
			if (oldest) delete this.state.snapshots[oldest.ref];
		}
		return ref;
	}
	/** Restore one snapshot. */
	async rollback(ref) {
		await this.ready();
		const snapshot = this.state.snapshots[ref];
		if (!snapshot) throw new EnvError(ErrorCode.snapshotMissing, `snapshot not found: ${ref}`);
		const scope = snapshot.scope;
		const current = this.state.entries[scope] ?? {};
		const diff = this.diffFor(scope, snapshot.entries);
		this.state.entries[scope] = structuredClone(snapshot.entries);
		if (snapshot.ledger) this.state.ledgers[scope] = structuredClone(snapshot.ledger);
		this.state.revisions[scope] = (this.state.revisions[scope] ?? 0) + 1;
		this.state.seq += 1;
		this.state.journal.push({
			seq: this.state.seq,
			ts: this.stamp(),
			op: "rollback",
			scope,
			before: ref,
			after: String(this.state.revisions[scope]),
			actor: "tool:env_rollback",
			result: "ok",
			warnings: [],
			keys: diff.filter((row) => row.action !== "unchanged").map((row) => row.key),
			diff
		});
		await this.store.save(this.state);
		this.emit("env/changed", {
			scope,
			keys: Object.keys(current),
			revision: this.state.revisions[scope],
			op: "rollback"
		});
		return {
			scope,
			revision: this.state.revisions[scope] ?? 0,
			applied: Object.keys(snapshot.entries).length,
			skipped: 0,
			diff
		};
	}
	/** Run diagnostics for one scope or every scope. */
	async diagnose(scope) {
		await this.ready();
		if (scope) return diagnoseScope(this.state, normalizeScopeId(scope));
		return diagnoseAll(this.state);
	}
	/** Remove duplicate PATH segments in one scope. */
	async fixPath(scope) {
		await this.ready();
		const id = normalizeScopeId(scope);
		const entries = this.state.entries[id] ?? {};
		const path = Object.values(entries).find((entry) => keyId(entry.key) === "PATH");
		if (!path) return void 0;
		const seen = /* @__PURE__ */ new Set();
		const next = joinPath(splitPath(path.value).filter((segment) => {
			const key = segment.trim().toLowerCase();
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		}));
		if (next === path.value) return void 0;
		return this.planSet(id, "PATH", next, {
			kind: "path",
			strategy: "replace",
			actor: "tool:env_diagnose"
		});
	}
	/** Export visible values, redacted by default. */
	async export(scope, includeSecrets = false) {
		await this.ready();
		const id = normalizeScopeId(scope);
		const resolved = await this.resolve(id);
		const values = {};
		const refs = {};
		let redacted = false;
		for (const [key, value] of Object.entries(resolved.values)) {
			if (value.secret && !includeSecrets) {
				values[key] = "****";
				redacted = true;
			} else values[key] = value.value;
			if (value.kind === "ref") refs[key] = value.value;
		}
		return {
			scope: id,
			scopes: scopeChain(this.state, id).map((node) => node.id),
			values,
			refs,
			redacted
		};
	}
	/** Raw entry map of one scope, used by providers before writing. */
	async rawEntries(scope) {
		await this.ready();
		return structuredClone(this.state.entries[normalizeScopeId(scope)] ?? {});
	}
	/** Replace one scope's entries after an external provider succeeded. */
	async commitExternal(scope, values) {
		await this.ready();
		const id = normalizeScopeId(scope);
		const entries = {};
		for (const [key, value] of Object.entries(values)) entries[key] = createEntry(key, value, { actor: "provider" });
		this.state.entries[id] = entries;
		this.state.revisions[id] = (this.state.revisions[id] ?? 0) + 1;
		await this.store.save(this.state);
		return this.state.revisions[id] ?? 0;
	}
	/** Resolved values as a plain map, for child-process environments. */
	async resolvedMap(scope) {
		const resolved = await this.resolve(scope);
		const out = {};
		for (const [key, value] of Object.entries(resolved.values)) out[key] = value.value;
		return out;
	}
	/** Release the store; called by the plugin disposer. */
	async dispose() {
		await this.store.close?.();
	}
};
// src/index.ts
/** Plugin name used in logs. */
const name = "dsh-env-core";
/** Mount the engine service. */
function apply(ctx, config) {
	const service = new EnvService(ctx, config);
	ctx.effect(() => () => {
		service.dispose();
	});
	return service.ready();
}
export { Config, EnvError, EnvService, ErrorCode, FileStateStore, KvStateStore, MemoryStateStore, SCOPE_ORDER, apply, applyOps, createEntry, createPlan, createState, defaultDataDir, diagnoseAll, diagnoseScope, diffValues, ensureScope, formatEnvExport, globToRegExp, interpolateValues, isEnvError, isPathKey, isWindowsPlatform, joinPath, keyId, matchProjectScope, mergeLayers, name, normalizeScopeId, normalizeSegment, normalizeState, openKvStore, parseEnvFile, parseScopeId, previewPath, projectMatches, reconcilePath, resolveLayers, scopeChain, scopeRank, splitPath, toDotenv, toYaml, validateKey, validateValue };
