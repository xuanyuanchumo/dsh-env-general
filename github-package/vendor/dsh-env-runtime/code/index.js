import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { Service } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { EnvError, ErrorCode, defaultDataDir, keyId, reconcilePath } from "dsh-env-core";
import { syncSystemScope } from "dsh-env-system";
import { createReadStream, createWriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { homedir } from "node:os";
// src/download.ts
const execFileAsync$1 = promisify(execFile);
/** Hash one file with SHA-256. */
async function sha256File(file) {
	const hash = createHash("sha256");
	await pipeline(createReadStream(file), hash);
	return hash.digest("hex");
}
/** Download a URL to a file and return its size. */
async function download(url, target, options) {
	const timeout = AbortSignal.timeout(options.timeoutMs);
	const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
	let response;
	try {
		response = await fetch(url, {
			signal,
			redirect: "follow"
		});
	} catch (error) {
		throw new EnvError(ErrorCode.network, `download failed: ${error.message}`);
	}
	if (!response.ok || !response.body) throw new EnvError(ErrorCode.network, `download failed: HTTP ${response.status}`);
	await mkdir(dirname(target), { recursive: true });
	const body = Readable.fromWeb(response.body);
	const total = Number(response.headers.get("content-length") ?? "0") || void 0;
	let received = 0;
	let lastReport = 0;
	const report = options.onProgress ? new Transform({ transform(chunk, _encoding, callback) {
		received += chunk.length;
		const now = Date.now();
		if (now - lastReport >= 500) {
			lastReport = now;
			options.onProgress?.(received, total);
		}
		callback(null, chunk);
	} }) : void 0;
	if (report) await pipeline(body, report, createWriteStream(target));
	else await pipeline(body, createWriteStream(target));
	options.onProgress?.(received, total);
	const info = await stat(target);
	if (options.expectedSha256) {
		const actual = await sha256File(target);
		if (actual.toLowerCase() !== options.expectedSha256.toLowerCase()) {
			await rm(target, { force: true });
			throw new EnvError(ErrorCode.checksumMismatch, `checksum mismatch for ${basename(url)}: expected ${options.expectedSha256}, got ${actual}`);
		}
	}
	return info.size;
}
/** Extract an archive into `target` and strip a single top-level directory. */
async function extractArchive(archive, target) {
	const staging = `${target}.staging-${process.pid}-${Date.now()}`;
	await mkdir(staging, { recursive: true });
	try {
		const args = archive.endsWith(".zip") ? [
			"-xf",
			archive,
			"-C",
			staging
		] : [
			"-xzf",
			archive,
			"-C",
			staging
		];
		await execFileAsync$1("tar", args, {
			windowsHide: true,
			timeout: 3e5
		});
		const entries = await readdir(staging);
		if (entries.length === 1 && entries[0]) {
			const inner = join(staging, entries[0]);
			if ((await stat(inner)).isDirectory()) {
				await rename(inner, target);
				await rm(staging, {
					recursive: true,
					force: true
				});
				return;
			}
		}
		await rename(staging, target);
	} catch (error) {
		await rm(staging, {
			recursive: true,
			force: true
		});
		if (error instanceof EnvError) throw error;
		throw new EnvError(ErrorCode.providerFailed, `extract failed: ${error.message}`);
	}
}
// src/adapters.ts
const COMMANDS = {
	nvm: "nvm",
	sdkman: "sdk",
	pyenv: "pyenv",
	gvm: "gvm",
	rustup: "rustup"
};
const COMMAND_ENV = {
	nvm: "DSH_ENV_NVM_BIN",
	sdkman: "DSH_ENV_SDKMAN_BIN",
	pyenv: "DSH_ENV_PYENV_BIN",
	gvm: "DSH_ENV_GVM_BIN",
	rustup: "DSH_ENV_RUSTUP_BIN"
};
function commandFor(kind) {
	return process.env[COMMAND_ENV[kind]] ?? COMMANDS[kind];
}
/** Reject ids that could escape a version directory or look like a flag. */
function isSafeVersion(version) {
	return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(version) && !version.includes("..");
}
async function exists(path) {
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
/** Parse `nvm list` output into plain versions. */
function parseNvmList(text) {
	const rows = /* @__PURE__ */ new Set();
	for (const line of lines(text)) {
		const match = line.match(/^(?:\*|->)?\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/);
		if (match?.[1]) rows.add(match[1]);
	}
	return [...rows];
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
		const token = line.replace(/[*\->]/g, " ").trim().split(/\s+/)[0];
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
	if (kind === "sdkman") return sdkmanRoot();
	if (kind === "pyenv") return pyenvRoot(run);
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
	if (kind === "pyenv") {
		const { stdout } = await run(commandFor("pyenv"), [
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
	if (kind === "pyenv") {
		const { stdout } = await run(commandFor("pyenv"), ["install", "-l"], { timeoutMs });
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
		if (await exists(windows)) return windows;
		return join(root, "versions", "node", `v${version}`);
	}
	if (kind === "pyenv") return join(await pyenvRoot(run), "versions", version);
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
	else if (kind === "pyenv") await run(commandFor("pyenv"), [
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
	else if (kind === "pyenv") await run(commandFor("pyenv"), [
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
	if (kind === "sdkman") return { SDKMAN_CANDIDATES_DIR: join(sdkmanRoot(), "..") };
	if (kind === "gvm") return { GVM_ROOT: gvmRoot() };
	if (kind === "rustup") return { RUSTUP_TOOLCHAIN: version };
	return {};
}
/** Executable subdirectory relative to the version directory. */
function adapterBinSubdir(kind) {
	if (kind === "nvm") return "";
	if (kind === "pyenv") return "bin";
	if (kind === "sdkman") return "bin";
	if (kind === "gvm") return "bin";
	if (kind === "rustup") return "bin";
	return "";
}
// src/versions.ts
const SEMVER = /v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\+[0-9A-Za-z.-]+)?/;
/** Extract the first semantic version from text. */
function parseVersion(text) {
	return text.match(SEMVER)?.[1];
}
/** Compare two semantic versions; returns -1, 0 or 1. */
function compareVersions(a, b) {
	const split = (value) => {
		const [core = "", pre = ""] = value.split("-", 2);
		return [core.split(".").map((part) => Number.parseInt(part, 10) || 0), pre];
	};
	const [left, leftPre] = split(a);
	const [right, rightPre] = split(b);
	for (let index = 0; index < 3; index += 1) {
		const diff = (left[index] ?? 0) - (right[index] ?? 0);
		if (diff !== 0) return diff > 0 ? 1 : -1;
	}
	if (leftPre === rightPre) return 0;
	if (!leftPre) return 1;
	if (!rightPre) return -1;
	return leftPre > rightPre ? 1 : -1;
}
/** Sort versions from newest to oldest. */
function sortVersions(rows) {
	return [...rows].sort((a, b) => compareVersions(b.version, a.version));
}
// src/sources.ts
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
	return {
		version,
		url: file?.url ?? url,
		sha256: file?.sha256,
		size: file?.size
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
function mavenEntries(payload) {
	const rows = [];
	for (const match of payload.matchAll(/<version>\s*([^<\s]+)\s*<\/version>/g)) {
		const raw = match[1];
		if (!raw || !/^\d+\.\d+\.\d+$/.test(raw)) continue;
		rows.push({
			version: raw,
			url: `https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/${raw}/apache-maven-${raw}-bin.zip`
		});
	}
	return rows;
}
function genericEntry(raw) {
	const version = typeof raw.version === "string" ? parseVersion(raw.version) : void 0;
	const url = typeof raw.url === "string" ? raw.url : void 0;
	if (!version || !url) return void 0;
	return {
		version,
		url,
		sha256: typeof raw.sha256 === "string" ? raw.sha256 : void 0,
		size: typeof raw.size === "number" ? raw.size : void 0
	};
}
/** Parse one index payload into normalized entries. */
function parseIndex(format, payload, platform = process.platform, arch = process.arch) {
	if (format === "text") {
		const rows = [];
		for (const line of payload.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
			const [rawVersion, url, sha256] = trimmed.split(/\s+/);
			const version = rawVersion ? parseVersion(rawVersion) : void 0;
			if (version && url) rows.push({
				version,
				url,
				sha256
			});
		}
		return rows;
	}
	if (format === "maven") return mavenEntries(payload);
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
		if (entry) rows.push(entry);
	}
	return rows;
}
/** Fetch and parse one source index. */
async function fetchIndex(source, timeoutMs, signal) {
	const timeout = AbortSignal.timeout(timeoutMs);
	const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
	let response;
	try {
		response = await fetch(source.url, {
			signal: combined,
			redirect: "follow"
		});
	} catch (error) {
		throw new EnvError(ErrorCode.network, `cannot fetch ${source.url}: ${error.message}`);
	}
	if (!response.ok) throw new EnvError(ErrorCode.network, `${source.url} returned HTTP ${response.status}`);
	return parseIndex(source.format, await response.text());
}
// src/jobs.ts
/**
* Small in-process job registry for long runtime operations.
* The host `ctx.jobs` surface is owner/session oriented; runtime installs are
* service-owned work, so they keep one stable id and a pollable projection here.
* @module dsh-env-runtime/jobs
*/
/** Bounded registry: settled jobs stay visible for a while, then fall out. */
var RuntimeJobs = class {
	retain;
	records = /* @__PURE__ */ new Map();
	constructor(retain = 20) {
		this.retain = retain;
	}
	/** Start one job and return its id immediately. */
	start(kind, label, runner) {
		const id = `${kind}-${randomUUID().slice(0, 8)}`;
		const controller = new AbortController();
		const record = {
			id,
			kind,
			label,
			status: "running",
			startedAt: Date.now(),
			controller,
			promise: Promise.resolve()
		};
		record.promise = runner({
			signal: controller.signal,
			progress: (line) => {
				if (record.status === "running") record.progress = line;
			}
		}).then((result) => {
			if (record.status !== "killed") {
				record.status = "completed";
				record.result = result;
			}
			record.finishedAt = Date.now();
			record.progress = void 0;
		}, (error) => {
			if (record.status !== "killed") {
				record.status = "failed";
				const value = error;
				record.error = {
					code: typeof value?.code === "string" ? value.code : "E_PROVIDER_FAILED",
					message: typeof value?.message === "string" ? value.message : String(error)
				};
			}
			record.finishedAt = Date.now();
			record.progress = void 0;
		});
		this.records.set(id, record);
		this.trim();
		return id;
	}
	/** All visible jobs, newest first. */
	list() {
		return [...this.records.values()].sort((left, right) => right.startedAt - left.startedAt).map((record) => this.view(record));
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
		await Promise.race([record.promise, new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
		return this.get(id);
	}
	/** Request cancellation; returns false for an unknown or settled job. */
	cancel(id, reason = "cancelled by user") {
		const record = this.records.get(id);
		if (!record || record.status !== "running") return false;
		record.status = "killed";
		record.progress = void 0;
		record.finishedAt = Date.now();
		record.error = void 0;
		record.result = reason;
		record.controller.abort(reason);
		return true;
	}
	/** Drop settled records beyond the retention bound. */
	trim() {
		const settled = [...this.records.values()].filter((record) => record.status !== "running").sort((left, right) => (right.finishedAt ?? 0) - (left.finishedAt ?? 0));
		for (const record of settled.slice(this.retain)) this.records.delete(record.id);
	}
	view(record) {
		return {
			id: record.id,
			kind: record.kind,
			label: record.label,
			status: record.status,
			progress: record.progress,
			result: record.result,
			error: record.error,
			startedAt: record.startedAt,
			finishedAt: record.finishedAt
		};
	}
};
// src/service.ts
const execFileAsync = promisify(execFile);
const WINDOWS = process.platform === "win32";
const EXE = WINDOWS ? ".exe" : "";
function defaultRuntimes() {
	const home = defaultDataDir();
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
			envKey: "DSH_NODE_HOME",
			root: join(home, "runtimes", "node"),
			binSubdir: "",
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
			id: "python",
			displayName: "Python",
			adapter: "auto",
			envKey: "DSH_PYTHON_HOME",
			root: join(home, "runtimes", "python"),
			binSubdir: "",
			exe: WINDOWS ? "python.exe" : "bin/python3",
			versionArgs: ["--version"],
			sources: []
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
			sources: [{
				id: "maven-central",
				kind: "official",
				url: "https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/maven-metadata.xml",
				format: "maven"
			}]
		},
		{
			id: "go",
			displayName: "Go",
			adapter: "auto",
			envKey: "DSH_GO_HOME",
			root: join(home, "runtimes", "go"),
			binSubdir: "bin",
			exe: `go${EXE}`,
			versionArgs: ["version"],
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
			envKey: "DSH_RUST_HOME",
			root: join(home, "runtimes", "rust"),
			binSubdir: "bin",
			exe: `rustc${EXE}`,
			versionArgs: ["--version"],
			sources: []
		}
	];
}
const SourceSchema = Schema.object({
	id: Schema.string().required(),
	kind: Schema.union([
		"official",
		"custom",
		"mirror"
	]).default("custom"),
	url: Schema.string().required(),
	format: Schema.union([
		"node",
		"go",
		"json",
		"text",
		"adoptium",
		"maven"
	]).default("json")
});
const RuntimeSchema = Schema.object({
	id: Schema.string().required(),
	displayName: Schema.string().required(),
	adapter: Schema.union([
		"native",
		"auto",
		"nvm",
		"sdkman",
		"pyenv",
		"gvm",
		"rustup"
	]).default("auto"),
	envKey: Schema.string().required(),
	root: Schema.string().required(),
	binSubdir: Schema.string().default(""),
	exe: Schema.string().required(),
	versionArgs: Schema.array(Schema.string()).default(["--version"]),
	sources: Schema.array(SourceSchema).default([])
});
/** Schemastery schema of {@link Config}. */
const Config = Schema.object({
	runtimes: Schema.array(RuntimeSchema).default(defaultRuntimes()),
	defaultMirror: Schema.union(["official", "custom"]).default("official"),
	offline: Schema.boolean().default(false),
	dataDir: Schema.string(),
	downloadTimeoutMs: Schema.natural().default(18e4),
	indexTimeoutMs: Schema.natural().default(3e4)
});
/** Runtime version manager exposed as `ctx.envRuntime`. */
var EnvRuntimeService = class extends Service {
	config;
	doc = {
		version: 1,
		sources: {},
		locks: {}
	};
	docPath;
	loaded;
	locks = /* @__PURE__ */ new Map();
	adapterCache = /* @__PURE__ */ new Map();
	rootCache = /* @__PURE__ */ new Map();
	jobs = new RuntimeJobs();
	constructor(ctx, config) {
		super(ctx, "envRuntime");
		this.config = config;
		this.docPath = join(config.dataDir ?? defaultDataDir(), "runtime.json");
		this.loaded = this.loadDoc();
	}
	async loadDoc() {
		try {
			const text = await readFile(this.docPath, "utf8");
			const parsed = JSON.parse(text);
			if (parsed && parsed.version === 1 && parsed.sources) this.doc = {
				...parsed,
				locks: parsed.locks ?? {}
			};
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
	}
	async saveDoc() {
		await mkdir(dirname(this.docPath), { recursive: true });
		const tmp = `${this.docPath}.tmp-${randomUUID().slice(0, 8)}`;
		await writeFile(tmp, JSON.stringify(this.doc, null, 2), { mode: 384 });
		await rename(tmp, this.docPath);
	}
	async runCommand(command, args, options) {
		try {
			const { stdout, stderr } = await execFileAsync(command, args, {
				windowsHide: true,
				timeout: options.timeoutMs,
				signal: options.signal,
				maxBuffer: 0xa00000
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
	preferredAdapter(spec) {
		if (spec.id === "node") return "nvm";
		if (spec.id === "java") return "sdkman";
		if (spec.id === "python") return "pyenv";
		if (spec.id === "go") return "gvm";
		if (spec.id === "rust") return "rustup";
		return "native";
	}
	/** Concrete adapter for one runtime, resolving `auto` by probing the host. */
	async adapter(spec) {
		const configured = spec.adapter ?? "auto";
		if (configured !== "auto") return configured;
		const cached = this.adapterCache.get(spec.id);
		if (cached) return cached;
		const resolved = (async () => {
			const preferred = this.preferredAdapter(spec);
			if (preferred === "native") return "native";
			return await adapterAvailable(preferred, this.runCommand) ? preferred : "native";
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
		for (const spec of this.allSpecs()) {
			const installed = await this.installedVersions(spec);
			const adapter = await this.adapter(spec);
			rows.push({
				...spec,
				adapter,
				root: await this.root(spec),
				installed,
				active: await this.active(spec),
				locked: this.doc.locks?.[spec.id],
				selected: this.isSelected(spec.id)
			});
		}
		return rows;
	}
	allSpecs() {
		return [...this.config.runtimes, ...this.doc.custom ?? []];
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
		return found;
	}
	/** Add or replace a user-defined runtime family without editing plugin code. */
	async addRuntime(spec) {
		await this.loaded;
		if (!spec.id || !/^[a-z][a-z0-9_-]*$/u.test(spec.id)) throw new EnvError(ErrorCode.valueInvalid, `invalid runtime id: ${spec.id}`);
		if (this.config.runtimes.some((item) => item.id === spec.id)) throw new EnvError(ErrorCode.valueInvalid, `${spec.id} is a built-in runtime`);
		if (!spec.envKey || !spec.root || !spec.exe) throw new EnvError(ErrorCode.valueInvalid, "envKey, root and exe are required");
		if (!Array.isArray(spec.versionArgs) || spec.versionArgs.length === 0) throw new EnvError(ErrorCode.valueInvalid, "versionArgs must not be empty");
		this.doc.custom = [...(this.doc.custom ?? []).filter((item) => item.id !== spec.id), spec];
		await this.saveDoc();
		return {
			...spec,
			adapter: await this.adapter(spec),
			root: await this.root(spec),
			installed: await this.installedVersions(spec),
			active: await this.active(spec),
			locked: this.doc.locks?.[spec.id],
			selected: this.isSelected(spec.id)
		};
	}
	sourcesFor(spec) {
		return [...spec.sources, ...this.doc.sources[spec.id] ?? []];
	}
	/** Configured plus user-added sources of one runtime. */
	async sources(runtimeId) {
		await this.loaded;
		return this.sourcesFor(this.spec(runtimeId));
	}
	/** Installed versions found through the resolved adapter. */
	async installedVersions(spec) {
		const kind = await this.adapter(spec);
		if (kind !== "native") try {
			return (await adapterInstalled(kind, this.runCommand)).sort((a, b) => compareVersions(b, a));
		} catch {
			return [];
		}
		let entries;
		try {
			entries = await readdir(spec.root);
		} catch (error) {
			if (error.code === "ENOENT") return [];
			throw error;
		}
		return entries.map((entry) => parseVersion(entry)).filter((version) => version !== void 0).sort((a, b) => compareVersions(b, a));
	}
	/** Canonical installed id for a requested version. */
	async canonicalVersion(spec, version) {
		const installed = await this.installedVersions(spec);
		return installed.find((item) => item === version) ?? installed.find((item) => item.startsWith(`${version}.`)) ?? installed.find((item) => item.startsWith(`${version}-`)) ?? version;
	}
	/** Version directory of one installed runtime. */
	async versionPath(spec, version) {
		const kind = await this.adapter(spec);
		if (kind === "native") return join(spec.root, version);
		return adapterVersionPath(kind, version, this.runCommand);
	}
	/** Executable path of one installed version. */
	async binaryPath(spec, version) {
		const kind = await this.adapter(spec);
		const binSubdir = kind === "native" ? spec.binSubdir : adapterBinSubdir(kind);
		return join(await this.versionPath(spec, version), binSubdir, spec.exe);
	}
	/** Active version recorded in a scope ledger, if any. */
	async active(spec) {
		const core = this.core();
		for (const scope of [
			"project",
			"session",
			"profile",
			"dshGlobal",
			"user"
		]) try {
			const managed = (await core.ledger(scope)).managed[spec.id];
			if (managed) {
				const base = managed.split(/[\\/]/).filter(Boolean).pop() ?? managed;
				return parseVersion(base) ?? base;
			}
		} catch {}
	}
	/** Merge installed versions with remote index rows. */
	async versions(id, options = {}) {
		await this.loaded;
		const spec = this.spec(id);
		const kind = await this.adapter(spec);
		const installed = new Set(await this.installedVersions(spec));
		const active = await this.active(spec);
		const rows = /* @__PURE__ */ new Map();
		for (const version of installed) rows.set(version, {
			version,
			display: version.includes(".") ? `v${version}` : version,
			installed: true,
			path: await this.versionPath(spec, version),
			active: active === version
		});
		let warning;
		if (!this.config.offline) {
			if (kind === "pyenv" || kind === "rustup" || kind === "sdkman" || kind === "gvm") try {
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
					const results = await Promise.allSettled(sources.map((source) => fetchIndex(source, this.config.indexTimeoutMs)));
					for (const [index, result] of results.entries()) {
						if (result.status === "rejected") {
							warning ??= result.reason.message;
							continue;
						}
						for (const entry of result.value) {
							const existing = rows.get(entry.version);
							rows.set(entry.version, {
								version: entry.version,
								display: `v${entry.version}`,
								url: entry.url,
								sha256: entry.sha256,
								size: entry.size,
								installed: existing?.installed ?? false,
								path: existing?.path,
								active: active === entry.version,
								sourceId: sources[index]?.id
							});
						}
					}
				}
			}
		}
		const stableOnly = options.prerelease !== true;
		return {
			versions: sortVersions([...rows.values()].filter((row) => row.installed || !stableOnly || !row.version.includes("-"))),
			warning
		};
	}
	lock(key, task) {
		const next = (this.locks.get(key) ?? Promise.resolve()).then(task, task);
		this.locks.set(key, next.catch(() => void 0));
		return next;
	}
	/** Install one version through its adapter. */
	async install(id, version, sourceId, signal, onProgress) {
		await this.loaded;
		const spec = this.spec(id);
		const kind = await this.adapter(spec);
		const requested = kind === "native" ? parseVersion(version) : version.trim();
		if (!requested || !isSafeVersion(requested)) throw new EnvError(ErrorCode.versionNotFound, `invalid version: ${version}`);
		return this.lock(`${id}@${requested}`, async () => {
			const installed = await this.installedVersions(spec);
			const already = installed.find((item) => item === requested) ?? installed.find((item) => item.startsWith(`${requested}.`)) ?? installed.find((item) => item.startsWith(`${requested}-`)) ?? requested;
			const existing = kind === "native" ? join(spec.root, requested) : await adapterVersionPath(kind, already, this.runCommand);
			if (await this.exists(existing)) return {
				runtimeId: id,
				version: already,
				path: existing,
				bytes: 0,
				source: "installed"
			};
			if (this.config.offline) throw new EnvError(ErrorCode.network, "offline mode is enabled");
			if (kind !== "native") {
				onProgress?.(`通过 ${kind} 安装 ${requested}`);
				const result = await adapterInstall(kind, requested, this.runCommand, {
					timeoutMs: this.config.downloadTimeoutMs,
					signal
				});
				const resolved = await this.canonicalVersion(spec, requested);
				const binary = await this.binaryPath(spec, resolved);
				if (!await this.exists(binary)) throw new EnvError(ErrorCode.verifyFailed, `${kind} reported ${requested} but ${binary} is missing`);
				this.emit("runtime/installed", {
					runtimeId: id,
					version: resolved,
					path: result.path
				});
				return {
					runtimeId: id,
					version: resolved,
					path: result.path,
					bytes: 0,
					source: result.source
				};
			}
			const sources = this.sourcesFor(spec);
			const candidates = sourceId ? sources.filter((item) => item.id === sourceId) : sources;
			if (candidates.length === 0) throw new EnvError(ErrorCode.versionNotFound, `no source configured for ${id}`);
			let source = candidates[0];
			let entry;
			onProgress?.("读取远端版本索引");
			for (const candidate of candidates) {
				const hit = (await fetchIndex(candidate, this.config.indexTimeoutMs, signal)).find((item) => item.version === requested);
				if (hit) {
					source = candidate;
					entry = hit;
					break;
				}
			}
			if (!entry) throw new EnvError(ErrorCode.versionNotFound, `${id} ${requested} is not in ${candidates.map((item) => item.id).join(", ")}`);
			const archiveName = entry.url.split("/").pop() ?? `runtime-${requested}`;
			const archive = join(spec.root, ".cache", archiveName);
			const bytes = await download(entry.url, archive, {
				timeoutMs: this.config.downloadTimeoutMs,
				signal,
				expectedSha256: entry.sha256,
				onProgress: (received, total) => {
					const percent = total ? ` ${Math.round(received / total * 100)}%` : "";
					onProgress?.(`下载 ${archiveName}: ${(received / 1048576).toFixed(1)} MiB${percent}`);
				}
			});
			await mkdir(spec.root, { recursive: true });
			onProgress?.("解压归档");
			await extractArchive(archive, existing);
			onProgress?.("校验安装结果");
			await rm(archive, { force: true });
			const binary = await this.binaryPath(spec, requested);
			if (!await this.exists(binary)) {
				await rm(existing, {
					recursive: true,
					force: true
				});
				throw new EnvError(ErrorCode.verifyFailed, `archive did not contain ${spec.binSubdir}/${spec.exe}`);
			}
			this.emit("runtime/installed", {
				runtimeId: id,
				version: requested,
				path: existing
			});
			return {
				runtimeId: id,
				version: requested,
				path: existing,
				bytes,
				source: source.id
			};
		});
	}
	/** Start an install in the background and return a pollable job id. */
	installBackground(id, version, sourceId) {
		this.loaded;
		this.spec(id);
		return this.jobs.start("install", `安装 ${id} ${version}`, (context) => this.install(id, version, sourceId, context.signal, context.progress));
	}
	/** Background jobs, newest first. */
	jobList() {
		return this.jobs.list();
	}
	/** One background job projection. */
	jobGet(id) {
		return this.jobs.get(id);
	}
	/** Cancel one background job. */
	jobCancel(id, reason) {
		return this.jobs.cancel(id, reason);
	}
	/** Remove one installed version. */
	async remove(id, version) {
		await this.loaded;
		const spec = this.spec(id);
		const kind = await this.adapter(spec);
		const requested = kind === "native" ? parseVersion(version) : version.trim();
		if (!requested || !isSafeVersion(requested)) throw new EnvError(ErrorCode.versionNotFound, `invalid version: ${version}`);
		const normalized = await this.canonicalVersion(spec, requested);
		const target = await this.versionPath(spec, normalized);
		const root = resolve(await this.root(spec));
		if (!resolve(target).startsWith(root + (WINDOWS ? "\\" : "/"))) throw new EnvError(ErrorCode.valueInvalid, `refusing to remove path outside ${root}`);
		if (this.doc.locks?.[id] === normalized) throw new EnvError(ErrorCode.versionLocked, `${id} ${normalized} is locked; unlock it before removing it`);
		if (await this.active(spec) === normalized) throw new EnvError(ErrorCode.providerFailed, `${id} ${normalized} is active; switch to another version first`);
		if (!await this.exists(target)) throw new EnvError(ErrorCode.versionNotFound, `${id} ${normalized} is not installed`);
		if (kind === "native") await rm(target, {
			recursive: true,
			force: true
		});
		else {
			await adapterRemove(kind, normalized, this.runCommand, this.config.downloadTimeoutMs);
			if (await this.exists(target)) throw new EnvError(ErrorCode.verifyFailed, `${id} ${normalized} is still present`);
		}
		this.emit("runtime/removed", {
			runtimeId: id,
			version: normalized
		});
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
		const binSubdir = kind === "native" ? spec.binSubdir : adapterBinSubdir(kind);
		const binDir = dirname(binary);
		const core = this.core();
		const currentPath = (await core.resolve(scope)).values[keyId("PATH")]?.value ?? "";
		const ledger = await core.ledger(scope);
		const managedPaths = Object.values(ledger.managed).flatMap((previous) => [previous, join(previous, binSubdir)]);
		const next = reconcilePath(currentPath, [binDir], managedPaths, "prepend");
		const extra = adapterEnvPatch(kind, normalized);
		const plan = await core.planBatch(scope, {
			PATH: next.value,
			[spec.envKey]: target,
			...extra
		}, {
			actor: "tool:runtime_use",
			managed: { [id]: target },
			order: [id]
		});
		const result = await core.apply(plan.id, "tool:runtime_use");
		const kindOfScope = scope.split(":", 1)[0];
		if (kindOfScope === "user" || kindOfScope === "sys") {
			const system = this.ctx.get?.("envSystem");
			if (system) {
				const raw = await core.rawEntries(scope);
				const byKey = new Map(Object.values(raw).map((entry) => [keyId(entry.key), entry]));
				const changes = [
					"PATH",
					spec.envKey,
					...Object.keys(extra)
				].map((key) => {
					const entry = byKey.get(keyId(key));
					return entry ? {
						key: entry.key,
						value: entry.value
					} : { key };
				});
				await syncSystemScope(system, scope, changes);
			}
		}
		this.emit("runtime/activated", {
			runtimeId: id,
			version: normalized,
			scope,
			path: target
		});
		return result;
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
				const { stdout, stderr } = await execFileAsync(command, args, {
					windowsHide: true,
					timeout: 15e3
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
	/** Current version of a scope: ledger first, then the env key. */
	async current(id, scope) {
		const spec = this.spec(id);
		const core = this.core();
		const managed = (await core.ledger(scope)).managed[id];
		if (managed) {
			const base = managed.split(/[\\/]/).filter(Boolean).pop() ?? managed;
			return parseVersion(base) ?? base;
		}
		const value = (await core.resolve(scope)).values[keyId(spec.envKey)]?.value;
		return value ? parseVersion(value) ?? value : void 0;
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
	/** Add a custom source and persist it. */
	async addSource(runtimeId, source) {
		await this.loaded;
		const spec = this.spec(runtimeId);
		if (!/^https?:\/\//i.test(source.url)) throw new EnvError(ErrorCode.valueInvalid, "source URL must use http or https");
		if ([...this.sourcesFor(spec)].some((item) => item.id === source.id)) throw new EnvError(ErrorCode.valueInvalid, `source ${source.id} already exists for ${runtimeId}`);
		const next = { ...source };
		this.doc.sources[runtimeId] = [...this.doc.sources[runtimeId] ?? [], next];
		await this.saveDoc();
		return next;
	}
	/** Probe every source of one runtime. */
	async testSources(runtimeId, sourceId) {
		await this.loaded;
		const spec = this.spec(runtimeId);
		const sources = this.sourcesFor(spec).filter((item) => !sourceId || item.id === sourceId);
		const rows = [];
		for (const source of sources) try {
			const entries = await fetchIndex(source, this.config.indexTimeoutMs);
			rows.push({
				id: source.id,
				ok: true,
				count: entries.length
			});
		} catch (error) {
			rows.push({
				id: source.id,
				ok: false,
				count: 0,
				error: error.message
			});
		}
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
	new EnvRuntimeService(ctx, config);
}
export { Config, EnvRuntimeService, RuntimeJobs, apply, compareVersions, download, extractArchive, fetchIndex, inject, name, parseIndex, parseVersion, sha256File, sortVersions };
