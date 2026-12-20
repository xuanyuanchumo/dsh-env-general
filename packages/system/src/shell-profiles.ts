/**
 * Static inventory of shell startup files. POSIX rc files are parsed for
 * `export`/bare/fish assignments; Windows additionally reads the PowerShell 7
 * and Windows PowerShell 5.1 profiles so the shell domain covers the host's
 * native terminal as well as Git Bash.
 * @module dsh-env-system/shell-profiles
 */

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** Shell rc inventory with provenance. */
export interface ShellProfileRead {
  files: string[];
  values: Record<string, string>;
  /** Keys whose value contains `$`, `${…}` or backticks rather than a literal. */
  unresolved: string[];
}

/** Candidate POSIX shell rc files, in the order a login shell would source them. */
export function shellProfileFiles(home = homedir()): string[] {
  return [".profile", ".bash_profile", ".bashrc", ".zshrc", ".config/fish/config.fish"].map(
    (name) => join(home, name),
  );
}

const EXPORT_LINE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/u;
const FISH_LINE = /^set\s+(?:-[A-Za-z]+\s+)*([A-Za-z_][A-Za-z0-9_]*)\s+(.+)$/u;
// `$` and backticks mean the value is an expression, not a literal we can copy.
const EXPANSION = /[$`]/u;

/** Strip one matched quote pair and any trailing unquoted comment. */
function shellValue(raw: string): string {
  const text = raw.trim();
  const head = text[0];
  if (text.length >= 2 && (head === '"' || head === "'") && text.endsWith(head)) {
    return text.slice(1, -1).trim();
  }
  // A `#` only starts a comment after whitespace; paths such as `a#b` stay whole.
  const comment = text.search(/\s#/u);
  return (comment === -1 ? text : text.slice(0, comment)).trim();
}

/**
 * Parse `export KEY=VALUE`, bare `KEY=VALUE` and fish `set -gx KEY VALUE` lines
 * at column zero. Lines inside `if`/function bodies are indented and therefore
 * skipped: the reader reports what a shell would export, not what it might
 * conditionally export.
 */
export function parseShellProfile(text: string): {
  values: Record<string, string>;
  unresolved: string[];
} {
  const values: Record<string, string> = {};
  const unresolved: string[] = [];
  for (const line of text.replace(/^\uFEFF/u, "").split(/\r?\n/u)) {
    if (!line || /^[\s#]/u.test(line)) continue;
    const match = FISH_LINE.exec(line) ?? EXPORT_LINE.exec(line);
    if (!match?.[1] || match[2] === undefined) continue;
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
  return { values, unresolved };
}

/** Read every existing rc file; later files win, matching shell sourcing order. */
export async function readShellProfiles(files = shellProfileFiles()): Promise<ShellProfileRead> {
  const values: Record<string, string> = {};
  const unresolved = new Set<string>();
  const read: string[] = [];
  for (const file of files) {
    let text: string;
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
  return { files: read, values, unresolved: [...unresolved] };
}

/**
 * PowerShell profile candidates for the current user, in load order. Windows
 * PowerShell 5.1 comes before PowerShell 7 so the newer host profile wins when
 * both define the same key.
 */
export function powershellProfileFiles(
  home = homedir(),
  env: NodeJS.ProcessEnv = process.env,
  joinPath: typeof join = join,
): string[] {
  const documents = [joinPath(home, "Documents")];
  if (env.OneDrive) documents.push(joinPath(env.OneDrive, "Documents"));
  if (env.USERPROFILE && env.USERPROFILE.toLowerCase() !== home.toLowerCase()) {
    documents.push(joinPath(env.USERPROFILE, "Documents"));
  }
  const files: string[] = [];
  for (const base of documents) {
    for (const folder of ["WindowsPowerShell", "PowerShell"]) {
      for (const name of ["profile.ps1", "Microsoft.PowerShell_profile.ps1"]) {
        const file = joinPath(base, folder, name);
        if (!files.includes(file)) files.push(file);
      }
    }
  }
  return files;
}

const PS_ENV_LINE = /^\$env:([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+?)\s*$/u;
const PS_SET_ITEM_LINE =
  /^Set-Item\s+-Path\s+['"]?Env:([A-Za-z_][A-Za-z0-9_]*)['"]?\s+-Value\s+(.+?)\s*$/iu;

function parsePowerShellWord(raw: string): { value: string; unresolved: boolean } | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  const head = text[0];
  if (head === "'") {
    let out = "";
    let index = 1;
    while (index < text.length) {
      const char = text[index]!;
      if (char === "'") {
        if (text[index + 1] === "'") {
          out += "'";
          index += 2;
          continue;
        }
        const rest = text.slice(index + 1).trim();
        if (rest && !rest.startsWith("#")) return undefined;
        return { value: out, unresolved: false };
      }
      out += char;
      index += 1;
    }
    return undefined;
  }
  if (head === '"') {
    let out = "";
    let index = 1;
    let unresolved = false;
    while (index < text.length) {
      const char = text[index]!;
      if (char === '"') {
        if (text[index + 1] === '"') {
          out += '"';
          index += 2;
          continue;
        }
        const rest = text.slice(index + 1).trim();
        if (rest && !rest.startsWith("#")) return undefined;
        return { value: out, unresolved };
      }
      if (char === "`" && index + 1 < text.length) {
        out += text[index + 1]!;
        index += 2;
        continue;
      }
      if (char === "$") unresolved = true;
      out += char;
      index += 1;
    }
    return undefined;
  }
  const comment = text.search(/\s#/u);
  const value = (comment === -1 ? text : text.slice(0, comment)).trim();
  if (!value) return undefined;
  return { value, unresolved: /[$`(;|]/u.test(value) };
}

/**
 * Parse unconditional column-zero PowerShell environment assignments:
 * `$env:NAME = 'literal'` and `Set-Item -Path Env:NAME -Value 'literal'`.
 * Double-quoted values with `$` expansion stay verbatim and are marked
 * unresolved, matching the POSIX reader's contract.
 */
export function parsePowerShellProfile(text: string): {
  values: Record<string, string>;
  unresolved: string[];
} {
  const values: Record<string, string> = {};
  const unresolved: string[] = [];
  for (const line of text.replace(/^\uFEFF/u, "").split(/\r?\n/u)) {
    if (!line || /^[\s#]/u.test(line)) continue;
    const match = PS_ENV_LINE.exec(line) ?? PS_SET_ITEM_LINE.exec(line);
    if (!match?.[1] || match[2] === undefined) continue;
    const parsed = parsePowerShellWord(match[2]);
    if (!parsed || parsed.value === "") continue;
    const key = match[1];
    values[key] = parsed.value;
    if (parsed.unresolved) {
      if (!unresolved.includes(key)) unresolved.push(key);
    } else {
      const index = unresolved.indexOf(key);
      if (index !== -1) unresolved.splice(index, 1);
    }
  }
  return { values, unresolved };
}

/**
 * Read the Windows terminal environment statically: Git Bash rc files first,
 * then Windows PowerShell 5.1 and PowerShell 7 profiles (PowerShell 7 last).
 */
export async function readWindowsShellProfiles(
  home = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<ShellProfileRead> {
  const values: Record<string, string> = {};
  const unresolved = new Set<string>();
  const files: string[] = [];
  const apply = (parsed: { values: Record<string, string>; unresolved: string[] }): void => {
    for (const [key, value] of Object.entries(parsed.values)) {
      values[key] = value;
      if (parsed.unresolved.includes(key)) unresolved.add(key);
      else unresolved.delete(key);
    }
  };

  const bash = await readShellProfiles(shellProfileFiles(home));
  files.push(...bash.files);
  apply(bash);

  for (const file of powershellProfileFiles(home, env)) {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch {
      continue;
    }
    files.push(file);
    const parsed = parsePowerShellProfile(text);
    apply(parsed);
    // A literal later assignment clears a previous unresolved mark for the key.
    for (const key of parsed.unresolved) unresolved.add(key);
  }
  return { files, values, unresolved: [...unresolved] };
}
