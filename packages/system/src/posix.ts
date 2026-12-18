import { chmod, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { EnvError, ErrorCode } from "dsh-env-core";

const BEGIN = "# >>> dsh-env-general >>>";
const END = "# <<< dsh-env-general <<<";

/** Syntax used by one managed shell profile block. */
export type PosixProfileDialect = "posix" | "fish";

/** One shell profile file that receives the managed block. */
export interface PosixProfileTarget {
  file: string;
  dialect: PosixProfileDialect;
}

/**
 * Startup files a user's terminal may read. `~/.profile` is always written
 * (the historical target); the other files are updated only when they already
 * exist, so the plugin never creates a zsh/bash/fish configuration a user does
 * not have.
 */
export const POSIX_PROFILE_CANDIDATES: readonly {
  name: string;
  dialect: PosixProfileDialect;
}[] = [
  { name: ".profile", dialect: "posix" },
  { name: ".bash_profile", dialect: "posix" },
  { name: ".bash_login", dialect: "posix" },
  { name: ".bashrc", dialect: "posix" },
  { name: ".zprofile", dialect: "posix" },
  { name: ".zshrc", dialect: "posix" },
  { name: ".config/fish/config.fish", dialect: "fish" },
];

const PROFILE_CANDIDATES = POSIX_PROFILE_CANDIDATES;

/** File that carries the managed block. */
export function posixProfilePath(): string {
  return join(homedir(), ".profile");
}

/** Files and syntax this platform should keep in sync for new terminals. */
export async function posixProfileTargets(home = homedir()): Promise<PosixProfileTarget[]> {
  const targets: PosixProfileTarget[] = [];
  for (const [index, candidate] of PROFILE_CANDIDATES.entries()) {
    const file = join(home, candidate.name);
    if (index === 0) {
      targets.push({ file, dialect: candidate.dialect });
      continue;
    }
    try {
      const info = await stat(file);
      if (info.isFile()) targets.push({ file, dialect: candidate.dialect });
    } catch {
      // Missing or unreadable candidate: leave it alone.
    }
  }
  return targets;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

const VAR_TOKEN = /\$[A-Za-z_][A-Za-z0-9_]*|\$\{[A-Za-z_][A-Za-z0-9_]*\}/g;

/**
 * Quote a PATH value while keeping `$DSH_*_HOME` style references expandable.
 * Single-quoting the whole value would turn the reference into a literal
 * directory name; leaving it bare would break paths that contain spaces.
 */
function shellWord(value: string): string {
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
function decodeShellWord(value: string): string {
  const trimmed = value.trim();
  let out = "";
  let index = 0;
  while (index < trimmed.length) {
    const char = trimmed[index]!;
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
    if (char === '"') {
      index += 1;
      while (index < trimmed.length) {
        const inner = trimmed[index]!;
        if (inner === '"') {
          index += 1;
          break;
        }
        if (inner === "\\" && index + 1 < trimmed.length && '"\\$`'.includes(trimmed[index + 1]!)) {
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

/**
 * Quote a fish value without letting command/glob expansion run. Literal
 * pieces use single quotes; variable references stay expandable (`"$VAR"` or
 * fish's brace form `{$VAR}`) only for PATH templates, mirroring POSIX.
 */
function fishWord(value: string, expand: boolean): string {
  if (!expand || !value.includes("$")) {
    return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  }
  let out = "";
  let last = 0;
  for (const match of value.matchAll(VAR_TOKEN)) {
    const index = match.index ?? 0;
    if (index > last) {
      out += `'${value.slice(last, index).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
    }
    const token = match[0];
    if (token.startsWith("${")) {
      out += `{$${token.slice(2, -1)}}`;
    } else {
      out += `"${token}"`;
    }
    last = index + token.length;
  }
  if (last < value.length) {
    out += `'${value.slice(last).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  }
  return out || "''";
}

/** Decode the subset of fish quoting this module writes, keeping `$VAR` text. */
function decodeFishWord(value: string): string {
  const text = value.trim();
  let out = "";
  let index = 0;
  while (index < text.length) {
    const char = text[index]!;
    if (char === "'") {
      index += 1;
      while (index < text.length) {
        const inner = text[index]!;
        if (inner === "'") {
          index += 1;
          break;
        }
        if (inner === "\\" && index + 1 < text.length) {
          const next = text[index + 1]!;
          if (next === "'" || next === "\\") {
            out += next;
            index += 2;
            continue;
          }
        }
        out += inner;
        index += 1;
      }
      continue;
    }
    if (char === '"') {
      index += 1;
      while (index < text.length) {
        const inner = text[index]!;
        if (inner === '"') {
          index += 1;
          break;
        }
        if (inner === "\\" && index + 1 < text.length && '"\\$'.includes(text[index + 1]!)) {
          out += text[index + 1];
          index += 2;
          continue;
        }
        out += inner;
        index += 1;
      }
      continue;
    }
    if (char === "{") {
      const braced = /^\{\$([A-Za-z_][A-Za-z0-9_]*)\}/u.exec(text.slice(index));
      if (braced?.[1]) {
        out += `\${${braced[1]}}`;
        index += braced[0].length;
        continue;
      }
    }
    if (char === "\\" && index + 1 < text.length) {
      out += text[index + 1];
      index += 2;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

interface Block {
  before: string[];
  values: Record<string, string>;
  after: string[];
  found: boolean;
}

function splitBlock(text: string): Block {
  const lines = text.split("\n");
  const begin = lines.findIndex((line) => line.trim() === BEGIN);
  const end =
    begin === -1 ? -1 : lines.findIndex((line, index) => index > begin && line.trim() === END);
  if (begin === -1 || end === -1) {
    return { before: lines, values: {}, after: [], found: false };
  }
  const values: Record<string, string> = {};
  for (const line of lines.slice(begin + 1, end)) {
    const exported = line.match(/^\s*export\s+([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (exported?.[1] && exported[2] !== undefined) {
      values[exported[1]] = decodeShellWord(exported[2]);
      continue;
    }
    const fish = line.match(/^\s*set\s+-gx\s+([A-Za-z_][A-Za-z0-9_]*)\s+(.*)$/);
    if (fish?.[1] && fish[2] !== undefined) {
      values[fish[1]] = decodeFishWord(fish[2]);
    }
  }
  return { before: lines.slice(0, begin), values, after: lines.slice(end + 1), found: true };
}

function dialectOf(file: string): PosixProfileDialect {
  return file.endsWith(".fish") ? "fish" : "posix";
}

function renderBlockLines(values: Record<string, string>, dialect: PosixProfileDialect): string[] {
  const lines = [BEGIN];
  for (const [key, value] of Object.entries(values)) {
    if (dialect === "fish") {
      lines.push(`set -gx ${key} ${fishWord(value, key === "PATH")}`);
    } else {
      lines.push(`export ${key}=${key === "PATH" ? shellWord(value) : shellQuote(value)}`);
    }
  }
  lines.push(END);
  return lines;
}

/** Read values managed in the shell profile block. */
export async function readPosix(file = posixProfilePath()): Promise<Record<string, string>> {
  try {
    const text = await readFile(file, "utf8");
    return splitBlock(text).values;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

async function writeOne(
  changes: {
    set: Record<string, string>;
    unset: readonly string[];
  },
  file: string,
  dialect: PosixProfileDialect,
): Promise<void> {
  let text = "";
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const block = splitBlock(text);
  const values = { ...block.values, ...changes.set };
  for (const key of changes.unset) delete values[key];

  const lines = [...block.before];
  if (lines.length > 0 && lines[lines.length - 1]?.trim() !== "") lines.push("");
  if (Object.keys(values).length > 0) lines.push(...renderBlockLines(values, dialect));
  if (block.after.length > 0) {
    if (lines[lines.length - 1]?.trim() !== "") lines.push("");
    lines.push(...block.after);
  }

  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${randomUUID().slice(0, 8)}`;
  await writeFile(tmp, lines.join("\n"), { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, file);

  const after = await readPosix(file);
  for (const [key, value] of Object.entries(changes.set)) {
    if (after[key] !== value) {
      throw new EnvError(ErrorCode.verifyFailed, `profile read-back mismatch for ${key}`);
    }
  }
  for (const key of changes.unset) {
    if (key in after) {
      throw new EnvError(ErrorCode.verifyFailed, `profile still contains ${key} after removal`);
    }
  }
}

/** Merge set/unset operations into the managed block and rewrite the profile. */
export async function writePosix(
  changes: {
    set: Record<string, string>;
    unset: readonly string[];
  },
  file = posixProfilePath(),
): Promise<void> {
  await writeOne(changes, file, dialectOf(file));
}

/** Read the managed blocks of every profile that exists for this home. */
export async function readPosixProfiles(home = homedir()): Promise<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const target of await posixProfileTargets(home)) {
    Object.assign(values, await readPosix(target.file));
  }
  return values;
}

/**
 * Write one consistent managed block to every existing startup file: `.profile`
 * plus the bash/zsh/fish files the user already has. A failed read-back throws
 * so the system service can restore every scope from its pre-write snapshot.
 */
export async function writePosixProfiles(
  changes: {
    set: Record<string, string>;
    unset: readonly string[];
  },
  home = homedir(),
): Promise<void> {
  for (const target of await posixProfileTargets(home)) {
    await writeOne(changes, target.file, target.dialect);
  }
}
