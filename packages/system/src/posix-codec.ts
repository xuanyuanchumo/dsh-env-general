// R43: POSIX profile shell-word parsing, managed block codec and profile discovery.
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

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

export interface Block {
  /** Lines that remain after every complete managed block is removed. */
  lines: string[];
  /** Index in `lines` where the next canonical block should be inserted. */
  insertAt: number;
  values: Record<string, string>;
  found: boolean;
}

export function splitBlock(text: string): Block {
  const lines = text === "" ? [] : text.split("\n");
  const kept: string[] = [];
  const values: Record<string, string> = {};
  let insertAt = -1;
  let found = false;
  for (let index = 0; index < lines.length;) {
    const line = lines[index]!;
    if (line.trim() !== BEGIN) {
      kept.push(line);
      index += 1;
      continue;
    }
    let end = -1;
    for (let probe = index + 1; probe < lines.length; probe += 1) {
      if (lines[probe]!.trim() === END) {
        end = probe;
        break;
      }
    }
    if (end < 0) {
      // Keep an unterminated block verbatim; a later complete block can still
      // be recognized without destroying user text.
      kept.push(line);
      index += 1;
      continue;
    }
    if (insertAt < 0) insertAt = kept.length;
    found = true;
    // Duplicate blocks are merged in file order (the later assignment wins)
    // and collapsed into one canonical block on the next write, so a stale
    // second block can never keep exporting a removed variable.
    for (const inner of lines.slice(index + 1, end)) {
      const exported = inner.match(/^\s*export\s+([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (exported?.[1] && exported[2] !== undefined) {
        values[exported[1]] = decodeShellWord(exported[2]);
        continue;
      }
      const fish = inner.match(/^\s*set\s+-gx\s+([A-Za-z_][A-Za-z0-9_]*)\s+(.*)$/);
      if (fish?.[1] && fish[2] !== undefined) {
        values[fish[1]] = decodeFishWord(fish[2]);
      }
    }
    index = end + 1;
  }
  return { lines: kept, insertAt: insertAt < 0 ? kept.length : insertAt, values, found };
}

export function dialectOf(file: string): PosixProfileDialect {
  return file.endsWith(".fish") ? "fish" : "posix";
}

export function renderBlockLines(
  values: Record<string, string>,
  dialect: PosixProfileDialect,
): string[] {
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
