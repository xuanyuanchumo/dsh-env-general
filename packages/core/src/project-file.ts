/**
 * Minimal `.dshenv.toml` parser and nearest-marker discovery.
 *
 * Supported subset: `[project]` (`name`, `globs`) and `[env]` string entries.
 * Arrays must stay on one line. Unknown tables or keys are rejected instead of
 * being ignored, so a typo cannot silently change the effective environment.
 * @module dsh-env-core/project-file
 */

import { readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { EnvError, ErrorCode } from "./errors.js";
import { validateValue } from "./plan.js";

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const MAX_FILE_BYTES = 64 * 1024;
const MAX_GLOBS = 64;
const MAX_ENV = 256;
const MAX_PROJECT_NAME_CHARS = 128;

/** Parsed project marker. */
export interface ProjectFileInfo {
  /** Absolute marker path. */
  file: string;
  /** Directory that owns the project scope. */
  root: string;
  name: string;
  globs: string[];
  env: Record<string, string>;
}

function fail(file: string, line: number, message: string): never {
  throw new EnvError(ErrorCode.valueInvalid, `${file}:${line}: ${message}`);
}

/** Remove a trailing `#` comment while respecting both TOML quote styles. */
function stripComment(line: string): string {
  let quote = "";
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quote = "";
      continue;
    }
    if (quote === "'") {
      if (char === "'") quote = "";
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "#") return line.slice(0, index);
  }
  return line;
}

/** Split a single-line TOML array, keeping quoted commas intact. */
function splitArray(body: string, file: string, line: number): string[] {
  const values: string[] = [];
  let quote = "";
  let escaped = false;
  let start = 0;
  for (let index = 0; index <= body.length; index += 1) {
    const char = body[index];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quote = "";
      continue;
    }
    if (quote === "'") {
      if (char === "'") quote = "";
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "," || index === body.length) {
      const item = body.slice(start, index).trim();
      if (item.length > 0) {
        values.push(item);
      } else if (body.trim().length > 0 && (index < body.length || !body.trimEnd().endsWith(","))) {
        // A trailing comma is valid TOML (`[a,]`); a leading, doubled or
        // whitespace-only item is malformed and must not be silently dropped.
        fail(file, line, "empty item in string array");
      }
      start = index + 1;
    }
  }
  if (quote !== "") fail(file, line, "unterminated string in array");
  return values;
}

function parseString(raw: string, file: string, line: number): string {
  const text = raw.trim();
  if (text.startsWith('"')) {
    if (!text.endsWith('"') || text.length < 2)
      fail(file, line, "unterminated double-quoted string");
    try {
      return JSON.parse(text) as string;
    } catch {
      fail(file, line, "invalid escape sequence in string");
    }
  }
  if (text.startsWith("'")) {
    if (!text.endsWith("'") || text.length < 2)
      fail(file, line, "unterminated single-quoted string");
    const body = text.slice(1, -1);
    if (body.includes("'")) fail(file, line, "unexpected characters after single-quoted string");
    return body;
  }
  fail(file, line, "value must be a string or a single-line string array");
}

function parseArray(raw: string, file: string, line: number): string[] {
  const text = raw.trim();
  if (!text.startsWith("[") || !text.endsWith("]")) {
    fail(file, line, "array must start with [ and end with ] on the same line");
  }
  return splitArray(text.slice(1, -1), file, line).map((item) => parseString(item, file, line));
}

