import { Service } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { EnvError, ErrorCode } from "dsh-env-core";
import { access, chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { constants } from "node:fs";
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
	"[void][DshEnvBroadcast.Native]::SendMessageTimeout([IntPtr]0xffff,0x001A,[UIntPtr]::Zero,$channel,2,5000,[ref]$result)"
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
		timeout: 8e3,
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
async function writeWindows(scope, changes, run = reg, broadcast) {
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
	if (broadcast && (Object.keys(changes.set).length > 0 || changes.unset.length > 0)) try {
		await broadcast(ENVIRONMENT_BROADCAST_CHANNEL);
	} catch {}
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
/** Candidate shell rc files, in the order a login shell would source them. */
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
	for (const line of text.split(/\r?\n/u)) {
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
function messageOf$2(error) {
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
			reason: messageOf$2(error),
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
	const readProfile = deps.readProfile ?? readPosix;
	const readShell = deps.readShell ?? readShellProfiles;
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
			if (windows) {
				out.push({
					id,
					available: false,
					reason: "Windows 没有等价的 shell 配置域；用户与系统值已由注册表覆盖",
					writable: false,
					values: {}
				});
				continue;
			}
			try {
				let shell;
				let source;
				if (deps.sampleShell) try {
					shell = await deps.sampleShell();
					source = shell.files.length > 0 ? `实时采样 ${shell.files.join(", ")}` : "实时采样未返回文件";
				} catch (sampleError) {
					shell = await readShell();
					source = `实时采样失败，回退配置文件：${messageOf$2(sampleError)}`;
				}
				else {
					shell = await readShell();
					source = shell.files.join(", ") || "未找到 shell 配置文件";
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
					reason: messageOf$2(error),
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
				source: "~/.profile"
			});
		} catch (error) {
			out.push({
				id,
				available: false,
				reason: messageOf$2(error),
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
*/
function mergeDomains(domains) {
	const merged = {};
	const ordered = [...domains].sort((left, right) => OS_MERGE_ORDER.indexOf(left.id) - OS_MERGE_ORDER.indexOf(right.id));
	for (const domain of ordered) {
		if (!domain.available) continue;
		Object.assign(merged, domain.values);
	}
	return merged;
}
// src/shell-sample.ts
/**
* Opt-in shell sampling: resolve the environment a shell would actually
* produce by running a fixed command, without taking any user-supplied input.
*
* Safety boundaries:
* - POSIX only; Windows has no equivalent rc chain.
* - The binary is picked from a fixed allowlist, never from `PATH`.
* - The command is the constant `env -0`; callers cannot pass arguments.
* - The child gets a minimal environment (no plugin secrets) and a 2 s timeout.
* - `clean` (default) skips rc files; `login` must be explicitly selected.
* - Output is capped at 256 KiB and parsed as NUL-separated `KEY=VALUE` pairs.
* - Sampling is off by default and only runs when the host explicitly enables it.
* @module dsh-env-system/shell-sample
*/
/** Constant command; no caller input reaches the shell. */
const SHELL_SAMPLE_COMMAND = "env -0";
/** Absolute candidates, tried in order; `PATH` is never consulted. */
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
/** Defaults chosen to bound a runaway rc file. */
const SHELL_SAMPLE_DEFAULTS = {
	timeoutMs: 2e3,
	maxBytes: 262144,
	maxEntries: 4096,
	/** `clean` avoids executing `.bashrc`/`.zshrc` by default. */
	mode: "clean"
};
const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/u;
function messageOf$1(error) {
	return error instanceof Error ? error.message : String(error);
}
async function defaultResolveShell() {
	for (const file of SHELL_SAMPLE_CANDIDATES) try {
		await access(file, constants.X_OK);
		return file;
	} catch {}
}
/** Fixed argument lists; no caller-provided shell code can enter. */
function shellSampleArgs(shell, mode = SHELL_SAMPLE_DEFAULTS.mode) {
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
	for (const entry of stdout.split("\0")) {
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
/**
* Run the fixed sampling command. Throws `E_PROVIDER_FAILED` when the platform
* has no POSIX shell, no allowlisted binary exists, or the command fails.
*/
async function sampleShellEnvironment(options = {}) {
	if ((options.platform ?? process.platform) === "win32") throw new EnvError(ErrorCode.providerFailed, "shell sampling is not available on Windows; use the registry domains");
	const shell = await (options.resolveShell ?? defaultResolveShell)();
	if (!shell) throw new EnvError(ErrorCode.providerFailed, `no allowlisted shell found (${SHELL_SAMPLE_CANDIDATES.join(", ")})`);
	const run = options.run ?? runShellCommand;
	const mode = options.mode ?? SHELL_SAMPLE_DEFAULTS.mode;
	let stdout;
	try {
		({stdout} = await run(shell, shellSampleArgs(shell, mode), {
			timeout: options.timeoutMs ?? SHELL_SAMPLE_DEFAULTS.timeoutMs,
			maxBuffer: options.maxBytes ?? SHELL_SAMPLE_DEFAULTS.maxBytes,
			env: {
				HOME: process.env.HOME ?? "/",
				PATH: "/usr/local/bin:/usr/bin:/bin",
				TERM: "dumb",
				LANG: "C"
			}
		}));
	} catch (error) {
		throw new EnvError(ErrorCode.providerFailed, `shell sampling failed: ${messageOf$1(error)}`);
	}
	return {
		shell,
		...parseShellSample(stdout, options.maxEntries)
	};
}
// src/service.ts
/** Schemastery schema of {@link Config}. */
const Config = Schema.object({
	allowSystemWrite: Schema.boolean().default(false),
	pathLedger: Schema.boolean().default(true),
	sanitizeEnv: Schema.boolean().default(true),
	sampleShell: Schema.boolean().default(false),
	shellSampleMode: Schema.union(["clean", "login"]).default("clean")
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
			reads: windows ? [
				"user",
				"sys",
				"volatile"
			] : ["user", "shell"],
			writes: windows ? this.machineAllowed() ? ["user", "sys"] : ["user"] : ["user"]
		};
	}
	/** Read one OS scope. */
	async read(scope) {
		if (this.deps.platform === "win32") return this.deps.readWindows(scope);
		if (scope === "sys") throw new EnvError(ErrorCode.scopeNotWritable, "system scope is not supported on this platform");
		return this.deps.readPosix();
	}
	/**
	* Read the surrounding environment domains without writing anything. Each
	* row reports availability separately so one unreadable domain (an unelevated
	* machine store, a missing profile) never hides the others.
	*/
	async domains(ids) {
		let elevated = false;
		try {
			elevated = await this.isElevated();
		} catch {
			elevated = false;
		}
		return readOsDomains(ids, {
			platform: this.deps.platform,
			readRegistry: (scope) => this.deps.readWindows(scope),
			readProfile: () => this.deps.readPosix(),
			readShell: () => readShellProfiles(),
			...this.config.sampleShell && this.deps.platform !== "win32" ? { sampleShell: async () => {
				const sampled = await sampleShellEnvironment({
					platform: this.deps.platform,
					mode: this.config.shellSampleMode
				});
				return {
					files: [sampled.shell],
					values: sampled.values,
					unresolved: []
				};
			} } : {},
			machineWritable: this.machineAllowed(),
			elevated
		});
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
	new EnvSystemService(ctx, config, { writeWindows: (scope, changes) => writeWindows(scope, changes, void 0, broadcastWindowsEnvironment) });
}
export { Config, ENVIRONMENT_BROADCAST_CHANNEL, EnvSystemService, OS_DOMAINS, OS_MERGE_ORDER, REGISTRY_PATHS, SHELL_SAMPLE_CANDIDATES, SHELL_SAMPLE_COMMAND, SHELL_SAMPLE_DEFAULTS, apply, broadcastWindowsEnvironment, classifyRegistryError, isElevatedWindows, isSecretName, mergeDomains, name, parseRegQuery, parseShellProfile, parseShellSample, posixProfilePath, readOsDomains, readPosix, readShellProfiles, readWindows, registryValueType, runShellCommand, sampleShellEnvironment, sanitizeEnv, shellProfileFiles, shellSampleArgs, syncSystemScope, syncUserScope, writePosix, writeWindows };
