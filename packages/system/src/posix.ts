import {
  chmod,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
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
  /** Lines that remain after every complete managed block is removed. */
  lines: string[];
  /** Index in `lines` where the next canonical block should be inserted. */
  insertAt: number;
  values: Record<string, string>;
  found: boolean;
}

function splitBlock(text: string): Block {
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

/** Injectable filesystem hooks for hermetic failure tests. */
export interface PosixWriteOptions {
  /** Replace the final rename; tests can make one target fail mid-commit. */
  rename?: (from: string, to: string) => Promise<void>;
  /** Resolve the real target of a symlinked profile; defaults to `realpath`. */
  realpath?: (file: string) => Promise<string>;
}

interface ProfilePlan {
  /** Candidate path callers asked for. */
  file: string;
  /** Real path actually written; differs when `file` is a symlink. */
  target: string;
  dialect: PosixProfileDialect;
  /** Content before the write; undefined when the profile did not exist yet. */
  before?: string;
  /** Permission bits to restore on the rewritten file (new files stay 0600). */
  mode?: number;
  content: string;
  tmp?: string;
}

function renderProfileText(
  text: string,
  changes: { set: Record<string, string>; unset: readonly string[] },
  dialect: PosixProfileDialect,
): string {
  const block = splitBlock(text);
  const values = { ...block.values, ...changes.set };
  for (const key of changes.unset) delete values[key];

  const before = block.lines.slice(0, block.insertAt);
  const after = block.lines.slice(block.insertAt);
  const lines = [...before];
  if (Object.keys(values).length > 0) {
    if (lines.length > 0 && lines[lines.length - 1]?.trim() !== "") lines.push("");
    lines.push(...renderBlockLines(values, dialect));
  }
  if (after.length > 0) {
    if (lines.length > 0 && lines[lines.length - 1]?.trim() !== "" && after[0]?.trim() !== "") {
      lines.push("");
    }
    lines.push(...after);
  }
  return lines.join("\n");
}

async function planProfile(
  changes: { set: Record<string, string>; unset: readonly string[] },
  file: string,
  dialect: PosixProfileDialect,
  options: PosixWriteOptions,
): Promise<ProfilePlan> {
  // R11: lstat first. A dangling symlink at `.profile` (or any candidate) must
  // be refused, not replaced by a regular file. Relying on readFile alone
  // reported ENOENT for a dangling link and then renamed over it.
  let exists = false;
  try {
    await lstat(file);
    exists = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  let before: string | undefined;
  let target = file;
  let mode: number | undefined;
  if (exists) {
    // R6: dotfiles are often symlinks. Renaming over the link would replace
    // the link itself; resolve it first so the real file keeps its link.
    const resolveReal = options.realpath ?? realpath;
    try {
      target = await resolveReal(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new EnvError(
          ErrorCode.providerFailed,
          `profile ${file} is a dangling symlink; refusing to replace the link`,
        );
      }
      throw error;
    }
    try {
      before = await readFile(target, "utf8");
      const info = await stat(target);
      if (info.isFile()) mode = info.mode & 0o777;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new EnvError(
          ErrorCode.providerFailed,
          `profile ${file} is a dangling symlink; refusing to replace the link`,
        );
      }
      throw error;
    }
  }
  return {
    file,
    target,
    dialect,
    ...(before !== undefined ? { before } : {}),
    ...(mode !== undefined ? { mode } : {}),
    content: renderProfileText(before ?? "", changes, dialect),
  };
}

async function verifyProfiles(
  plans: readonly ProfilePlan[],
  changes: { set: Record<string, string>; unset: readonly string[] },
): Promise<void> {
  for (const plan of plans) {
    const after = await readPosix(plan.target);
    for (const [key, value] of Object.entries(changes.set)) {
      if (after[key] !== value) {
        throw new EnvError(
          ErrorCode.verifyFailed,
          `profile read-back mismatch for ${key} in ${plan.file}`,
        );
      }
    }
    for (const key of changes.unset) {
      if (key in after) {
        throw new EnvError(
          ErrorCode.verifyFailed,
          `profile ${plan.file} still contains ${key} after removal`,
        );
      }
    }
  }
}

async function restorePlan(
  plan: ProfilePlan,
  renameFile: (from: string, to: string) => Promise<void>,
): Promise<void> {
  if (plan.before === undefined) {
    await rm(plan.target, { force: true });
    return;
  }
  const tmp = `${plan.target}.dsh-env-restore-${randomUUID().slice(0, 8)}.tmp`;
  try {
    const mode = plan.mode ?? 0o600;
    await writeFile(tmp, plan.before, { mode });
    await chmod(tmp, mode);
    await renameFile(tmp, plan.target);
  } finally {
    try {
      await rm(tmp, { force: true });
    } catch {
      // Best-effort cleanup of the restore temp file.
    }
  }
}

async function restoreCommitted(
  committed: readonly ProfilePlan[],
  renameFile: (from: string, to: string) => Promise<void>,
): Promise<string[]> {
  const failures: string[] = [];
  for (const plan of [...committed].reverse()) {
    try {
      await restorePlan(plan, renameFile);
    } catch (error) {
      failures.push(`${plan.file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return failures;
}

/**
 * Two-phase commit for one or more profiles (R4).
 *
 * Phase 1 writes every new content to a private temp file next to its target;
 * nothing visible changes until all temp files exist. Phase 2 renames each
 * temp file over its target. A failure in phase 2 or in the read-back check
 * restores every already-committed file from the captured original content, so
 * a multi-file write never leaves half of the startup files updated.
 */
async function commitProfiles(
  plans: readonly ProfilePlan[],
  changes: { set: Record<string, string>; unset: readonly string[] },
  options: PosixWriteOptions,
): Promise<void> {
  const renameFile = options.rename ?? rename;
  try {
    for (const plan of plans) {
      await mkdir(dirname(plan.target), { recursive: true });
      const tmp = `${plan.target}.dsh-env-${randomUUID().slice(0, 8)}.tmp`;
      const mode = plan.mode ?? 0o600;
      await writeFile(tmp, plan.content, { mode });
      await chmod(tmp, mode);
      plan.tmp = tmp;
    }
  } catch (error) {
    for (const plan of plans) {
      if (plan.tmp) {
        try {
          await rm(plan.tmp, { force: true });
        } catch {
          // Best-effort cleanup of uncommitted temp files.
        }
      }
    }
    throw error;
  }

  const committed: ProfilePlan[] = [];
  try {
    for (const plan of plans) {
      await renameFile(plan.tmp!, plan.target);
      plan.tmp = undefined;
      committed.push(plan);
    }
  } catch (error) {
    for (const plan of plans) {
      if (plan.tmp) {
        try {
          await rm(plan.tmp, { force: true });
        } catch {
          // Best-effort cleanup of uncommitted temp files.
        }
      }
    }
    const failures = await restoreCommitted(committed, renameFile);
    const detail = error instanceof Error ? error.message : String(error);
    if (failures.length > 0) {
      throw new EnvError(
        ErrorCode.providerFailed,
        `profile write failed (${detail}); restore also failed for ${failures.join("; ")}`,
        { cause: error },
      );
    }
    throw error;
  }

  try {
    await verifyProfiles(plans, changes);
  } catch (error) {
    const failures = await restoreCommitted(committed, renameFile);
    const detail = error instanceof Error ? error.message : String(error);
    if (failures.length > 0) {
      throw new EnvError(
        ErrorCode.providerFailed,
        `${detail}; restore also failed for ${failures.join("; ")}`,
        { cause: error },
      );
    }
    throw error;
  }
}

/** Merge set/unset operations into the managed block and rewrite the profile. */
export async function writePosix(
  changes: {
    set: Record<string, string>;
    unset: readonly string[];
  },
  file = posixProfilePath(),
  options: PosixWriteOptions = {},
): Promise<void> {
  const plan = await planProfile(changes, file, dialectOf(file), options);
  await commitProfiles([plan], changes, options);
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
 * plus the bash/zsh/fish files the user already has. The commit is two-phase
 * (all temp files, then all renames, restore on failure), and a failed
 * read-back throws so the system service can restore the scope as well.
 */
export async function writePosixProfiles(
  changes: {
    set: Record<string, string>;
    unset: readonly string[];
  },
  home = homedir(),
  options: PosixWriteOptions = {},
): Promise<void> {
  const plans: ProfilePlan[] = [];
  for (const target of await posixProfileTargets(home)) {
    plans.push(await planProfile(changes, target.file, target.dialect, options));
  }
  await commitProfiles(plans, changes, options);
}