/** Parse one marker payload. `file` is used for diagnostics and root calculation. */
export function parseProjectFile(text: string, file = ".dshenv.toml"): ProjectFileInfo {
  if (Buffer.byteLength(text, "utf8") > MAX_FILE_BYTES) {
    throw new EnvError(ErrorCode.valueInvalid, `${file}: file exceeds ${MAX_FILE_BYTES} bytes`);
  }
  const absolute = isAbsolute(file) ? file : resolve(file);
  const project: { name?: string; globs?: string[] } = {};
  // Null prototype so legal POSIX names such as `constructor`, `toString` or
  // `__proto__` are stored as ordinary entries instead of colliding with or
  // being swallowed by Object.prototype.
  const env: Record<string, string> = Object.create(null) as Record<string, string>;
  const tables = new Set<string>();
  let table = "";
  let tableLine = 0;
  // A UTF-8 BOM is common from Windows editors; without stripping it the
  // first table header or key carries U+FEFF and fails parsing.
  const lines = text.replace(/^\uFEFF/u, "").split(/\r?\n/u);

  for (let index = 0; index < lines.length; index += 1) {
    const line = index + 1;
    const clean = stripComment(lines[index]!).trim();
    if (clean.length === 0) continue;
    if (clean.startsWith("[")) {
      const match = /^\[([A-Za-z][A-Za-z0-9_-]*)\]$/u.exec(clean);
      if (!match) fail(absolute, line, "invalid table header");
      const next = match[1]!;
      if (next !== "project" && next !== "env") fail(absolute, line, `unsupported table: ${next}`);
      if (tables.has(next)) fail(absolute, line, `duplicate table header: [${next}]`);
      tables.add(next);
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
        if (project.name !== undefined) fail(absolute, line, "duplicate key: name");
        project.name = parseString(raw, absolute, line);
        continue;
      }
      if (key === "globs") {
        if (project.globs !== undefined) fail(absolute, line, "duplicate key: globs");
        const parsedGlobs = parseArray(raw, absolute, line);
        if (parsedGlobs.some((item) => item.trim().length === 0)) {
          fail(absolute, line, "globs entries must not be empty");
        }
        project.globs = parsedGlobs;
        if (project.globs.length > MAX_GLOBS) {
          fail(absolute, line, `globs exceeds ${MAX_GLOBS} entries`);
        }
        continue;
      }
      fail(absolute, line, `unsupported [project] key: ${key}`);
    }
    if (table === "env") {
      if (!KEY_RE.test(key)) fail(absolute, line, `invalid environment variable name: ${key}`);
      if (key in env) fail(absolute, line, `duplicate environment variable: ${key}`);
      if (Object.keys(env).length >= MAX_ENV) {
        fail(absolute, line, `[env] exceeds ${MAX_ENV} entries`);
      }
      const parsed = parseString(raw, absolute, line);
      try {
        // Apply the same value rules as env_set/env_import here so preview and
        // activate agree: a marker that previews cleanly can never fail later
        // inside createEntry without a file/line diagnostic.
        env[key] = validateValue(parsed);
      } catch (error) {
        fail(absolute, line, error instanceof Error ? error.message : String(error));
      }
      continue;
    }
    fail(
      absolute,
      line,
      `key ${key} must be inside [project] or [env] (table opened at line ${tableLine})`,
    );
  }

  const root = dirname(absolute);
  const fallback = basename(root) || "project";
  const name = (project.name ?? fallback)
    .trim()
    .replace(/[\\/:*?"<>|]+/gu, "-")
    .replace(/\p{Cc}+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  if (name.length === 0) fail(absolute, 1, "project name is empty after sanitizing");
  if (name.length > MAX_PROJECT_NAME_CHARS) {
    fail(absolute, 1, `project name exceeds ${MAX_PROJECT_NAME_CHARS} characters`);
  }
  return {
    file: absolute,
    root,
    name,
    globs: project.globs ?? [],
    // Spread copies own keys with CreateDataProperty, so a literal `__proto__`
    // entry survives as an own data property on the returned plain object.
    env: { ...env },
  };
}

/** Find the nearest marker from `cwd` up to the filesystem root. */
export function discoverProjectFile(
  cwd: string,
  fileName = ".dshenv.toml",
  maxDepth = 32,
): ProjectFileInfo | undefined {
  let dir = resolve(cwd);
  try {
    if (statSync(dir).isFile()) dir = dirname(dir);
  } catch {
    // A missing working directory is still walked upward; the marker itself
    // decides whether the caller gets a result.
  }
  for (let depth = 0; depth <= maxDepth; depth += 1) {
    const file = isAbsolute(fileName) ? fileName : join(dir, fileName);
    let info: ReturnType<typeof statSync> | undefined;
    try {
      info = statSync(file);
    } catch {
      // Missing or unreadable: keep walking upward.
    }
    if (info?.isFile()) {
      // Bound the read before touching the file: a stray multi-gigabyte
      // `.dshenv.toml` must fail with a size error, not exhaust memory.
      if (info.size > MAX_FILE_BYTES) {
        throw new EnvError(ErrorCode.valueInvalid, `${file}: file exceeds ${MAX_FILE_BYTES} bytes`);
      }
      return parseProjectFile(readFileSync(file, "utf8"), file);
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}
