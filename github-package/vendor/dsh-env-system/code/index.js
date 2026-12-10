import { Service } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { EnvError, ErrorCode } from "dsh-env-core";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
// src/posix.ts
const BEGIN = "# >>> dsh-env-general >>>";
const END = "# <<< dsh-env-general <<<";
/** File that carries the managed block. */
function posixProfilePath() {
	return join(homedir(), ".profile");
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
function splitBlock(text) {
	const lines = text.split("\n");
	const begin = lines.findIndex((line) => line.trim() === BEGIN);
	const end = begin === -1 ? -1 : lines.findIndex((line, index) => index > begin && line.trim() === END);
	if (begin === -1 || end === -1) return {
		before: lines,
		values: {},
		after: [],
		found: false
	};
	const values = {};
	for (const line of lines.slice(begin + 1, end)) {
		const match = line.match(/^\s*export\s+([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
		if (match?.[1] && match[2] !== void 0) values[match[1]] = decodeShellWord(match[2]);
	}
	return {
		before: lines.slice(0, begin),
		values,
		after: lines.slice(end + 1),
		found: true
	};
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
/** Merge set/unset operations into the managed block and rewrite the profile. */
async function writePosix(changes, file = posixProfilePath()) {
	let text = "";
	try {
		text = await readFile(file, "utf8");
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	const block = splitBlock(text);
	const values = {
		...block.values,
		...changes.set
	};
	for (const key of changes.unset) delete values[key];
	const lines = [...block.before];
	if (lines.length > 0 && lines[lines.length - 1]?.trim() !== "") lines.push("");
	if (Object.keys(values).length > 0) {
		lines.push(BEGIN);
		for (const [key, value] of Object.entries(values)) lines.push(`export ${key}=${key === "PATH" ? shellWord(value) : shellQuote(value)}`);
		lines.push(END);
	}
	if (block.after.length > 0) {
		if (lines[lines.length - 1]?.trim() !== "") lines.push("");
		lines.push(...block.after);
	}
	await mkdir(dirname(file), { recursive: true });
	const tmp = `${file}.tmp-${randomUUID().slice(0, 8)}`;
	await writeFile(tmp, lines.join("\n"), { mode: 384 });
	await chmod(tmp, 384);
	await rename(tmp, file);
	const after = await readPosix(file);
	for (const [key, value] of Object.entries(changes.set)) if (after[key] !== value) throw new EnvError(ErrorCode.verifyFailed, `profile read-back mismatch for ${key}`);
	for (const key of changes.unset) if (key in after) throw new EnvError(ErrorCode.verifyFailed, `profile still contains ${key} after removal`);
}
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
// src/windows.ts
const execFileAsync = promisify(execFile);
/** Registry roots per scope. */
const REGISTRY_PATHS = {
	user: "HKCU\\Environment",
	sys: "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment"
};
function cleanEnv() {
	const env = { ...process.env };
	for (const key of Object.keys(env)) if (/(key|secret|token|password)/i.test(key)) delete env[key];
	return env;
}
/** Map `reg.exe` failures to stable plugin error codes. */
function classifyRegistryError(error) {
	const err = error;
	const text = `${err.stderr ?? ""} ${err.message ?? ""}`;
	if (/拒绝访问|Access is denied|access denied|0x5\b/i.test(text)) return new EnvError(ErrorCode.elevationRequired, "writing this scope requires elevation");
	return new EnvError(ErrorCode.providerFailed, `registry operation failed: ${text.trim()}`);
}
async function reg(args) {
	try {
		const { stdout } = await execFileAsync("reg.exe", args, {
			windowsHide: true,
			env: cleanEnv(),
			timeout: 15e3
		});
		return stdout;
	} catch (error) {
		throw classifyRegistryError(error);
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
/** Registry value type used when writing one environment value. */
function registryValueType(value) {
	return value.includes("%") ? "REG_EXPAND_SZ" : "REG_SZ";
}
/** Parse the output of `reg query` for one environment key. */
function parseRegQuery(stdout) {
	const values = {};
	for (const line of stdout.split(/\r?\n/)) {
		const match = line.match(/^\s{4}(.+?)\s{4}(REG_[A-Z_]+)\s{4}([\s\S]*)$/);
		if (!match) continue;
		const [, name, , value] = match;
		if (!name || value === void 0) continue;
		values[name] = value;
	}
	return values;
}
/** Read one registry scope as a plain map. */
async function readWindows(scope, run = reg) {
	return parseRegQuery(await run(["query", REGISTRY_PATHS[scope]]));
}
/** Apply set/unset operations to one registry scope and verify the result. */
async function writeWindows(scope, changes, run = reg) {
	const root = REGISTRY_PATHS[scope];
	for (const [key, value] of Object.entries(changes.set)) await run([
		"add",
		root,
		"/v",
		key,
		"/t",
		registryValueType(value),
		"/d",
		value,
		"/f"
	]);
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
	const after = await readWindows(scope, run);
	const afterNames = new Map(Object.keys(after).map((name) => [name.toLowerCase(), name]));
	for (const [key, value] of Object.entries(changes.set)) if ((after[afterNames.get(key.toLowerCase()) ?? key] ?? "") !== value) throw new EnvError(ErrorCode.verifyFailed, `registry read-back mismatch for ${key}`);
	for (const key of changes.unset) if (afterNames.has(key.toLowerCase())) throw new EnvError(ErrorCode.verifyFailed, `registry still contains ${key} after removal`);
}
// src/service.ts
/** Schemastery schema of {@link Config}. */
const Config = Schema.object({
	allowSystemWrite: Schema.boolean().default(false),
	pathLedger: Schema.boolean().default(true),
	sanitizeEnv: Schema.boolean().default(true)
});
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
/**
* OS values are line-oriented: shell profile blocks split on newlines and
* `reg.exe` arguments cannot carry control bytes safely. Reject them here so a
* stored project value can still contain text, while an OS mirror fails before
* any partial write.
*/
function assertSafeWrite(changes) {
	for (const [key, value] of Object.entries(changes.set)) for (const char of value) {
		const code = char.codePointAt(0);
		if (code >= 32 && code !== 127) continue;
		const hex = code.toString(16).toUpperCase().padStart(2, "0");
		throw new EnvError(ErrorCode.valueInvalid, `value for ${key} contains control character 0x${hex}; OS values must be single-line`);
	}
}
/** System provider API exposed as `ctx.envSystem`. */
var EnvSystemService = class extends Service {
	config;
	deps;
	constructor(ctx, config, deps = {}) {
		super(ctx, "envSystem");
		this.config = config;
		this.deps = {
			platform: deps.platform ?? process.platform,
			readWindows: deps.readWindows ?? readWindows,
			writeWindows: deps.writeWindows ?? writeWindows,
			readPosix: deps.readPosix ?? readPosix,
			writePosix: deps.writePosix ?? writePosix,
			isElevated: deps.isElevated ?? isElevatedWindows
		};
	}
	/**
	* The registry is writable only when a human enabled the session-only panel
	* opt-in on the core service. The provider never turns this on by itself;
	* the legacy `allowSystemWrite` config key is accepted but ignored.
	*/
	machineAllowed() {
		return (this.ctx.get?.("envCore"))?.machineWriteAllowed?.() === true;
	}
	/** Whether this process has the OS privilege needed for machine writes. */
	async isElevated() {
		if (this.deps.platform !== "win32") return typeof process.getuid === "function" && process.getuid() === 0;
		return this.deps.isElevated();
	}
	/** Platform and supported scopes. */
	capabilities() {
		const windows = this.deps.platform === "win32";
		return {
			platform: this.deps.platform,
			reads: windows ? ["user", "sys"] : ["user"],
			writes: windows ? this.machineAllowed() ? ["user", "sys"] : ["user"] : ["user"]
		};
	}
	/** Read one OS scope. */
	async read(scope) {
		if (this.deps.platform === "win32") return this.deps.readWindows(scope);
		if (scope === "sys") throw new EnvError(ErrorCode.scopeNotWritable, "system scope is not supported on this platform");
		return this.deps.readPosix();
	}
	/** Apply changes to one OS scope and verify them. */
	async write(scope, changes) {
		if (scope === "sys" && !this.machineAllowed()) throw new EnvError(ErrorCode.scopeNotWritable, "system scope is disabled; enable machine writes from the panel in an elevated DSH process");
		if (this.deps.platform !== "win32" && scope === "sys") throw new EnvError(ErrorCode.scopeNotWritable, "system scope is not supported on this platform");
		assertSafeWrite(changes);
		const before = await this.read(scope);
		try {
			await this.writeRaw(scope, changes);
		} catch (error) {
			const restore = restoreChanges(changes, before, this.deps.platform === "win32");
			try {
				await this.writeRaw(scope, restore);
			} catch (rollbackError) {
				const first = messageOf(error);
				const second = messageOf(rollbackError);
				throw new EnvError(ErrorCode.providerFailed, `OS write failed (${first}); automatic restore also failed (${second}). Inspect the scope before retrying.`, { cause: error });
			}
			const code = error instanceof EnvError ? error.code : ErrorCode.providerFailed;
			throw new EnvError(code, `${messageOf(error)}; previous values were restored`, { cause: error });
		}
	}
	async writeRaw(scope, changes) {
		if (this.deps.platform === "win32") {
			await this.deps.writeWindows(scope, changes);
			return;
		}
		await this.deps.writePosix(changes);
	}
	/** Sanitized copy of the current process environment. */
	childEnv() {
		return this.config.sanitizeEnv ? sanitizeEnv() : { ...process.env };
	}
};
// src/sync.ts
function normalizeKey(key) {
	return process.platform === "win32" ? key.toLowerCase() : key;
}
function scopeKind(scope) {
	const kind = scope.split(":", 1)[0];
	return kind === "user" || kind === "sys" ? kind : void 0;
}
/**
* Push changed keys of a user or system scope into the OS environment.
* Project, session and profile scopes stay inside the plugin state.
*/
async function syncSystemScope(system, scope, changes) {
	const kind = scopeKind(scope);
	if (!kind) return void 0;
	if (system.capabilities && !system.capabilities().writes.includes(kind)) return {
		scope: kind,
		written: false,
		set: [],
		unset: [],
		reason: kind === "sys" ? "sys writes disabled or need elevation" : "user writes disabled"
	};
	const current = await system.read(kind);
	const actual = /* @__PURE__ */ new Map();
	for (const key of Object.keys(current)) actual.set(normalizeKey(key), key);
	const set = {};
	const unset = /* @__PURE__ */ new Set();
	for (const change of changes) {
		const existing = actual.get(normalizeKey(change.key));
		if (change.value === void 0) {
			if (existing) unset.add(existing);
			delete set[existing ?? change.key];
			continue;
		}
		unset.delete(existing ?? change.key);
		const target = existing ?? change.key;
		if (current[target] !== change.value) set[target] = change.value;
	}
	const keys = Object.keys(set);
	if (keys.length === 0 && unset.size === 0) return {
		scope: kind,
		written: false,
		set: [],
		unset: []
	};
	await system.write(kind, {
		set,
		unset: [...unset]
	});
	return {
		scope: kind,
		written: true,
		set: keys,
		unset: [...unset]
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
/** Mount the system provider service. */
function apply(ctx, config) {
	new EnvSystemService(ctx, config);
}
export { Config, EnvSystemService, REGISTRY_PATHS, apply, classifyRegistryError, isElevatedWindows, isSecretName, name, parseRegQuery, posixProfilePath, readPosix, readWindows, registryValueType, sanitizeEnv, syncSystemScope, syncUserScope, writePosix, writeWindows };
