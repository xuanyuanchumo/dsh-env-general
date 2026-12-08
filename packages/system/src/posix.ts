import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { EnvError, ErrorCode } from "dsh-env-core";

const BEGIN = "# >>> dsh-env-general >>>";
const END = "# <<< dsh-env-general <<<";

/** File that carries the managed block. */
export function posixProfilePath(): string {
  return join(homedir(), ".profile");
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/'\\''/g, "'");
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\(["\\$`])/g, "$1");
  }
  return trimmed;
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
    const match = line.match(/^\s*export\s+([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (match?.[1] && match[2] !== undefined) values[match[1]] = unquote(match[2]);
  }
  return { before: lines.slice(0, begin), values, after: lines.slice(end + 1), found: true };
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

/** Merge set/unset operations into the managed block and rewrite the profile. */
export async function writePosix(
  changes: {
    set: Record<string, string>;
    unset: readonly string[];
  },
  file = posixProfilePath(),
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
  if (Object.keys(values).length > 0) {
    lines.push(BEGIN);
    for (const [key, value] of Object.entries(values)) {
      lines.push(`export ${key}=${shellQuote(value)}`);
    }
    lines.push(END);
  }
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
