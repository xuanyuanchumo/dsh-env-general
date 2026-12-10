import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync, watch } from "node:fs";
import { basename, dirname, isAbsolute as isAbsolute$1, join, resolve } from "node:path";
import { Service } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { HarnessError } from "@deepseek-ai/dsh-llm";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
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
	checksumRequired: "E_CHECKSUM_REQUIRED",
	archiveUnsafe: "E_ARCHIVE_UNSAFE",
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
function resolveScopeId(state, id) {
	const normalized = normalizeScopeId(id);
	if (normalized === "project" && state.activeProject?.scope) return normalizeScopeId(state.activeProject.scope);
	return normalized;
}
/** Accept `desktop` or `profile:desktop` for an active scope name. */
function qualify(kind, value) {
	const trimmed = value.trim();
	return trimmed.includes(":") ? trimmed : `${kind}:${trimmed}`;
}
/** Ordered ancestry from the weakest existing root to the scope itself. */
function scopeChain(state, id, active = {}) {
	const target = ensureScope(state, resolveScopeId(state, id));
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
	if (target.kind !== "sys" && target.kind !== "user" && target.kind !== "dshGlobal") insert("profile", active.profile);
	if (target.kind === "session" || target.kind === "project") insert("session", active.session);
	return ordered;
}
// src/diagnose.ts
/** Inspect one scope for the four supported conflict classes. */
function diagnoseScope(state, scope, active = {}) {
	const diagnostics = [];
	const chain = scopeChain(state, scope, active);
	const seen = /* @__PURE__ */ new Map();
	for (const node of chain) {
		const entries = state.entries[node.id] ?? {};
		const local = /* @__PURE__ */ new Map();
		for (const entry of Object.values(entries)) {
			const id = keyId(entry.key);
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
function diagnoseAll(state, active = {}) {
	const out = [];
	const seen = /* @__PURE__ */ new Set();
	for (const scope of Object.keys(state.scopes)) for (const diagnostic of diagnoseScope(state, scope, active)) {
		const id = `${diagnostic.code}|${diagnostic.scope}|${diagnostic.key ?? ""}|${diagnostic.message}`;
		if (seen.has(id)) continue;
		seen.add(id);
		out.push(diagnostic);
	}
	return out;
}
// src/plan.ts
const KEY_RE$1 = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_VALUE_BYTES = 32767;
/** Validate and normalize an entry key. */
function validateKey(key) {
	if (!KEY_RE$1.test(key)) throw new EnvError(ErrorCode.valueInvalid, `invalid environment variable name: ${key}`);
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
	for (const op of ops) if (op.op === "set") {
		for (const key of Object.keys(next)) if (key !== op.entry.key && keyId(key) === keyId(op.entry.key)) delete next[key];
		next[op.entry.key] = op.entry;
	} else if (op.exact) delete next[op.key];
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
function createPlan(state, scope, ops, diff, actor, ttlMs = 6e5, ledger) {
	const now = /* @__PURE__ */ new Date();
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
		return text.slice(1, -1);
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
	const env = {};
	let table = "";
	let tableLine = 0;
	const lines = text.split(/\r?\n/u);
	for (let index = 0; index < lines.length; index += 1) {
		const line = index + 1;
		const clean = stripComment(lines[index]).trim();
		if (clean.length === 0) continue;
		if (clean.startsWith("[")) {
			const match = /^\[([A-Za-z][A-Za-z0-9_-]*)\]$/u.exec(clean);
			if (!match) fail(absolute, line, "invalid table header");
			const next = match[1];
			if (next !== "project" && next !== "env") fail(absolute, line, `unsupported table: ${next}`);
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
				project.globs = parseArray(raw, absolute, line).filter((item) => item.trim().length > 0);
				if (project.globs.length > MAX_GLOBS) fail(absolute, line, `globs exceeds ${MAX_GLOBS} entries`);
				continue;
			}
			fail(absolute, line, `unsupported [project] key: ${key}`);
		}
		if (table === "env") {
			if (!KEY_RE.test(key)) fail(absolute, line, `invalid environment variable name: ${key}`);
			if (key in env) fail(absolute, line, `duplicate environment variable: ${key}`);
			if (Object.keys(env).length >= MAX_ENV) fail(absolute, line, `[env] exceeds ${MAX_ENV} entries`);
			env[key] = parseString(raw, absolute, line);
			continue;
		}
		fail(absolute, line, `key ${key} must be inside [project] or [env] (table opened at line ${tableLine})`);
	}
	const root = dirname(absolute);
	const fallback = basename(root) || "project";
	const name = (project.name ?? fallback).trim().replace(/[\\/:*?"<>|]+/gu, "-").replace(/\p{Cc}+/gu, "-").replace(/^-+|-+$/gu, "");
	if (name.length === 0) fail(absolute, 1, "project name is empty after sanitizing");
	return {
		file: absolute,
		root,
		name,
		globs: project.globs ?? [],
		env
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
		if (existsSync(file)) return parseProjectFile(readFileSync(file, "utf8"), file);
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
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
			const watcher = watch(dir, { persistent: false }, (_event, fileName) => {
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
// src/store.ts
/** In-memory blobs for tests and previews. */
var MemoryBlobStore = class {
	entries = /* @__PURE__ */ new Map();
	async put(name, data) {
		this.entries.set(name, data);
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
	async put(name, data) {
		const file = this.pathFor(name);
		await mkdir(dirname(file), {
			recursive: true,
			mode: 448
		});
		const tmp = `${file}.tmp-${randomUUID().slice(0, 8)}`;
		await writeFile(tmp, data, { mode: 384 });
		await rename(tmp, file);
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
		journalSegments: input.journalSegments && typeof input.journalSegments === "object" ? input.journalSegments : {},
		seq: typeof input.seq === "number" ? input.seq : 0,
		activeProject: input.activeProject && typeof input.activeProject === "object" && typeof input.activeProject.scope === "string" && typeof input.activeProject.file === "string" && typeof input.activeProject.cwd === "string" && typeof input.activeProject.activatedAt === "string" ? {
			scope: input.activeProject.scope,
			file: input.activeProject.file,
			cwd: input.activeProject.cwd,
			activatedAt: input.activeProject.activatedAt
		} : void 0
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
	blobs;
	constructor(dataDir = defaultDataDir()) {
		this.file = join(dataDir, "state.json");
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
// src/service.ts
/** Schemastery schema of {@link Config}. */
const Config = Schema.object({
	dataDir: Schema.string(),
	storageBackend: Schema.string().default("json"),
	defaultProjectFile: Schema.string().default(".dshenv.toml"),
	planTtlMs: Schema.natural().default(6e5),
	maxSnapshots: Schema.natural().default(5),
	journalLimit: Schema.natural().default(1e3),
	journalMaxSegments: Schema.natural().default(50),
	journalRetentionDays: Schema.natural().default(30),
	allowSystemWrite: Schema.boolean().default(false),
	activeProfile: Schema.string(),
	activeSession: Schema.string(),
	autoProjectActivation: Schema.boolean().default(true)
});
/** Engine API exposed as `ctx.envCore`. */
var EnvService = class extends Service {
	config;
	store;
	blobs;
	dataDir;
	state;
	now;
	initialized = false;
	initPromise;
	projectWatches = /* @__PURE__ */ new Map();
	journalChecked = false;
	journalDeletes = [];
	/** Session-only human opt-in for machine-wide writes; never persisted. */
	machineWrite = false;
	constructor(ctx, config, deps = {}) {
		super(ctx, "envCore");
		this.config = config;
		this.now = deps.now ?? (() => /* @__PURE__ */ new Date());
		const dataDir = config.dataDir ?? defaultDataDir();
		this.dataDir = dataDir;
		this.store = deps.store ?? new FileStateStore(dataDir);
		this.blobs = this.store.blobs;
		this.initPromise = this.init(deps.store !== void 0, config.storageBackend);
	}
	async init(hasExplicitStore, backendName) {
		if (!hasExplicitStore) {
			const storage = this.ctx.get?.("storage");
			if (storage) {
				const kv = await openKvStore(storage, backendName, this.dataDir);
				if (kv) {
					this.store = kv;
					this.blobs = kv.blobs;
				}
			}
		}
		this.state = await this.store.load();
		let changed = this.purgeSessions();
		if (this.prunePlans()) changed = true;
		if (changed) await this.store.save(this.state);
		this.initialized = true;
	}
	/** Drop plans whose TTL elapsed before this process started. */
	prunePlans() {
		const now = this.now().getTime();
		let removed = false;
		for (const [planId, plan] of Object.entries(this.state.plans)) {
			const expires = Date.parse(plan.expiresAt);
			if (Number.isFinite(expires) && expires < now) {
				delete this.state.plans[planId];
				removed = true;
			}
		}
		return removed;
	}
	/** Active named scopes configured for this mount. */
	activeScopes() {
		return {
			profile: this.config.activeProfile,
			session: this.config.activeSession
		};
	}
	/** Resolve the public `project` alias against the active project marker. */
	scopeId(scope) {
		return resolveScopeId(this.state, scope);
	}
	/**
	* Session scopes are process-local by contract. Drop any that survived a
	* previous process before the engine becomes visible.
	*/
	purgeSessions() {
		let removed = false;
		for (const [id, node] of Object.entries(this.state.scopes)) {
			if (node.kind !== "session") continue;
			delete this.state.scopes[id];
			delete this.state.entries[id];
			delete this.state.revisions[id];
			delete this.state.ledgers[id];
			for (const planId of Object.keys(this.state.plans)) if (this.state.plans[planId]?.scope === id) delete this.state.plans[planId];
			for (const [ref, snapshot] of Object.entries(this.state.snapshots)) if (snapshot.scope === id) delete this.state.snapshots[ref];
			removed = true;
		}
		return removed;
	}
	/** Resolve after the state document is loaded. */
	async ready() {
		await this.initPromise;
		if (!this.initialized) throw new EnvError(ErrorCode.stateInconsistent, "engine failed to initialize");
		const sys = ensureScope(this.state, "sys");
		sys.readOnly = !this.machineWriteAllowed();
		this.validateJournal();
	}
	/** Whether machine-level writes are allowed in this session (panel opt-in only). */
	machineWriteAllowed() {
		return this.machineWrite === true;
	}
	/** Whether the session-only panel opt-in is active. */
	machineWriteEnabled() {
		return this.machineWrite === true;
	}
	/**
	* Toggle the session-only machine-write opt-in. The panel calls this only
	* after an explicit human confirmation and elevation check; no tool exposes
	* it, and restarting the process always returns to the default-off state.
	*/
	async setMachineWriteEnabled(enabled) {
		await this.ready();
		const next = enabled === true;
		if (this.machineWrite !== next) {
			this.machineWrite = next;
			this.state.revisions["sys"] = (this.state.revisions["sys"] ?? 0) + 1;
		}
		const sys = ensureScope(this.state, "sys");
		sys.readOnly = !this.machineWriteAllowed();
		return { enabled: this.machineWrite };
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
		const id = this.scopeId(scope);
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
	/** Read the nearest `.dshenv.toml` without changing state. */
	async discoverProject(cwd, fileName = this.config.defaultProjectFile) {
		await this.ready();
		return discoverProjectFile(cwd, fileName);
	}
	/**
	* Describe what activating the nearest marker would change, without binding
	* the project, writing entries, starting a watcher or touching
	* `activeProject`. The panel uses this to show a diff before committing.
	*/
	async previewProjectActivation(cwd, options = {}) {
		await this.ready();
		const normalized = resolve(cwd);
		const found = await this.discoverProject(normalized, options.fileName);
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
		const existing = this.state.scopes[scopeId];
		const entries = this.state.entries[scopeId] ?? {};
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
		if (existing?.origin && !this.sameProjectRoot(existing.origin, found.root)) conflict = `project:${found.name} is already bound to ${existing.origin}; change [project].name in ${found.file}`;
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
			active: this.state.activeProject?.scope === scopeId,
			conflict,
			managed,
			set,
			unset,
			manual
		};
	}
	/**
	* Bind the scope described by the nearest marker and copy its `[env]` entries
	* into the project scope. Only project configuration is written; the OS is
	* not touched. `apply:false` returns the plan without committing it.
	*/
	async activateProject(cwd, options = {}) {
		await this.ready();
		const found = await this.discoverProject(cwd, options.fileName);
		if (!found) throw new EnvError(ErrorCode.valueInvalid, `no ${options.fileName ?? this.config.defaultProjectFile} found from ${cwd}`);
		const scopeId = normalizeScopeId(`project:${found.name}`);
		const existing = this.state.scopes[scopeId];
		const sameOrigin = existing?.origin && (isWindowsPlatform() ? resolve(existing.origin).toLowerCase() === found.root.toLowerCase() : resolve(existing.origin) === found.root);
		if (existing?.origin && !sameOrigin) throw new EnvError(ErrorCode.stateInconsistent, `project:${found.name} is already bound to ${existing.origin}; change [project].name in ${found.file}`);
		const node = await this.bindProject(found.name, found.root, found.globs);
		let plan;
		let applied;
		const enabled = Object.keys(found.env);
		const previousManaged = existing?.managed ?? Object.values(this.state.entries[scopeId] ?? {}).filter((entry) => entry.updatedBy === "project-file").map((entry) => entry.key);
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
			plan = await this.planOps(node.id, ops, "project-file");
			if (options.apply !== false) applied = await this.apply(plan.id, "project-file");
		}
		if (options.apply !== false) {
			const stored = ensureScope(this.state, node.id);
			stored.managed = enabled;
			await this.store.save(this.state);
		}
		const active = {
			scope: node.id,
			file: found.file,
			cwd: resolve(cwd),
			activatedAt: this.now().toISOString()
		};
		this.state.activeProject = active;
		await this.store.save(this.state);
		if (options.watch !== false) await this.watchProject(cwd, {
			fileName: options.fileName,
			apply: options.apply !== false
		});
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
	async watchProject(cwd, options = {}) {
		await this.ready();
		const root = resolve(cwd);
		const fileName = options.fileName ?? this.config.defaultProjectFile;
		const existing = this.projectWatches.get(root);
		if (existing) {
			const found = await this.discoverProject(root, fileName);
			return {
				cwd: root,
				file: found,
				root: found?.root,
				watching: true,
				directories: [...existing.directories],
				reused: true
			};
		}
		const handle = watchProjectDirs(root, {
			fileName,
			debounceMs: options.debounceMs,
			onChange: (changed) => {
				this.refreshProject(changed, {
					fileName,
					apply: options.apply !== false
				});
			}
		});
		this.projectWatches.set(root, handle);
		const found = await this.discoverProject(root, fileName);
		return {
			cwd: root,
			file: found,
			root: found?.root,
			watching: true,
			directories: [...handle.directories],
			reused: false
		};
	}
	/** Stop watching one directory. Returns false when no watcher was installed. */
	async unwatchProject(cwd) {
		await this.ready();
		const root = resolve(cwd);
		const handle = this.projectWatches.get(root);
		if (!handle) return {
			cwd: root,
			watching: false,
			removed: false
		};
		handle.close();
		this.projectWatches.delete(root);
		return {
			cwd: root,
			watching: false,
			removed: true
		};
	}
	/** Clear the active project without deleting its scope or entries. */
	async deactivateProject() {
		await this.ready();
		const active = this.state.activeProject;
		if (!active) return false;
		await this.unwatchProject(active.cwd);
		delete this.state.activeProject;
		await this.store.save(this.state);
		return true;
	}
	/**
	* Align the active project with one host working directory. A marker found
	* from `cwd` activates the project; leaving every marker clears the active
	* project while keeping the project scope for later reuse. This method never
	* throws for a missing marker, so a host pre-step hook can call it directly.
	*/
	async syncProjectDirectory(cwd, options = {}) {
		await this.ready();
		const normalized = resolve(cwd);
		const found = await this.discoverProject(normalized, options.fileName);
		const active = this.state.activeProject;
		if (!found) {
			if (!active) return {
				action: "none",
				cwd: normalized
			};
			await this.deactivateProject();
			return {
				action: "deactivated",
				cwd: normalized,
				previous: structuredClone(active)
			};
		}
		if (active && this.sameProjectRoot(dirname(active.file), found.root)) return {
			action: "unchanged",
			cwd: normalized,
			active: structuredClone(active),
			file: found
		};
		const result = await this.activateProject(normalized, {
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
	sameProjectRoot(left, right) {
		return isWindowsPlatform() ? resolve(left).toLowerCase() === resolve(right).toLowerCase() : resolve(left) === resolve(right);
	}
	async refreshProject(cwd, options) {
		try {
			if (!await this.discoverProject(cwd, options.fileName)) {
				const active = this.state.activeProject;
				if (active && this.sameProjectRoot(active.cwd, resolve(cwd))) await this.deactivateProject();
				this.emit("env/projectMissing", { cwd: resolve(cwd) });
				return;
			}
			const result = await this.activateProject(cwd, {
				fileName: options.fileName,
				apply: options.apply !== false,
				watch: false
			});
			this.emit("env/projectActivated", result.active);
		} catch (error) {
			this.emit("env/projectError", {
				cwd: resolve(cwd),
				message: error instanceof Error ? error.message : String(error)
			});
		}
	}
	/** Last project activated from a marker file. */
	async currentProject() {
		await this.ready();
		const active = this.state.activeProject ? structuredClone(this.state.activeProject) : void 0;
		if (!active) return {};
		const node = this.state.scopes[active.scope];
		const file = await this.discoverProject(active.cwd);
		return {
			active,
			project: node ? structuredClone(node) : void 0,
			file
		};
	}
	/** Resolve every visible value of a scope. */
	async resolve(scope, windows) {
		await this.ready();
		const id = this.scopeId(scope);
		const merged = resolveLayers(scopeChain(this.state, id, this.activeScopes()).map((node) => ({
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
		const id = this.scopeId(scope);
		ensureScope(this.state, id);
		const normalizedPrefix = options.prefix ? keyId(options.prefix) : void 0;
		const all = Object.values(this.state.entries[id] ?? {}).filter((entry) => normalizedPrefix ? keyId(entry.key).startsWith(normalizedPrefix) : true).sort((a, b) => a.key.localeCompare(b.key));
		const requested = options.limit ?? 200;
		const limit = Number.isFinite(requested) ? Math.max(0, Math.trunc(requested)) : 200;
		const sliced = all.slice(0, limit);
		const entries = sliced.map((entry) => this.toView(entry, options.reveal === true));
		return {
			scope: id,
			revision: this.state.revisions[id] ?? 0,
			entries,
			total: all.length,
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
		const id = this.scopeId(scope);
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
		return scopeChain(this.state, id, this.activeScopes()).map((node) => ({
			scope: node.id,
			entries: this.state.entries[node.id] ?? {}
		}));
	}
	diffFor(scope, nextEntries) {
		const chain = scopeChain(this.state, scope, this.activeScopes());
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
		this.prunePlans();
		this.state.plans[plan.id] = plan;
	}
	/** Drop a staged plan without touching entries; returns whether it existed. */
	async discardPlan(planId) {
		await this.ready();
		if (!(planId in this.state.plans)) return false;
		delete this.state.plans[planId];
		await this.store.save(this.state);
		return true;
	}
	/** Stage one entry write; returns a plan that must be applied. */
	async planSet(scope, key, value, options = {}) {
		await this.ready();
		const id = this.scopeId(scope);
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
		const id = this.scopeId(scope);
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
		const id = this.scopeId(scope);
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
	/** Snapshots, newest first. Payloads are hydrated from their blobs. */
	async snapshots(scope) {
		await this.ready();
		const id = scope ? this.scopeId(scope) : void 0;
		const rows = Object.values(this.state.snapshots).filter((snapshot) => id ? snapshot.scope === id : true).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
		return Promise.all(rows.map(async (snapshot) => {
			return await this.readSnapshot(snapshot.ref, false) ?? {
				...snapshot,
				entries: {}
			};
		}));
	}
	/** Ledger of PATH segments managed in one scope. */
	async ledger(scope) {
		await this.ready();
		return structuredClone(this.state.ledgers[this.scopeId(scope)] ?? {
			managed: {},
			order: []
		});
	}
	/** Stage several entry writes in one revision-safe plan. */
	async planBatch(scope, values, options = {}) {
		await this.ready();
		const id = this.scopeId(scope);
		if (ensureScope(this.state, id).readOnly) throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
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
			const previous = this.state.ledgers[id] ?? {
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
		const nextEntries = applyOps(this.state.entries[id] ?? {}, ops);
		const diff = this.diffFor(id, nextEntries);
		const plan = createPlan(this.state, id, ops, diff, options.actor ?? "tool:env_set", this.config.planTtlMs, ledger);
		this.savePlan(plan);
		await this.store.save(this.state);
		return plan;
	}
	/** Stage an arbitrary set of validated operations in one revision-safe plan. */
	async planOps(scope, ops, actor = "tool:env_fix", ledger) {
		await this.ready();
		const id = this.scopeId(scope);
		if (ensureScope(this.state, id).readOnly) throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
		const nextEntries = applyOps(this.state.entries[id] ?? {}, ops);
		const diff = this.diffFor(id, nextEntries);
		const plan = createPlan(this.state, id, ops, diff, actor, this.config.planTtlMs, ledger);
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
		const id = this.scopeId(scope);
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
					key: entry.key,
					exact: true
				});
				actions.push(`remove case-duplicate key ${entry.key} (keeping ${first})`);
			} else seen.set(normalized, entry.key);
		}
		const pathEntry = Object.values(entries).find((entry) => keyId(entry.key) === "PATH");
		const ledger = structuredClone(this.state.ledgers[id] ?? {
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
			plan: await this.planOps(id, ops, "tool:env_fix", nextLedger),
			actions
		};
	}
	/** Combine archived segments with the live journal window, sorted by seq. */
	allJournal() {
		return [...Object.values(this.state.journalSegments ?? {}).flatMap((segment) => segment.records ?? []), ...this.state.journal].sort((left, right) => left.seq - right.seq);
	}
	/** Fail fast when persisted records skip a sequence number. */
	validateJournal() {
		if (this.journalChecked) return;
		let previous;
		for (const record of this.allJournal()) {
			if (previous !== void 0 && record.seq !== previous + 1) throw new EnvError(ErrorCode.journalGap, `journal gap: expected seq ${previous + 1}, found ${record.seq}`);
			previous = record.seq;
		}
		this.journalChecked = true;
	}
	/** Append one record and move the oldest window into an immutable segment. */
	appendJournal(record) {
		const last = this.allJournal().at(-1);
		if (last && record.seq !== last.seq + 1) throw new EnvError(ErrorCode.journalGap, `journal gap: expected seq ${last.seq + 1}, got ${record.seq}`);
		this.state.journal.push(record);
		this.segmentJournal();
	}
	segmentJournal() {
		const limit = Math.max(1, this.config.journalLimit);
		while (this.state.journal.length > limit) {
			const moved = this.state.journal.splice(0, this.state.journal.length - limit);
			const first = moved[0];
			const last = moved.at(-1);
			if (!first || !last) return;
			const segments = this.state.journalSegments ??= {};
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
		this.pruneJournalSegments();
	}
	/** Drop archived segments beyond the count/age window; queue their files. */
	pruneJournalSegments() {
		const segments = Object.values(this.state.journalSegments ?? {}).sort((a, b) => a.from - b.from);
		const max = Math.max(1, this.config.journalMaxSegments);
		const cutoff = this.config.journalRetentionDays > 0 ? this.now().getTime() - this.config.journalRetentionDays * 864e5 : void 0;
		const drop = (segment) => {
			if (segment.file) this.journalDeletes.push(segment.file);
			delete this.state.journalSegments?.[segment.id];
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
	async flushJournal() {
		this.pruneJournalSegments();
		if (this.blobs) for (const segment of Object.values(this.state.journalSegments ?? {})) {
			if (segment.file || !segment.records || segment.records.length === 0) continue;
			try {
				const name = `journal/${segment.id}.ndjson`;
				await this.blobs.put(name, segment.records.map((row) => JSON.stringify(row)).join("\n"));
				segment.file = name;
				segment.count = segment.records.length;
			} catch {}
		}
		await this.deleteJournalFiles();
	}
	async deleteJournalFiles() {
		if (!this.blobs) {
			this.journalDeletes.length = 0;
			return;
		}
		for (const name of this.journalDeletes.splice(0)) try {
			await this.blobs.delete(name);
		} catch {}
	}
	/** Recent audit records, newest first. Archived segments remain visible. */
	async journal(options = {}) {
		await this.ready();
		const scope = options.scope ? this.scopeId(options.scope) : void 0;
		const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
		const all = this.allJournal().filter((record) => (scope ? record.scope === scope || record.scope.startsWith(`${scope}:`) : true) && (options.op ? record.op === options.op : true));
		const byOp = {};
		const byScope = {};
		for (const record of this.allJournal()) {
			byOp[record.op] = (byOp[record.op] ?? 0) + 1;
			byScope[record.scope] = (byScope[record.scope] ?? 0) + 1;
		}
		return {
			records: all.slice(-limit).reverse(),
			total: all.length,
			summary: {
				byOp,
				byScope,
				lastAt: this.allJournal().at(-1)?.ts
			}
		};
	}
	/** Stage a PATH rewrite that replaces managed segments. */
	async planPath(scope, value, managed, order, actor = "tool:runtime_use") {
		await this.ready();
		const id = this.scopeId(scope);
		if (ensureScope(this.state, id).readOnly) throw new EnvError(ErrorCode.scopeNotWritable, `scope ${id} is read-only`);
		const entry = createEntry("PATH", value, {
			kind: "path",
			strategy: "replace",
			actor
		});
		const previous = this.state.ledgers[id] ?? {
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
		const nextEntries = applyOps(this.state.entries[id] ?? {}, [{
			op: "set",
			entry
		}]);
		const diff = this.diffFor(id, nextEntries);
		const plan = createPlan(this.state, id, [{
			op: "set",
			entry
		}], diff, actor, this.config.planTtlMs, ledger);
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
		const snapshot = await this.prepareSnapshot(plan.scope, before);
		const next = applyOps(before, plan.ops);
		this.state.entries[plan.scope] = next;
		this.state.revisions[plan.scope] = current + 1;
		if (plan.ledger) this.state.ledgers[plan.scope] = plan.ledger;
		delete this.state.plans[planId];
		const keys = plan.ops.map((op) => op.op === "set" ? op.entry.key : op.key);
		this.state.seq += 1;
		this.appendJournal({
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
		await this.flushJournal();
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
			diff: plan.diff,
			snapshotRef: snapshot
		};
	}
	emit(name, payload) {
		const ctx = this.ctx;
		try {
			ctx.emit?.(name, payload);
		} catch {}
	}
	snapshotBlob(snapshot) {
		return `snapshots/${snapshot.digest ?? snapshot.ref}.json`;
	}
	async readSnapshot(ref, required = true) {
		const snapshot = this.state.snapshots[ref];
		if (!snapshot) {
			if (!required) return void 0;
			throw new EnvError(ErrorCode.snapshotMissing, `snapshot not found: ${ref}`);
		}
		if (snapshot.entries) return structuredClone(snapshot);
		if (!this.blobs) {
			if (!required) return void 0;
			throw new EnvError(ErrorCode.snapshotMissing, `snapshot payload is unavailable: ${ref}`);
		}
		const text = await this.blobs.get(this.snapshotBlob(snapshot));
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
	async prepareSnapshot(scope, entries) {
		const ledger = structuredClone(this.state.ledgers[scope] ?? {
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
		const existing = this.state.snapshots[ref];
		if (existing) {
			if (existing.entries) return ref;
			if (this.blobs && await this.blobs.get(this.snapshotBlob(existing)) !== void 0) return ref;
		}
		const createdAt = this.stamp();
		const base = {
			ref,
			digest,
			scope,
			revision: this.state.revisions[scope] ?? 0,
			createdAt,
			keyCount: Object.keys(entries).length,
			ledger
		};
		if (this.blobs) {
			await this.blobs.put(this.snapshotBlob(base), JSON.stringify({
				entries,
				ledger
			}));
			this.state.snapshots[ref] = base;
		} else this.state.snapshots[ref] = {
			...base,
			entries: structuredClone(entries)
		};
		const refs = Object.values(this.state.snapshots).filter((item) => item.scope === scope).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
		while (refs.length > this.config.maxSnapshots) {
			const oldest = refs.shift();
			if (oldest) delete this.state.snapshots[oldest.ref];
		}
		await this.collectSnapshotBlobs();
		return ref;
	}
	/** Delete snapshot blobs that no scope metadata references any more. */
	async collectSnapshotBlobs() {
		if (!this.blobs) return;
		try {
			const referenced = new Set(Object.values(this.state.snapshots).map((snapshot) => `snapshots/${snapshot.digest ?? snapshot.ref}.json`));
			for (const name of await this.blobs.list("snapshots")) if (!referenced.has(name)) await this.blobs.delete(name);
		} catch {}
	}
	/** Restore one snapshot. */
	async rollback(ref, actor = "tool:env_rollback") {
		await this.ready();
		const snapshot = await this.readSnapshot(ref, true);
		const entries = snapshot.entries ?? {};
		const scope = snapshot.scope;
		const current = this.state.entries[scope] ?? {};
		const diff = this.diffFor(scope, entries);
		this.state.entries[scope] = structuredClone(entries);
		if (snapshot.ledger) this.state.ledgers[scope] = structuredClone(snapshot.ledger);
		this.state.revisions[scope] = (this.state.revisions[scope] ?? 0) + 1;
		this.state.seq += 1;
		this.appendJournal({
			seq: this.state.seq,
			ts: this.stamp(),
			op: "rollback",
			scope,
			before: ref,
			after: String(this.state.revisions[scope]),
			actor,
			result: "ok",
			warnings: [],
			keys: diff.filter((row) => row.action !== "unchanged").map((row) => row.key),
			diff
		});
		await this.flushJournal();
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
			applied: Object.keys(entries).length,
			skipped: 0,
			diff
		};
	}
	/** Run diagnostics for one scope or every scope. */
	async diagnose(scope) {
		await this.ready();
		if (scope) return diagnoseScope(this.state, this.scopeId(scope), this.activeScopes());
		return diagnoseAll(this.state, this.activeScopes());
	}
	/** Remove duplicate PATH segments in one scope. */
	async fixPath(scope) {
		await this.ready();
		const id = this.scopeId(scope);
		const entries = this.state.entries[id] ?? {};
		const path = Object.values(entries).find((entry) => keyId(entry.key) === "PATH");
		if (!path) return void 0;
		const windows = isWindowsPlatform();
		const seen = /* @__PURE__ */ new Set();
		const next = joinPath(splitPath(path.value).filter((segment) => {
			const key = normalizeSegment(segment, windows);
			if (!key || seen.has(key)) return false;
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
		const id = this.scopeId(scope);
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
			scopes: scopeChain(this.state, id, this.activeScopes()).map((node) => node.id),
			values,
			refs,
			redacted
		};
	}
	/** Raw entry map of one scope, used by providers before writing. */
	async rawEntries(scope) {
		await this.ready();
		return structuredClone(this.state.entries[this.scopeId(scope)] ?? {});
	}
	/** Replace one scope's entries after an external provider succeeded. */
	async commitExternal(scope, values) {
		await this.ready();
		const id = this.scopeId(scope);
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
	/** Release the store and all project watchers; called by the plugin disposer. */
	async dispose() {
		for (const handle of this.projectWatches.values()) handle.close();
		this.projectWatches.clear();
		await this.store.close?.();
	}
};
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
	const handler = (payload, next) => {
		const session = payload.agent?.session;
		if (!session || typeof session !== "object") return next();
		let cwd;
		try {
			cwd = directory.get(session);
		} catch (error) {
			host.logger?.warn(`dsh-env: working directory read failed: ${String(error)}`);
			return next();
		}
		if (!cwd || seen.get(session) === cwd) return next();
		seen.set(session, cwd);
		return Promise.resolve().then(() => service.syncProjectDirectory(cwd)).catch((error) => {
			host.logger?.warn(`dsh-env: project auto activation failed for ${cwd}: ${String(error)}`);
		}).then(() => next());
	};
	host.on("agent/pre-step", handler);
	return true;
}
/** Mount the engine service. */
function apply(ctx, config) {
	const service = new EnvService(ctx, config);
	mountProjectAutoActivation(ctx, service, { enabled: config.autoProjectActivation !== false });
	ctx.effect(() => () => {
		service.dispose();
	});
	return service.ready();
}
export { Config, EnvError, EnvService, ErrorCode, FileBlobStore, FileStateStore, KvStateStore, MemoryBlobStore, MemoryStateStore, SCOPE_ORDER, apply, applyOps, createEntry, createPlan, createState, defaultDataDir, diagnoseAll, diagnoseScope, diffValues, discoverProjectFile, ensureScope, formatEnvExport, globToRegExp, interpolateValues, isEnvError, isPathKey, isWindowsPlatform, joinPath, keyId, matchProjectScope, mergeLayers, mountProjectAutoActivation, name, normalizeScopeId, normalizeSegment, normalizeState, openKvStore, parseEnvFile, parseProjectFile, parseScopeId, previewPath, projectMatches, reconcilePath, resolveLayers, resolveScopeId, scopeChain, scopeRank, splitPath, toDotenv, toYaml, validateKey, validateValue, watchProjectDirs };
