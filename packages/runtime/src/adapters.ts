import { readdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { homedir } from "node:os";
import type { AdapterId } from "./types.js";
import { removeTree } from "./fsx.js";

/** Command runner injected by the service so tests can substitute it. */
export type RunCommand = (
  command: string,
  args: string[],
  options: { timeoutMs: number; signal?: AbortSignal },
) => Promise<{ stdout: string; stderr: string }>;

const COMMANDS: Record<Exclude<AdapterId, "native">, string> = {
  nvm: "nvm",
  fnm: "fnm",
  volta: "volta",
  sdkman: "sdk",
  pyenv: "pyenv",
  "pyenv-win": "pyenv",
  gvm: "gvm",
  rustup: "rustup",
};

const COMMAND_ENV: Record<Exclude<AdapterId, "native">, string> = {
  nvm: "DSH_ENV_NVM_BIN",
  fnm: "DSH_ENV_FNM_BIN",
  volta: "DSH_ENV_VOLTA_BIN",
  sdkman: "DSH_ENV_SDKMAN_BIN",
  pyenv: "DSH_ENV_PYENV_BIN",
  "pyenv-win": "DSH_ENV_PYENV_WIN_BIN",
  gvm: "DSH_ENV_GVM_BIN",
  rustup: "DSH_ENV_RUSTUP_BIN",
};

/** Environment keys that can override version-manager commands, in adapter order. */
export const ADAPTER_COMMAND_ENV_KEYS: readonly string[] = Object.freeze(
  Object.values(COMMAND_ENV),
);

function commandFor(kind: Exclude<AdapterId, "native">): string {
  return process.env[COMMAND_ENV[kind]] ?? COMMANDS[kind];
}

/** Upper bound for one version directory name accepted from managers or callers. */
export const MAX_VERSION_CHARS = 128;

/** Reject ids that could escape a version directory or look like a flag. */
export function isSafeVersion(version: string): boolean {
  return (
    version.length > 0 &&
    version.length <= MAX_VERSION_CHARS &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(version) &&
    !version.includes("..")
  );
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function lines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Whether one version manager answers its version command. */
export async function adapterAvailable(kind: AdapterId, run: RunCommand): Promise<boolean> {
  if (kind === "native") return true;
  const args = kind === "nvm" || kind === "sdkman" || kind === "gvm" ? ["version"] : ["--version"];
  try {
    await run(commandFor(kind), args, { timeoutMs: 10_000 });
    return true;
  } catch {
    return false;
  }
}

/** Parse `nvm list` or `fnm list` output into plain versions. */
export function parseNvmList(text: string): string[] {
  const rows = new Set<string>();
  for (const line of lines(text)) {
    const match = line.match(/^(?:\*|->)?\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/);
    if (match?.[1]) rows.add(match[1]);
  }
  return [...rows];
}

/** FNM uses the same `vX` row shape as nvm, optionally with a default marker. */
export function parseFnmList(text: string): string[] {
  return parseNvmList(text);
}

/** Parse `volta list node` output into plain versions. */
export function parseVoltaList(text: string): string[] {
  const rows = new Set<string>();
  for (const line of lines(text)) {
    for (const match of line.matchAll(/v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g)) {
      if (match[1]) rows.add(match[1]);
    }
  }
  return [...rows];
}

/** Strip a leading `v` from a Volta image directory name. */
function parseVersionName(name: string): string | undefined {
  const match = name.match(/^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/);
  return match?.[1];
}

/** Parse `nvm root` output into an absolute directory. */
export function parseNvmRoot(text: string): string | undefined {
  for (const line of lines(text).reverse()) {
    const index = line.indexOf(":");
    if (index > 0) {
      const value = line.slice(index + 1).trim();
      if (/^[A-Za-z]:[\\/]|^\//.test(value)) return value;
    }
    if (/^[A-Za-z]:[\\/]|^\//.test(line)) return line;
  }
  return undefined;
}

/** Parse `nvm ls-remote` output into plain versions. */
export function parseNvmRemote(text: string): string[] {
  const rows = new Set<string>();
  for (const line of lines(text)) {
    const match = line.match(/^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/);
    if (match?.[1]) rows.add(match[1]);
  }
  return [...rows];
}

/** Parse `pyenv versions --bare --skip-aliases`. */
export function parsePyenvVersions(text: string): string[] {
  return lines(text).filter(
    (line) => line !== "system" && !line.endsWith("/envs") && isSafeVersion(line),
  );
}

/** Parse `pyenv install -l`, dropping the heading and helper aliases. */
export function parsePyenvRemote(text: string): string[] {
  const rows = new Set<string>();
  for (const line of lines(text)) {
    if (/^available versions:?$/i.test(line)) continue;
    if (!isSafeVersion(line)) continue;
    rows.add(line);
  }
  return [...rows];
}

/** Parse `rustup toolchain list` into toolchain names. */
export function parseRustupToolchains(text: string): string[] {
  const rows = new Set<string>();
  for (const line of lines(text)) {
    const name = line.split(/\s+/)[0];
    if (name && isSafeVersion(name)) rows.add(name);
  }
  return [...rows];
}

/** Pick the concrete toolchain name for a requested version. */
export function resolveToolchain(installed: string[], version: string): string {
  return (
    installed.find((item) => item === version) ??
    installed.find((item) => item.startsWith(`${version}-`)) ??
    version
  );
}

const SDKMAN_VENDORS =
  /^\d+(?:\.\d+){0,3}-(?:tem|amzn|zulu|ibr|corretto|open|graal|nik|ms|sapmachine|ea|albba|kona)$/i;

/** Strip ANSI color from manager output before parsing tables. */
export function stripAnsi(text: string): string {
  const esc = String.fromCharCode(27);
  return text.replace(new RegExp(`${esc}\\[[0-9;]*m`, "g"), "");
}

/** Parse `sdk list java` rows into SDKMAN candidate ids. */
export function parseSdkmanRemote(text: string): string[] {
  const rows = new Set<string>();
  for (const line of lines(stripAnsi(text))) {
    for (const token of line.split(/[^A-Za-z0-9._-]+/)) {
      if (SDKMAN_VENDORS.test(token)) rows.add(token);
    }
  }
  return [...rows];
}

/** Normalize installed SDKMAN candidate directory names. */
export function parseSdkmanInstalled(names: string[]): string[] {
  return names.filter((name) => name !== "current" && SDKMAN_VENDORS.test(name));
}

/** Parse `gvm listall` / `gvm list` rows into plain Go versions. */
export function parseGvmRemote(text: string): string[] {
  const rows = new Set<string>();
  for (const line of lines(stripAnsi(text))) {
    // GVM marks the default toolchain with `=>` and other rows with `->` or
    // `*`; strip every marker shape before reading the command token.
    const token = line
      .replace(/=>|->|[*]/g, " ")
      .trim()
      .split(/\s+/)[0];
    if (!token) continue;
    const name = token.startsWith("go") ? token.slice(2) : token;
    if (/^\d+\.\d+(?:\.\d+)?$/.test(name)) rows.add(name);
  }
  return [...rows];
}

async function nvmRoot(run: RunCommand): Promise<string> {
  try {
    const { stdout } = await run(commandFor("nvm"), ["root"], { timeoutMs: 10_000 });
    const parsed = parseNvmRoot(stdout);
    if (parsed) return parsed;
  } catch {
    // Fall through to environment defaults.
  }
  return process.env.NVM_DIR ?? join(homedir(), ".nvm");
}

async function pyenvRoot(run: RunCommand): Promise<string> {
  try {
    const { stdout } = await run(commandFor("pyenv"), ["root"], { timeoutMs: 10_000 });
    const parsed = parseNvmRoot(stdout);
    if (parsed) return parsed;
  } catch {
    // Fall through to environment defaults.
  }
  return process.env.PYENV_ROOT ?? join(homedir(), ".pyenv");
}

async function rustupHome(run: RunCommand): Promise<string> {
  try {
    const { stdout } = await run(commandFor("rustup"), ["show", "home"], { timeoutMs: 10_000 });
    const parsed = lines(stdout).find((line) => /^[A-Za-z]:[\\/]|^\//.test(line));
    if (parsed) return parsed;
  } catch {
    // Fall through to environment defaults.
  }
  return process.env.RUSTUP_HOME ?? join(homedir(), ".rustup");
}

/** FNM root. The installer uses APPDATA on Windows and XDG data on Unix. */
function fnmRoot(): string {
  return (
    process.env.FNM_DIR?.trim() ||
    (process.platform === "win32"
      ? join(process.env.APPDATA?.trim() || join(homedir(), "AppData", "Roaming"), "fnm")
      : join(homedir(), ".local", "share", "fnm"))
  );
}

/** Volta root. Windows uses LOCALAPPDATA, Unix uses ~/.volta. */
function voltaRoot(): string {
  return (
    process.env.VOLTA_HOME?.trim() ||
    (process.platform === "win32"
      ? join(process.env.LOCALAPPDATA?.trim() || join(homedir(), "AppData", "Local"), "Volta")
      : join(homedir(), ".volta"))
  );
}

/** pyenv-win keeps its versions below `<root>/pyenv-win/versions`. */
function pyenvWinRootSync(): string {
  const configured = process.env.PYENV_ROOT?.trim() || join(homedir(), ".pyenv");
  return basename(configured).toLowerCase() === "pyenv-win"
    ? configured
    : join(configured, "pyenv-win");
}

/** Resolve pyenv-win's root, preferring its own command when available. */
async function pyenvWinRoot(run: RunCommand): Promise<string> {
  try {
    const { stdout } = await run(commandFor("pyenv-win"), ["root"], { timeoutMs: 10_000 });
    const parsed = parseNvmRoot(stdout);
    if (parsed) {
      return basename(parsed).toLowerCase() === "pyenv-win" ? parsed : join(parsed, "pyenv-win");
    }
  } catch {
    // Fall through to environment defaults.
  }
  return pyenvWinRootSync();
}

/** SDKMAN candidate directory for Java. */
function sdkmanRoot(): string {
  return (
    process.env.SDKMAN_CANDIDATES_DIR_JAVA ??
    join(process.env.SDKMAN_CANDIDATES_DIR ?? join(homedir(), ".sdkman", "candidates"), "java")
  );
}

/** GVM install root, which holds `gos/go<version>` directories. */
function gvmRoot(): string {
  return process.env.GVM_ROOT ?? join(homedir(), ".gvm");
}

/** Root directory that contains versions managed by one adapter. */
export async function adapterRoot(kind: AdapterId, run: RunCommand): Promise<string> {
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
export async function adapterInstalled(kind: AdapterId, run: RunCommand): Promise<string[]> {
  if (kind === "nvm") {
    const { stdout } = await run(commandFor("nvm"), ["list"], { timeoutMs: 15_000 });
    return parseNvmList(stdout);
  }
  if (kind === "fnm") {
    const { stdout } = await run(commandFor("fnm"), ["list"], { timeoutMs: 15_000 });
    return parseFnmList(stdout);
  }
  if (kind === "volta") {
    try {
      const { stdout } = await run(commandFor("volta"), ["list", "node", "--format", "plain"], {
        timeoutMs: 15_000,
      });
      return parseVoltaList(stdout);
    } catch {
      try {
        return (await readdir(join(voltaRoot(), "tools", "image", "node")))
          .map((name) => parseVersionName(name))
          .filter((name): name is string => Boolean(name));
      } catch {
        return [];
      }
    }
  }
  if (kind === "pyenv" || kind === "pyenv-win") {
    const { stdout } = await run(commandFor(kind), ["versions", "--bare", "--skip-aliases"], {
      timeoutMs: 15_000,
    });
    return parsePyenvVersions(stdout);
  }
  if (kind === "sdkman") {
    try {
      return parseSdkmanInstalled(await readdir(sdkmanRoot()));
    } catch {
      return [];
    }
  }
  if (kind === "gvm") {
    try {
      return parseGvmRemote((await readdir(join(gvmRoot(), "gos"))).join("\n"));
    } catch {
      return [];
    }
  }
  if (kind === "rustup") {
    const { stdout } = await run(commandFor("rustup"), ["toolchain", "list"], {
      timeoutMs: 15_000,
    });
    return parseRustupToolchains(stdout);
  }
  return [];
}

/** Remote versions advertised by one manager. */
export async function adapterRemote(
  kind: AdapterId,
  run: RunCommand,
  timeoutMs: number,
): Promise<string[]> {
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
  if (kind === "rustup") return ["stable", "beta", "nightly"];
  return [];
}

/** Directory that holds one concrete version. */
export async function adapterVersionPath(
  kind: AdapterId,
  version: string,
  run: RunCommand,
): Promise<string> {
  if (kind === "nvm") {
    const root = await nvmRoot(run);
    const windows = join(root, `v${version}`);
    if (await exists(windows)) return windows;
    return join(root, "versions", "node", `v${version}`);
  }
  if (kind === "fnm") return join(fnmRoot(), "node-versions", `v${version}`, "installation");
  if (kind === "volta") {
    const root = join(voltaRoot(), "tools", "image", "node");
    const withoutV = join(root, version);
    if (await exists(withoutV)) return withoutV;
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
export async function adapterInstall(
  kind: AdapterId,
  version: string,
  run: RunCommand,
  options: { timeoutMs: number; signal?: AbortSignal },
): Promise<{ path: string; source: string }> {
  if (kind === "nvm") {
    await run(commandFor("nvm"), ["install", version], options);
  } else if (kind === "fnm") {
    await run(commandFor("fnm"), ["install", version], options);
  } else if (kind === "volta") {
    await run(commandFor("volta"), ["install", `node@${version}`], options);
  } else if (kind === "pyenv") {
    await run(commandFor("pyenv"), ["install", "-s", version], options);
  } else if (kind === "pyenv-win") {
    await run(commandFor("pyenv-win"), ["install", "-s", version], options);
  } else if (kind === "sdkman") {
    await run(commandFor("sdkman"), ["install", "java", version], options);
  } else if (kind === "gvm") {
    await run(commandFor("gvm"), ["install", `go${version}`], options);
  } else if (kind === "rustup") {
    await run(
      commandFor("rustup"),
      ["toolchain", "install", version, "--profile", "minimal"],
      options,
    );
  } else {
    throw new Error(`adapter ${kind} cannot install`);
  }
  return { path: await adapterVersionPath(kind, version, run), source: kind };
}

/** Remove one version through the manager. */
export async function adapterRemove(
  kind: AdapterId,
  version: string,
  run: RunCommand,
  timeoutMs: number,
): Promise<void> {
  if (kind === "nvm") {
    await run(commandFor("nvm"), ["uninstall", version], { timeoutMs });
  } else if (kind === "fnm") {
    await run(commandFor("fnm"), ["uninstall", version], { timeoutMs });
  } else if (kind === "volta") {
    await removeTree(await adapterVersionPath("volta", version, run));
  } else if (kind === "pyenv") {
    await run(commandFor("pyenv"), ["uninstall", "-f", version], { timeoutMs });
  } else if (kind === "pyenv-win") {
    await run(commandFor("pyenv-win"), ["uninstall", "-f", version], { timeoutMs });
  } else if (kind === "sdkman") {
    await run(commandFor("sdkman"), ["uninstall", "java", version], { timeoutMs });
  } else if (kind === "gvm") {
    await run(commandFor("gvm"), ["uninstall", `go${version}`], { timeoutMs });
  } else if (kind === "rustup") {
    await run(commandFor("rustup"), ["toolchain", "uninstall", version], { timeoutMs });
  } else {
    throw new Error(`adapter ${kind} cannot remove`);
  }
}

/** Extra variables a manager needs in addition to PATH and its home variable. */
export function adapterEnvPatch(kind: AdapterId, version: string): Record<string, string> {
  if (kind === "pyenv") return { PYENV_VERSION: version };
  if (kind === "pyenv-win") {
    return { PYENV_VERSION: version, PYENV_ROOT: dirname(pyenvWinRootSync()) };
  }
  if (kind === "fnm") return { FNM_DIR: fnmRoot() };
  if (kind === "volta") return { VOLTA_HOME: voltaRoot() };
  if (kind === "sdkman") return { SDKMAN_CANDIDATES_DIR: join(sdkmanRoot(), "..") };
  if (kind === "gvm") return { GVM_ROOT: gvmRoot() };
  if (kind === "rustup") {
    // Toolchain `bin` runs rustc/cargo; CARGO_HOME/bin holds the rustup proxy
    // and user-installed cargo subcommands, so both need to be on PATH.
    const cargoHome = process.env.CARGO_HOME?.trim() || join(homedir(), ".cargo");
    return { RUSTUP_TOOLCHAIN: version, CARGO_HOME: cargoHome };
  }
  return {};
}

/** Executable subdirectory relative to the version directory. */
export function adapterBinSubdir(kind: AdapterId, platform = process.platform): string {
  if (kind === "nvm" || kind === "fnm" || kind === "volta") {
    return platform === "win32" ? "" : "bin";
  }
  if (kind === "pyenv") return "bin";
  if (kind === "pyenv-win") return platform === "win32" ? "" : "bin";
  if (kind === "sdkman") return "bin";
  if (kind === "gvm") return "bin";
  if (kind === "rustup") return "bin";
  return "";
}
