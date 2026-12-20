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

function unquoteDouble(raw: string): string {
  return raw.replace(/\\([nrt"\\])/g, (_match, code: string) => {
    if (code === "n") return "\n";
    if (code === "r") return "\r";
    if (code === "t") return "\t";
    return code;
  });
}

/**
 * Parse a `.env` document. Supports comments, `export` prefixes, single and
 * double quotes, empty values and duplicate keys (last one wins).
 * Values are never executed or interpolated; `${VAR}` stays literal.
 */
export function parseEnvFile(text: string): EnvFileRecord[] {
  const rows = new Map<string, string>();
  // Windows editors commonly save `.env` as UTF-8 with a BOM; without this
  // strip the first key starts with U+FEFF and fails the name validation.
  const lines = text
    .replace(/^\uFEFF/u, "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  for (const [index, rawLine] of lines.entries()) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const match = ASSIGN_RE.exec(line);
    if (!match) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `line ${index + 1}: expected KEY=VALUE, got "${line.slice(0, 40)}"`,
      );
    }
    const key = validateKey(match[1]!);
    let raw = (match[2] ?? "").trim();
    let value: string;
    if (raw.startsWith("'")) {
      const match = /^'([^']*)'(\s*(?:#.*)?)?$/.exec(raw);
      if (!match) {
        throw new EnvError(ErrorCode.valueInvalid, `line ${index + 1}: unterminated quote`);
      }
      value = match[1] ?? "";
    } else if (raw.startsWith('"')) {
      const match = /^"((?:\\.|[^"\\])*)"(\s*(?:#.*)?)?$/.exec(raw);
      if (!match) {
        throw new EnvError(ErrorCode.valueInvalid, `line ${index + 1}: unterminated quote`);
      }
      value = unquoteDouble(match[1] ?? "");
    } else {
      const inline = raw.search(/\s#/);
      if (inline >= 0) raw = raw.slice(0, inline);
      value = raw.trimEnd();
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
