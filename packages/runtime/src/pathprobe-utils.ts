// R43: pure PATH value, segment rendering and version-command helpers.
import { execFile } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { sanitizeEnv } from "dsh-env-system";
import type { RuntimeSpec } from "./types.js";
import { parseVersion } from "./versions.js";

const execFileAsync = promisify(execFile);

/** Run one version command and return the combined output. */
export async function runVersionCommand(
  binary: string,
  args: readonly string[],
  timeoutMs: number,
  options: { hidden?: boolean } = {},
): Promise<string> {
  const needsShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(binary);
  const command = needsShell ? (process.env.ComSpec ?? "cmd.exe") : binary;
  const argv = needsShell
    ? [
        "/d",
        "/s",
        "/c",
        // cmd strips one outer quote pair; keep an extra pair so the quoted
        // executable path and its arguments survive intact.
        `""${binary}" ${args.map((arg) => `"${arg}"`).join(" ")}"`,
      ]
    : [...args];
  const { stdout, stderr } = await execFileAsync(command, argv, {
    windowsHide: options.hidden !== false,
    // cmd.exe must receive the already-quoted command line verbatim; without
    // this Node escapes the inner quotes and cmd reports “not recognized”.
    windowsVerbatimArguments: needsShell,
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    env: sanitizeEnv(process.env),
  });
  return `${stdout}\n${stderr}`.trim();
}

/** Expand `%VAR%` on Windows and `$VAR` / `${VAR}` elsewhere. */
export function expandPathValue(
  value: string,
  env: Record<string, string | undefined> = process.env,
  windows = process.platform === "win32",
): string {
  if (!windows) {
    return value.replace(
      /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/gu,
      (match, braced?: string, plain?: string) => env[braced ?? plain ?? ""] ?? match,
    );
  }
  const lookup = (name: string): string | undefined => {
    const wanted = name.toUpperCase();
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === wanted) return env[key];
    }
    return undefined;
  };
  return value.replace(/%([^%]+)%/gu, (match, name: string) => lookup(name) ?? match);
}

/**
 * Drop the quote pair some legacy PATH writers wrap around one segment.
 * `"C:\Program Files\x"` and `'~/bin'` both reach the prober as raw text.
 */
export function cleanPathSegment(segment: string): string {
  const value = segment.trim();
  const head = value[0];
  if (value.length >= 2 && (head === '"' || head === "'") && value.endsWith(head)) {
    return value.slice(1, -1).trim();
  }
  return value;
}

/** Version carried by a directory name, or by its parent for `bin` folders. */
export function folderVersion(dir: string): string | undefined {
  for (const candidate of [basename(dir), basename(dirname(dir))]) {
    const parsed = parseVersion(candidate);
    if (parsed) return parsed;
    const loose = candidate.match(/(\d+(?:\.\d+){1,3})/u);
    if (loose?.[1]) return loose[1];
  }
  return undefined;
}

/** Executable names a directory may contain for one runtime family. */
export function exeNames(spec: RuntimeSpec, windows: boolean): string[] {
  const base = basename(spec.exe);
  const stem = base.replace(/\.(exe|cmd|bat|ps1)$/iu, "");
  const names = new Set<string>([base]);
  if (windows) {
    for (const ext of [".exe", ".cmd", ".bat", ".ps1"]) names.add(`${stem}${ext}`);
  } else {
    names.add(stem);
  }
  return [...names];
}

/** Directory that a runtime's executables live in below one version root. */
export function exeDirOf(versionPath: string, binSubdir: string): string {
  return binSubdir ? join(versionPath, binSubdir) : versionPath;
}

/** Executable subdirectory inferred from the spec when none is configured. */
export function exeSubdirOf(spec: Pick<RuntimeSpec, "binSubdir" | "exe">, kindSubdir = ""): string {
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
export function renderPathSegment(
  envKey: string,
  binSubdir: string,
  windows: boolean,
  template?: string,
): string {
  const env = windows ? `%${envKey}%` : `$${envKey}`;
  const bin = binSubdir.trim().replace(/^[\\/]+|[\\/]+$/gu, "");
  const sep = windows ? "\\" : "/";
  const custom = template?.trim();
  if (!custom) return bin ? `${env}${sep}${bin}` : env;
  let text = custom
    .replace(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/giu, (_match, name: string) =>
      windows ? `%${name}%` : `$${name}`,
    )
    .replace(/\{env\}/giu, env)
    .replace(/\{home\}/giu, env)
    .replace(/\{bin\}/giu, bin);
  text = text.replace(/\\+/gu, "\\").replace(/\/+/gu, "/");
  if (windows) text = text.replace(/\//gu, "\\").replace(/\\+/gu, "\\");
  text = text.replace(/[\\/]+$/gu, "");
  return text;
}
