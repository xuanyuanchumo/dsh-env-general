import { execFile } from "node:child_process";
import { chmod, lstat, mkdir, readFile, readdir, readlink, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { Service } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { EnvError, ErrorCode, defaultDataDir, joinPath, keyId, normalizeSegment, splitPath } from "dsh-env-core";
import { sanitizeEnv, syncSystemScope } from "dsh-env-system";
import { createReadStream, createWriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { homedir } from "node:os";
// src/download.ts
const execFileAsync$2 = promisify(execFile);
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
				await rm(file, { force: true });
				removed += 1;
			}
		} catch {}
	}));
	return removed;
}
/** Download a URL to a file and return its size. Supports HTTP Range resume. */
async function download(url, target, options) {
	const timeout = AbortSignal.timeout(options.timeoutMs);
	const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
	const resume = options.resume !== false;
	const part = resume ? partialPath(url, target) : target;
	await mkdir(dirname(target), { recursive: true });
	let start = 0;
	if (resume && !options.expectedSha256 && !options.expectedSha512) await rm(part, { force: true });
	else if (resume) try {
		const info = await stat(part);
		const tooOld = info.isFile() && options.partialMaxAgeMs !== 0 && Date.now() - info.mtimeMs > (options.partialMaxAgeMs ?? 864e5);
		const tooLarge = info.isFile() && options.partialMaxBytes !== 0 && info.size > (options.partialMaxBytes ?? 0x40000000);
		if (info.isFile() && !tooOld && !tooLarge) start = info.size;
		else await rm(part, { force: true });
	} catch {}
	else await rm(part, { force: true });
	const request = async (from) => {
		try {
			return await fetch(url, {
				signal,
				redirect: "follow",
				headers: from > 0 ? { range: `bytes=${from}-` } : void 0
			});
		} catch (error) {
			throw new EnvError(ErrorCode.network, `download failed: ${error.message}`);
		}
	};
	const restart = async (response) => {
		await response.body?.cancel();
		start = 0;
		await rm(part, { force: true });
		return request(0);
	};
	let response = await request(start);
	if (response.status === 416 && start > 0) response = await restart(response);
	if (!response.ok || !response.body) throw new EnvError(ErrorCode.network, `download failed: HTTP ${response.status}`);
	if (response.status === 206 && start > 0) {
		const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/u.exec(response.headers.get("content-range") ?? "");
		if (!match || Number(match[1]) !== start) response = await restart(response);
	} else if (response.status === 200 && start > 0) start = 0;
	const body = Readable.fromWeb(response.body);
	const length = Number(response.headers.get("content-length") ?? "0") || void 0;
	const total = length === void 0 ? void 0 : start + length;
	let received = start;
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
	if (report) await pipeline(body, report, createWriteStream(part, { flags: start > 0 ? "a" : "w" }));
	else await pipeline(body, createWriteStream(part, { flags: start > 0 ? "a" : "w" }));
	options.onProgress?.(received, total);
	const info = await stat(part);
	if (options.expectedSha256) {
		const actual = await sha256File(part);
		if (actual.toLowerCase() !== options.expectedSha256.toLowerCase()) {
			await rm(part, { force: true });
			throw new EnvError(ErrorCode.checksumMismatch, `checksum mismatch for ${basename(url)}: expected ${options.expectedSha256}, got ${actual}`);
		}
	}
	if (options.expectedSha512) {
		const actual = await sha512File(part);
		if (actual.toLowerCase() !== options.expectedSha512.toLowerCase()) {
			await rm(part, { force: true });
			throw new EnvError(ErrorCode.checksumMismatch, `checksum mismatch for ${basename(url)}: expected ${options.expectedSha512}, got ${actual}`);
		}
	}
	if (part !== target) {
		await rm(target, { force: true });
		await rename(part, target);
	}
	return info.size;
}
/** Reject archive member names that could escape the staging directory. */
function assertSafeEntryName(name) {
	const normalized = name.replace(/\\/g, "/");
	if (!normalized || normalized.includes("\0")) throw new EnvError(ErrorCode.archiveUnsafe, `unsafe archive entry: ${JSON.stringify(name)}`);
	if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) throw new EnvError(ErrorCode.archiveUnsafe, `absolute archive entry: ${name}`);
	if (normalized.split("/").some((part) => part === "..")) throw new EnvError(ErrorCode.archiveUnsafe, `parent-directory entry: ${name}`);
}
async function listArchiveEntries(archive) {
	const args = archive.endsWith(".zip") ? ["-tf", archive] : ["-tzf", archive];
	try {
		const { stdout } = await execFileAsync$2("tar", args, {
			windowsHide: true,
			timeout: 3e5,
			maxBuffer: 16777216,
			env: sanitizeEnv(process.env)
		});
		return stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	} catch (error) {
		throw new EnvError(ErrorCode.archiveUnsafe, `cannot list archive ${basename(archive)}: ${error.message}`);
	}
}
async function assertSafeArchive(archive) {
	for (const name of await listArchiveEntries(archive)) assertSafeEntryName(name);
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
				const target = resolve(dirname(full), link);
				if (isAbsolute(link) || target === base || !target.startsWith(`${base}${sep}`)) throw new EnvError(ErrorCode.archiveUnsafe, `symlink escapes staging directory: ${name} -> ${link}`);
				continue;
			}
			if (info.isDirectory()) await walk(full);
		}
	};
	await walk(base);
}
/** Extract an archive into `target` and strip a single top-level directory. */
async function extractArchive(archive, target) {
	const staging = `${target}.staging-${process.pid}-${Date.now()}`;
	await assertSafeArchive(archive);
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
		await execFileAsync$2("tar", args, {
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
function commandFor(kind) {
	return process.env[COMMAND_ENV[kind]] ?? COMMANDS[kind];
}
/** Reject ids that could escape a version directory or look like a flag. */
function isSafeVersion(version) {
	return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(version) && !version.includes("..");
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
	else if (kind === "volta") await rm(await adapterVersionPath("volta", version, run), {
		recursive: true,
		force: true
	});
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
	if (wanted === "lts") {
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
	if (/^[a-z][a-z0-9-]*$/.test(wanted)) {
		const row = sorted.find((item) => (item.channel ?? "").toLowerCase() === wanted);
		return row ? {
			row,
			matchedBy: "channel"
		} : void 0;
	}
	const prefix = wanted.replace(/^v/, "").replace(/[.*x]$/, "").replace(/\.$/, "");
	if (!/^\d+(?:\.\d+)?$/.test(prefix)) return void 0;
	const row = sorted.find((item) => stable(item) && item.version.startsWith(`${prefix}.`));
	return row ? {
		row,
		matchedBy: "prefix"
	} : void 0;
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
	for (const match of payload.matchAll(/<version>\s*([^<\s]+)\s*<\/version>/g)) {
		const raw = match[1];
		if (!raw || !/^\d+\.\d+\.\d+$/.test(raw)) continue;
		rows.push({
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
		rows.push({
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
		rows.push({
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
	if (format === "maven") return mavenEntries(payload, sourceUrl);
	if (format === "npm") return npmEntries(payload);
	if (format === "gradle") return gradleEntries(payload);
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
/** Fetch and parse one source index with optional ETag revalidation. */
async function fetchIndexMeta(source, timeoutMs, signal, etag) {
	const timeout = AbortSignal.timeout(timeoutMs);
	const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
	let response;
	try {
		response = await fetch(source.url, {
			signal: combined,
			redirect: "follow",
			headers: etag ? { "if-none-match": etag } : void 0
		});
	} catch (error) {
		throw new EnvError(ErrorCode.network, `cannot fetch ${source.url}: ${error.message}`);
	}
	if (response.status === 304 && etag) return {
		rows: [],
		etag: response.headers.get("etag") ?? etag,
		notModified: true
	};
	if (!response.ok) throw new EnvError(ErrorCode.network, `${source.url} returned HTTP ${response.status}`);
	return {
		rows: parseIndex(source.format, await response.text(), process.platform, process.arch, source.url),
		etag: response.headers.get("etag") ?? void 0,
		notModified: false
	};
}
/** Fetch and parse one source index. */
async function fetchIndex(source, timeoutMs, signal) {
	return (await fetchIndexMeta(source, timeoutMs, signal)).rows;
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
// src/pathprobe.ts
const execFileAsync$1 = promisify(execFile);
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
	const { stdout, stderr } = await execFileAsync$1(command, argv, {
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
// src/service.ts
const execFileAsync = promisify(execFile);
const WINDOWS = process.platform === "win32";
const EXE = WINDOWS ? ".exe" : "";
/** Upper bound on manual probe directories kept in `runtime.json`. */
const MAX_MANUAL_ROOTS = 64;
/** Numeric major component of a semantic version, if one can be parsed. */
function majorOf(version) {
	if (!version) return void 0;
	const parsed = parseVersion(version);
	if (!parsed) return void 0;
	const major = Number.parseInt(parsed.split(".")[0] ?? "", 10);
	return Number.isFinite(major) ? major : void 0;
}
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
			envKey: "DSH_NODE_HOME",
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
			envKey: "DSH_NPM_HOME",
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
			envKey: "DSH_PNPM_HOME",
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
			envKey: "DSH_PYTHON_HOME",
			root: join(home, "runtimes", "python"),
			binSubdir: WINDOWS ? "" : "bin",
			exe: WINDOWS ? "python.exe" : "python3",
			versionArgs: ["--version"],
			probeUnknown: true,
			pathSegments: WINDOWS ? ["{env}", "{env}/Scripts"] : ["{env}/{bin}"],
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
			envKey: "DSH_GO_HOME",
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
			envKey: "DSH_RUST_HOME",
			root: join(home, "runtimes", "rust"),
			binSubdir: "bin",
			exe: `rustc${EXE}`,
			versionArgs: ["--version"],
			pathSegments: ["{env}/{bin}", "{env:CARGO_HOME}/{bin}"],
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
	/** Higher values are tried first during install; defaults to 0. */
	priority: Schema.number().default(0),
	format: Schema.union([
		"node",
		"go",
		"json",
		"npm",
		"text",
		"adoptium",
		"maven",
		"gradle"
	]).default("json")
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
	offline: Schema.boolean().default(false),
	dataDir: Schema.string(),
	downloadTimeoutMs: Schema.natural().default(18e4),
	partialMaxAgeMs: Schema.natural().default(864e5),
	partialMaxBytes: Schema.natural().default(0x40000000),
	indexTimeoutMs: Schema.natural().default(3e4),
	probeTimeoutMs: Schema.natural().default(1e4),
	probeBudgetMs: Schema.natural().default(15e3),
	checksumPolicy: Schema.union([
		"off",
		"warn",
		"require"
	]).default("warn"),
	runtimeCacheMs: Schema.natural().default(6e4),
	indexCacheMs: Schema.natural().default(6e5)
});
/** Runtime version manager exposed as `ctx.envRuntime`. */
var EnvRuntimeService = class extends Service {
	config;
	specs;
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
	installedCache = /* @__PURE__ */ new Map();
	locationCache = /* @__PURE__ */ new Map();
	versionPathCache = /* @__PURE__ */ new Map();
	indexCache = /* @__PURE__ */ new Map();
	sourceHealth = /* @__PURE__ */ new Map();
	jobs = new RuntimeJobs();
	constructor(ctx, config) {
		super(ctx, "envRuntime");
		this.config = config;
		this.specs = config.runtimes.length > 0 ? config.runtimes : defaultRuntimes(config.dataDir);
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
		for (const base of this.allSpecs()) {
			const spec = this.spec(base.id);
			const installed = await this.installedVersions(spec);
			const adapter = await this.adapter(spec);
			rows.push({
				...spec,
				adapter,
				root: await this.root(spec),
				rootOverride: this.doc.rootOverrides?.[spec.id],
				extraRoots: this.doc.extraRoots?.[spec.id] ?? [],
				installed,
				active: await this.active(spec),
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
		const override = this.doc.rootOverrides?.[id];
		const extra = this.doc.extraRoots?.[id] ?? [];
		const merged = {
			...found,
			installRoots: [.../* @__PURE__ */ new Set([...found.installRoots ?? [], ...extra])]
		};
		return override ? {
			...merged,
			root: override
		} : merged;
	}
	/** Persist an install-root override for a built-in native family. */
	async setInstallRoot(id, root) {
		await this.loaded;
		const spec = this.spec(id);
		const kind = await this.adapter(spec);
		if (kind !== "native") throw new EnvError(ErrorCode.valueInvalid, `${id} is managed by ${kind}; its install root belongs to that version manager`);
		if (root === null || root.trim() === "") {
			if (this.doc.rootOverrides) delete this.doc.rootOverrides[id];
			await this.saveDoc();
			this.invalidateRuntime(id);
			return (await this.list()).find((row) => row.id === id);
		}
		const target = resolve(root.trim());
		if (!target) throw new EnvError(ErrorCode.valueInvalid, "install root cannot be empty");
		this.doc.rootOverrides = {
			...this.doc.rootOverrides,
			[id]: target
		};
		await this.saveDoc();
		this.invalidateRuntime(id);
		return (await this.list()).find((row) => row.id === id);
	}
	/** Add a read-only scan root to one built-in native family. */
	async addInstallRoot(id, root) {
		await this.loaded;
		if (!this.specs.find((item) => item.id === id)) throw new EnvError(ErrorCode.valueInvalid, `${id} is a custom runtime; edit its install roots with runtime_add`);
		const spec = this.spec(id);
		const kind = await this.adapter(spec);
		if (kind !== "native") throw new EnvError(ErrorCode.valueInvalid, `${id} is managed by ${kind}; its install roots belong to that version manager`);
		const target = resolve(root.trim());
		if (!target) throw new EnvError(ErrorCode.valueInvalid, "install root cannot be empty");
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
		const target = resolve(root.trim());
		if (!target) throw new EnvError(ErrorCode.valueInvalid, "install root cannot be empty");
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
		if (this.doc.extraRoots) delete this.doc.extraRoots[spec.id];
		await this.saveDoc();
		this.invalidateRuntime(spec.id);
		this.invalidateIndexes(spec.id);
		return {
			...spec,
			adapter: await this.adapter(spec),
			root: await this.root(spec),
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
		if (this.doc.rootOverrides) delete this.doc.rootOverrides[id];
		if (this.doc.extraRoots) delete this.doc.extraRoots[id];
		delete this.doc.sources[id];
		await this.saveDoc();
		this.invalidateRuntime(id);
		this.invalidateIndexes(id);
		this.emit("runtime/removed-family", { runtimeId: id });
		return {
			runtimeId: id,
			removed: true
		};
	}
	sourcesFor(spec) {
		return [...spec.sources, ...this.doc.sources[spec.id] ?? []];
	}
	sourceKey(runtimeId, source) {
		return `${runtimeId}|${source.id}|${source.url}`;
	}
	/** Fetch one index through the TTL cache. Errors are not cached. */
	async indexFor(runtimeId, source, signal, force = false) {
		const key = this.sourceKey(runtimeId, source);
		const cached = this.indexCache.get(key);
		if (!force && cached && Date.now() - cached.at < this.config.indexCacheMs) return cached.rows;
		try {
			const result = await fetchIndexMeta(source, this.config.indexTimeoutMs, signal, cached?.etag);
			const at = Date.now();
			if (result.notModified && cached) {
				this.indexCache.set(key, {
					at,
					rows: cached.rows,
					etag: result.etag
				});
				this.sourceHealth.set(key, {
					ok: true,
					at,
					etag: result.etag
				});
				return cached.rows;
			}
			this.indexCache.set(key, {
				at,
				rows: result.rows,
				etag: result.etag
			});
			this.sourceHealth.set(key, {
				ok: true,
				at,
				etag: result.etag
			});
			return result.rows;
		} catch (error) {
			const at = Date.now();
			this.sourceHealth.set(key, {
				ok: false,
				at,
				error: error.message,
				stale: cached !== void 0
			});
			if (cached) return cached.rows;
			throw error;
		}
	}
	/** Drop cached indexes of one family. */
	invalidateIndexes(runtimeId) {
		for (const key of this.indexCache.keys()) if (key.startsWith(`${runtimeId}|`)) this.indexCache.delete(key);
		for (const key of this.sourceHealth.keys()) if (key.startsWith(`${runtimeId}|`)) this.sourceHealth.delete(key);
	}
	sourceViews(spec) {
		return [...spec.sources.map((source) => {
			const health = this.sourceHealth.get(this.sourceKey(spec.id, source));
			return {
				...source,
				builtin: true,
				health,
				score: this.sourceScore(source, health)
			};
		}), ...(this.doc.sources[spec.id] ?? []).map((source) => {
			const health = this.sourceHealth.get(this.sourceKey(spec.id, source));
			return {
				...source,
				builtin: false,
				health,
				score: this.sourceScore(source, health)
			};
		})];
	}
	/**
	* Health-aware source ordering. A failed index drops below an untested one,
	* a stale cache sits between them, and `defaultMirror` breaks ties between
	* official and custom sources. Priority remains an explicit multiplier so
	* operators can still force a preference.
	*/
	sourceScore(source, health) {
		const availability = health ? health.ok ? 100 : health.stale ? 55 : 20 : 70;
		const priority = Math.max(0, Math.min(100, source.priority ?? 0)) * 10;
		const preferred = source.kind === "official" && this.config.defaultMirror === "official" || source.kind === "custom" && this.config.defaultMirror === "custom" ? 10 : 0;
		return availability + priority + preferred;
	}
	/** Configured plus user-added sources of one runtime. */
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
		let versions;
		if (kind !== "native") try {
			versions = (await adapterInstalled(kind, this.runCommand)).sort((a, b) => compareVersions(b, a));
		} catch {
			versions = [];
		}
		else versions = [...(await this.nativeLocations(spec, force)).keys()].sort((a, b) => compareVersions(b, a));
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
		const path = kind === "native" ? (await this.nativeLocations(spec)).get(version) ?? join(spec.root, version) : await adapterVersionPath(kind, version, this.runCommand);
		this.versionPathCache.set(cacheKey, path);
		return path;
	}
	/** Executable path of one installed version. */
	async binaryPath(spec, version) {
		const kind = await this.adapter(spec);
		const binSubdir = kind === "native" ? spec.binSubdir : adapterBinSubdir(kind);
		return join(await this.versionPath(spec, version), binSubdir, spec.exe);
	}
	/** Version encoded in a managed segment, or its parent for `bin` folders. */
	versionOfSegment(segment) {
		const parts = segment.split(/[\\/]/).filter(Boolean);
		const base = parts.pop() ?? segment;
		const parent = parts.pop();
		return parseVersion(base) ?? (parent ? parseVersion(parent) : void 0) ?? base;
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
		const rows = /* @__PURE__ */ new Map();
		for (const version of installed) {
			const path = await this.versionPath(spec, version);
			rows.set(version, {
				version,
				display: version.includes(".") ? `v${version}` : version,
				installed: true,
				path,
				external: kind === "native" && !resolve(path).startsWith(root + (WINDOWS ? "\\" : "/")),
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
					const results = await Promise.allSettled(sources.map((source) => this.indexFor(id, source, void 0, options.force === true)));
					for (const [index, result] of results.entries()) {
						if (result.status === "rejected") {
							warning ??= result.reason.message;
							continue;
						}
						const health = this.sourceHealth.get(this.sourceKey(id, sources[index]));
						if (health?.stale) warning ??= `索引 ${sources[index].id} 离线，使用缓存：${health.error ?? "unknown"}`;
						for (const entry of result.value) {
							const existing = rows.get(entry.version);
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
								sourceId: sources[index]?.id,
								lts: entry.lts,
								channel: entry.channel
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
		this.locks.set(key, next.catch(() => void 0));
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
	async install(id, version, sourceId, signal, onProgress) {
		await this.loaded;
		const spec = this.spec(id);
		const primaryRoot = resolve(await this.root(spec));
		const withinPrimary = (target) => {
			const normalized = resolve(target);
			return normalized === primaryRoot || normalized.startsWith(`${primaryRoot}${sep}`);
		};
		const kind = await this.adapter(spec);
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
			const already = installed.find((item) => item === requested) ?? installed.find((item) => item.startsWith(`${requested}.`)) ?? installed.find((item) => item.startsWith(`${requested}-`)) ?? requested;
			const existing = kind === "native" ? (await this.nativeLocations(spec)).get(already) ?? join(spec.root, requested) : await adapterVersionPath(kind, already, this.runCommand);
			if (await this.exists(existing)) {
				if (spec.launchers && spec.launchers.length > 0 ? await this.exists(await this.binaryPath(spec, already)) : true) return {
					runtimeId: id,
					version: already,
					path: existing,
					bytes: 0,
					source: "installed"
				};
				if (!withinPrimary(existing)) throw new EnvError(ErrorCode.stateInconsistent, `${existing} is incomplete but outside the primary install root; refusing to delete it (add/repair that copy yourself, or remove the root)`);
				await rm(existing, {
					recursive: true,
					force: true
				});
			}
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
				this.invalidateRuntime(id);
				return {
					runtimeId: id,
					version: resolved,
					path: result.path,
					bytes: 0,
					source: result.source
				};
			}
			const sources = this.sourcesFor(spec);
			await sweepPartials(join(spec.root, ".cache"), {
				maxAgeMs: this.config.partialMaxAgeMs,
				maxBytes: this.config.partialMaxBytes
			});
			const candidates = (sourceId ? sources.filter((item) => item.id === sourceId) : sources).slice().sort((a, b) => this.sourceScore(b, this.sourceHealth.get(this.sourceKey(id, b))) - this.sourceScore(a, this.sourceHealth.get(this.sourceKey(id, a))));
			if (candidates.length === 0) throw new EnvError(ErrorCode.versionNotFound, `no source configured for ${id}`);
			const matches = [];
			onProgress?.("读取远端版本索引");
			for (const candidate of candidates) try {
				const hit = (await this.indexFor(id, candidate, signal)).find((item) => item.version === requested);
				if (hit) matches.push({
					source: candidate,
					entry: hit
				});
			} catch (error) {
				onProgress?.(`索引 ${candidate.id} 不可用：${error.message}`);
			}
			if (matches.length === 0) throw new EnvError(ErrorCode.versionNotFound, `${id} ${requested} is not in ${candidates.map((item) => item.id).join(", ")}`);
			const failures = [];
			let lastError;
			for (const match of matches) {
				const { source, entry } = match;
				if (!entry.sha256 && !entry.sha512 && this.config.checksumPolicy === "require") {
					failures.push(`${source.id}: 缺少 SHA-256/SHA-512`);
					lastError = new EnvError(ErrorCode.checksumRequired, `${id} ${entry.version} has no SHA-256 or SHA-512 in source ${source.id}`);
					continue;
				}
				if (!entry.sha256 && !entry.sha512 && this.config.checksumPolicy === "warn") onProgress?.(`警告：${source.id} 未提供 SHA-256/SHA-512，跳过校验`);
				const archiveName = archiveNameFor(entry.url, `runtime-${requested}`);
				const archive = join(spec.root, ".cache", archiveName);
				try {
					const bytes = await download(entry.url, archive, {
						timeoutMs: this.config.downloadTimeoutMs,
						signal,
						expectedSha256: entry.sha256,
						expectedSha512: entry.sha512,
						partialMaxAgeMs: this.config.partialMaxAgeMs,
						partialMaxBytes: this.config.partialMaxBytes,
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
					await rm(archive, { force: true });
					const binary = await this.binaryPath(spec, requested);
					if (!await this.exists(binary)) throw new EnvError(ErrorCode.verifyFailed, `archive did not contain ${spec.binSubdir}/${spec.exe}`);
					const raw = await this.tryVersion(binary, spec.versionArgs, spec.probeHidden !== false);
					if (raw !== void 0) {
						const reported = parseVersion(raw);
						if (reported && compareVersions(reported, requested) !== 0) throw new EnvError(ErrorCode.verifyFailed, `${spec.id} reports ${reported}, expected ${requested}`);
					} else onProgress?.(`警告：${spec.exe} 无法执行，跳过安装后版本探测`);
					this.emit("runtime/installed", {
						runtimeId: id,
						version: requested,
						path: existing
					});
					this.invalidateRuntime(id);
					return {
						runtimeId: id,
						version: requested,
						path: existing,
						bytes,
						source: source.id
					};
				} catch (error) {
					lastError = error;
					failures.push(`${source.id}: ${error.message}`);
					await rm(archive, { force: true });
					if (withinPrimary(existing)) await rm(existing, {
						recursive: true,
						force: true
					});
					onProgress?.(`源 ${source.id} 失败，尝试下一个源`);
				}
			}
			const detail = failures.length > 0 ? ` (${failures.join("; ")})` : "";
			if (lastError instanceof EnvError) throw new EnvError(lastError.code, `${id} ${requested} 安装失败${detail}`);
			throw new EnvError(ErrorCode.network, `${id} ${requested} 安装失败${detail}`);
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
	async remove(id, version, options = {}) {
		await this.loaded;
		const spec = this.spec(id);
		const kind = await this.adapter(spec);
		const requested = kind === "native" ? parseVersion(version) : version.trim();
		if (!requested || !isSafeVersion(requested)) throw new EnvError(ErrorCode.versionNotFound, `invalid version: ${version}`);
		const normalized = await this.canonicalVersion(spec, requested);
		const target = await this.versionPath(spec, normalized);
		const targetPath = resolve(target);
		const primary = resolve(await this.root(spec));
		const owner = [primary, ...(spec.installRoots ?? []).map((item) => resolve(item))].find((item) => targetPath.startsWith(item + (WINDOWS ? "\\" : "/")));
		if (!owner) throw new EnvError(ErrorCode.valueInvalid, `refusing to remove path outside ${primary}`);
		if (owner !== primary && options.allowExternal !== true) throw new EnvError(ErrorCode.valueInvalid, `${targetPath} is an external install under ${owner}; pass allowExternal to remove it`);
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
		this.invalidateRuntime(id);
		this.invalidateIndexes(id);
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
			verifyVersion: options.verify
		});
		if (mismatch) result.warnings.push(`目录名给出 ${folder}，但 ${spec.exe} 报告 ${reported}；记录采用目录版本 ${version}`);
		this.emit("runtime/activated", {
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
		const resolved = await core.resolve(scope);
		const currentPath = resolved.values[keyId("PATH")]?.value ?? "";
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
			const sync = await this.syncScopeKeys(scope, keys);
			if (sync && sync.written === false && sync.reason) warnings.push(`系统环境未写入：${sync.reason}`);
		} catch (error) {
			const notes = await this.undoActivation(scope, before, keys);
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
			const notes = await this.undoActivation(scope, before, keys);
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
	async undoActivation(scope, before, keys) {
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
		await this.syncScopeKeys(scope, keys).catch((error) => {
			notes.push(`回滚后同步系统环境失败：${error.message}`);
		});
		return notes;
	}
	/**
	* Managed PATH segments of every runtime: the literal home, the executable
	* directory and every rendered reference (primary plus secondary segments
	* such as CARGO_HOME/bin). Callers expand these against the activation env.
	*/
	managedSegments(managed, env) {
		const specs = this.allSpecs();
		return Object.entries(managed).flatMap(([id, segment]) => {
			const spec = specs.find((item) => item.id === id);
			if (!spec) return [segment];
			const kind = spec.adapter && spec.adapter !== "auto" ? spec.adapter : "native";
			const sub = exeSubdirOf(spec, kind === "native" ? "" : adapterBinSubdir(kind));
			const rendered = (spec.pathSegments && spec.pathSegments.length > 0 ? spec.pathSegments : [spec.pathTemplate ?? ""]).map((template) => renderPathSegment(spec.envKey, sub, WINDOWS, template));
			const legacy = spec.pathTemplate ? [renderPathSegment(spec.envKey, sub, WINDOWS, spec.pathTemplate)] : [];
			return [
				segment,
				exeDirOf(segment, sub),
				...rendered,
				...legacy,
				...rendered.map((reference) => expandPathValue(reference, env, WINDOWS)),
				...legacy.map((reference) => expandPathValue(reference, env, WINDOWS))
			];
		});
	}
	/** Expanded secondary segments (Rust cargo bin, Python Scripts) per family. */
	companionSegments(managed, env) {
		const out = {};
		for (const [id, home] of Object.entries(managed)) {
			const spec = this.allSpecs().find((item) => item.id === id);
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
	/** Executable subdirectory of one runtime on this platform. */
	exeSubdir(spec, kind) {
		return exeSubdirOf(spec, kind === "native" ? "" : adapterBinSubdir(kind));
	}
	/**
	* Environment used to expand PATH references: process env first, then every
	* managed home as a fallback, then the authoritative scope view, then adapter
	* extras and the activation home. The scope wins over stale ledger homes so
	* `%VAR%\bin` expands to the value the user actually has.
	*/
	activationEnv(values, managed, spec, home, extra) {
		const env = { ...process.env };
		for (const [id, dir] of Object.entries(managed)) {
			const target = this.allSpecs().find((item) => item.id === id);
			if (target) env[target.envKey] = dir;
		}
		for (const [key, entry] of Object.entries(values)) if (entry?.value !== void 0) env[key] = entry.value;
		Object.assign(env, extra);
		env[spec.envKey] = home;
		return env;
	}
	/** Drop managed/duplicate entries, then prepend every new segment in order. */
	composePath(current, next, own, env) {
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
	orderPath(current, spec, managed, env) {
		const priority = spec.pathPriority ?? 0;
		const priorities = /* @__PURE__ */ new Map();
		for (const [id, home] of Object.entries(managed)) {
			const owner = this.allSpecs().find((item) => item.id === id);
			if (!owner) continue;
			const ownerPriority = owner.pathPriority ?? 0;
			for (const segment of this.managedSegments({ [id]: home }, env)) {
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
	async syncScopeKeys(scope, keys) {
		const kindOfScope = scope.split(":", 1)[0];
		if (kindOfScope !== "user" && kindOfScope !== "sys") return void 0;
		const system = this.systemTarget();
		if (!system) return void 0;
		const raw = await this.core().rawEntries(scope);
		const byKey = new Map(Object.values(raw).map((entry) => [keyId(entry.key), entry]));
		const changes = keys.map((key) => {
			const entry = byKey.get(keyId(key));
			return entry ? {
				key: entry.key,
				value: entry.value
			} : { key };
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
		const roots = (options.roots ?? settings.roots).slice(0, MAX_MANUAL_ROOTS);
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
			roots: [...new Set((stored?.roots ?? []).map((root) => root.trim()).filter(Boolean).slice(0, MAX_MANUAL_ROOTS))],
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
			if (kept.length >= MAX_MANUAL_ROOTS) throw new EnvError(ErrorCode.valueInvalid, `manual directories are capped at ${MAX_MANUAL_ROOTS}; remove one first`);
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
				const { stdout, stderr } = await execFileAsync(command, args, {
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
	/** Current version of a scope: ledger first, then the env key. */
	async current(id, scope) {
		const spec = this.spec(id);
		const core = this.core();
		const managed = (await core.ledger(scope)).managed[id];
		if (managed) return this.versionOfSegment(managed);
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
		if (spec.sources.some((item) => item.id === source.id)) throw new EnvError(ErrorCode.valueInvalid, `source ${source.id} is built into ${runtimeId}; override it in Config`);
		const next = { ...source };
		const userSources = this.doc.sources[runtimeId] ?? [];
		this.doc.sources[runtimeId] = [...userSources.filter((item) => item.id !== source.id), next];
		await this.saveDoc();
		this.invalidateIndexes(runtimeId);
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
		await this.saveDoc();
		this.invalidateIndexes(runtimeId);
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
	/** Probe every source of one runtime. */
	async testSources(runtimeId, sourceId) {
		await this.loaded;
		const spec = this.spec(runtimeId);
		const sources = this.sourcesFor(spec).filter((item) => !sourceId || item.id === sourceId);
		const rows = [];
		for (const source of sources) try {
			const entries = await this.indexFor(runtimeId, source, void 0, true);
			const health = this.sourceHealth.get(this.sourceKey(runtimeId, source));
			rows.push({
				id: source.id,
				ok: health?.ok ?? true,
				count: entries.length,
				...health?.error ? { error: health.error } : {},
				...health?.stale ? { stale: true } : {}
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
export { Config, EnvRuntimeService, PATH_SCOPES, RuntimeJobs, apply, assertSafeEntryName, cleanPathSegment, compareVersions, download, exeDirOf, exeNames, exeSubdirOf, expandPathValue, extractArchive, fetchIndex, folderVersion, inject, matchExecutables, name, parseIndex, parseVersion, parseVersionName, partialPath, probeDirectory, probePath, renderPathSegment, runVersionCommand, selectVersion, sha256File, sortVersions, sweepPartials };
