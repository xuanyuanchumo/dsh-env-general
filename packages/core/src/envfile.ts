import { EnvError, ErrorCode } from "./errors.js";
import { validateKey, validateValue } from "./plan.js";

/** One parsed variable line. */
export interface EnvFileRecord {
  key: string;
  value: string;
}

/** Output formats supported by export. */
export type EnvFileFormat = "json" | "dotenv" | "yaml";

const ASSIGN_RE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;
const AFTER_QUOTE_RE = /^\s*(?:#.*)?$/u;

function unquoteDouble(raw: string): string {
  return raw.replace(/\\([nrt"\\])/g, (_match, code: string) => {
    if (code === "n") return "\n";
    if (code === "r") return "\r";
    if (code === "t") return "\t";
    return code;
  });
}

interface QuotedResult {
  value: string;
  /** Index of the physical line that holds the closing quote. */
  lastIndex: number;
}

function unterminated(line: number): never {
  throw new EnvError(ErrorCode.valueInvalid, `line ${line}: unterminated quote`);
}

function afterQuote(rest: string, line: number): void {
  if (!AFTER_QUOTE_RE.test(rest)) {
    throw new EnvError(ErrorCode.valueInvalid, `line ${line}: unexpected text after closing quote`);
  }
}

/**
 * Read a single- or double-quoted value that may span physical lines. The
 * opening quote is already consumed from `first`; `lines[startIndex]` is the
 * line that owns it. Returns the decoded value, preserving literal newlines
 * and escape sequences (`\n`, `\r`, `\t`, `\"`, `\\`).
 */
function readQuoted(
  lines: readonly string[],
  startIndex: number,
  first: string,
  quote: "'" | '"',
  startLine: number,
): QuotedResult {
  let content = "";
  let current = first;
  let lineIndex = startIndex;
  while (true) {
    if (quote === "'") {
      const close = current.indexOf("'");
      if (close >= 0) {
        content += current.slice(0, close);
        afterQuote(current.slice(close + 1), startLine);
        return { value: content, lastIndex: lineIndex };
      }
      content += current;
    } else {
      let offset = 0;
      while (offset < current.length) {
        const char = current[offset]!;
        if (char === "\\") {
          if (offset + 1 < current.length) {
            content += char + current[offset + 1]!;
            offset += 2;
            continue;
          }
          // A trailing backslash belongs to the value; the newline stays a
          // literal newline rather than silently escaping it.
          content += char;
          offset += 1;
          continue;
        }
        if (char === '"') {
          afterQuote(current.slice(offset + 1), startLine);
          return { value: unquoteDouble(content), lastIndex: lineIndex };
        }
        content += char;
        offset += 1;
      }
    }
    lineIndex += 1;
    if (lineIndex >= lines.length) unterminated(startLine);
    content += "\n";
    current = lines[lineIndex]!;
  }
}

/**
 * Parse a `.env` document. Supports comments, `export` prefixes, single and
 * double quotes (including quoted values that span lines), empty values and
 * duplicate keys (last one wins). Values are never executed or interpolated;
 * `${VAR}` stays literal.
 */
export function parseEnvFile(text: string): EnvFileRecord[] {
  const rows = new Map<string, string>();
  // Windows editors commonly save `.env` as UTF-8 with a BOM; without this
  // strip the first key starts with U+FEFF and fails the name validation.
  const lines = text
    .replace(/^\uFEFF/u, "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    // Keep trailing whitespace on the first physical line: inside an unclosed
    // quoted value those spaces are data, not formatting.
    const line = lines[index]!.replace(/^\s+/u, "");
    if (line.trim().length === 0 || line.startsWith("#")) continue;
    const match = ASSIGN_RE.exec(line);
    if (!match) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `line ${lineNumber}: expected KEY=VALUE, got "${line.trim().slice(0, 40)}"`,
      );
    }
    const key = validateKey(match[1]!);
    const raw = (match[2] ?? "").trimStart();
    let value: string;
    if (raw.startsWith("'") || raw.startsWith('"')) {
      const quote = raw[0] as "'" | '"';
      const parsed = readQuoted(lines, index, raw.slice(1), quote, lineNumber);
      index = parsed.lastIndex;
      value = parsed.value;
    } else {
      const inline = raw.search(/\s#/);
      value = (inline >= 0 ? raw.slice(0, inline) : raw).trimEnd();
    }
    rows.set(key, validateValue(value));
  }
  return [...rows].map(([key, value]) => ({ key, value }));
}

function quoteDotenv(value: string): string {
  if (value === "") return "";
  if (/^[A-Za-z0-9_./:\\@%+=,-]*$/.test(value)) return value;
  return `"${value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")}"`;
}

/** Serialize a value map as a `.env` document. */
export function toDotenv(values: Readonly<Record<string, string>>): string {
  return (
    Object.keys(values)
      .sort()
      .map((key) => `${key}=${quoteDotenv(String(values[key] ?? ""))}`)
      .join("\n") + "\n"
  );
}

/** Serialize a value map as a YAML mapping; every scalar is JSON-quoted. */
export function toYaml(values: Readonly<Record<string, string>>): string {
  return (
    Object.keys(values)
      .sort()
      .map((key) => `${key}: ${JSON.stringify(String(values[key] ?? ""))}`)
      .join("\n") + "\n"
  );
}

/** Render an exported value map in the requested format. */
export function formatEnvExport(
  values: Readonly<Record<string, string>>,
  format: EnvFileFormat,
): string {
  if (format === "dotenv") return toDotenv(values);
  if (format === "yaml") return toYaml(values);
  return JSON.stringify(values, null, 2) + "\n";
}
