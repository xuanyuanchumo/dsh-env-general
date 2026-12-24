// R43: version-file grammar helpers (TOML, mise, line formats).
import type { VersionFileFormat, VersionPin } from "./version-files.js";

/** Runtime id aliases used by asdf/mise-style files. */
const TOOL_ALIASES: Record<string, string> = {
  node: "node",
  nodejs: "node",
  "node.js": "node",
  python: "python",
  python3: "python",
  ruby: "ruby",
  yarn: "yarn",
  go: "go",
  golang: "go",
  rust: "rust",
  java: "java",
  maven: "maven",
  gradle: "gradle",
  dotnet: "dotnet",
  "dotnet-core": "dotnet",
};

/** Files scanned in this order; the first pin per runtime wins. */
export const FILE_FORMATS: Array<{ file: string; format: VersionFileFormat }> = [
  { file: ".nvmrc", format: "nvm" },
  { file: ".node-version", format: "node-version" },
  { file: ".python-version", format: "python-version" },
  { file: ".ruby-version", format: "ruby-version" },
  { file: ".java-version", format: "java-version" },
  { file: ".sdkmanrc", format: "sdkman" },
  // mise's TOML model wins over the asdf-compatible .tool-versions file.
  { file: "mise.toml", format: "mise" },
  { file: ".mise.toml", format: "mise" },
  { file: ".tool-versions", format: "tool-versions" },
  { file: "rust-toolchain.toml", format: "rust-toolchain" },
  { file: "rust-toolchain", format: "rust-toolchain" },
  { file: "global.json", format: "global-json" },
  { file: "package.json", format: "package-json" },
];

/** Strip a leading `v` only when it prefixes a numeric version. */
export function cleanValue(value: string): string {
  return value.trim().replace(/^v(?=\d)/u, "");
}

/** Extract the numeric core from a vendor-prefixed value such as `temurin-21`. */
export function numericVersion(value: string): string {
  const match =
    /(\d+(?:\.\d+){0,2})(?:[-+_].*)?$/u.exec(value) ?? /(\d+(?:\.\d+){0,2})/u.exec(value);
  return match?.[1] ?? value;
}

/** Remove a TOML comment while leaving `#` inside quoted strings untouched. */
function stripTomlComment(source: string): string {
  let quote: "'" | '"' | undefined;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (quote) {
      if (quote === '"' && escaped) {
        escaped = false;
        continue;
      }
      if (quote === '"' && char === "\\") {
        escaped = true;
        continue;
      }
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "#") return source.slice(0, index);
  }
  return source;
}

/** Track array/inline-table nesting outside quoted strings. */
function tomlDepth(source: string): number {
  let depth = 0;
  let quote: "'" | '"' | undefined;
  let escaped = false;
  for (const char of source) {
    if (quote) {
      if (quote === '"' && escaped) {
        escaped = false;
        continue;
      }
      if (quote === '"' && char === "\\") {
        escaped = true;
        continue;
      }
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "[" || char === "{") depth += 1;
    else if (char === "]" || char === "}") depth -= 1;
  }
  return depth;
}

/**
 * Split TOML source into logical assignments. Multi-line arrays and inline
 * tables stay in one statement, so a version declaration cannot be lost just
 * because the project wrapped it.
 */
function tomlStatements(source: string): Array<{ text: string; line: number }> {
  const statements: Array<{ text: string; line: number }> = [];
  let buffer = "";
  let start = 1;
  for (const [index, raw] of source.split(/\r?\n/u).entries()) {
    const line = stripTomlComment(raw);
    if (!buffer && !line.trim()) continue;
    if (!buffer) start = index + 1;
    buffer = buffer ? `${buffer}\n${line}` : line;
    if (tomlDepth(buffer) <= 0) {
      if (buffer.trim()) statements.push({ text: buffer, line: start });
      buffer = "";
    }
  }
  if (buffer.trim()) statements.push({ text: buffer, line: start });
  return statements;
}

/** Find the first `=` outside a quoted TOML key. */
function splitTomlAssignment(source: string): { key: string; value: string } | undefined {
  let quote: "'" | '"' | undefined;
  let escaped = false;
  for (const [index, char] of [...source].entries()) {
    if (quote) {
      if (quote === '"' && escaped) {
        escaped = false;
        continue;
      }
      if (quote === '"' && char === "\\") {
        escaped = true;
        continue;
      }
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "=") {
      return { key: source.slice(0, index), value: source.slice(index + 1) };
    }
  }
  return undefined;
}

/** Decode the simple quoted-string forms used by version declarations. */
function decodeTomlString(source: string): string | undefined {
  if (source.length < 2) return undefined;
  const quote = source[0];
  if ((quote !== '"' && quote !== "'") || source.at(-1) !== quote) return undefined;
  const body = source.slice(1, -1);
  if (quote === "'") return body;
  return body
    .replace(/\\(["\\])/gu, "$1")
    .replace(/\\n/gu, "\n")
    .replace(/\\t/gu, "\t");
}

function unquoteTomlKey(source: string): string {
  return decodeTomlString(source.trim()) ?? source.trim();
}

/** Parse a TOML string array, reporting bare (non-string) entries. */
function parseTomlStringArray(source: string): { values: string[]; warning?: string } {
  const body = source.slice(1, -1);
  const matches = [...body.matchAll(/("(?:\\.|[^"\\])*"|'(?:[^']*)')/gu)].map(
    (match) => decodeTomlString(match[1] ?? "") ?? "",
  );
  const leftovers = body.replace(/("(?:\\.|[^"\\])*"|'(?:[^']*)')/gu, "").replace(/[\s,]/gu, "");
  if (leftovers) return { values: matches, warning: "版本数组只能包含字符串" };
  return { values: matches };
}

/** Parse a mise tool value: string, string array, or `{ version = ... }`. */
function parseMiseValue(source: string): { versions: string[]; warning?: string } {
  const value = source.trim();
  const scalar = decodeTomlString(value);
  if (scalar !== undefined) return { versions: [scalar] };
  if (value.startsWith("[")) {
    if (!value.endsWith("]")) return { versions: [], warning: "版本数组缺少 ]" };
    const parsed = parseTomlStringArray(value);
    return {
      versions: parsed.values,
      ...(parsed.warning ? { warning: parsed.warning } : {}),
    };
  }
  if (value.startsWith("{")) {
    if (!value.endsWith("}")) return { versions: [], warning: "inline table 缺少 }" };
    const match = /(?:^|[,{}])\s*version\s*=\s*("(?:\\.|[^"\\])*"|'(?:[^']*)'|\[[^\]]*\])/u.exec(
      value,
    );
    if (!match) return { versions: [], warning: "inline table 缺少 version" };
    return parseMiseValue(match[1] ?? "");
  }
  return {
    versions: [],
    warning: "值必须是字符串、字符串数组或含 version 的 inline table",
  };
}

/**
 * Parse `mise.toml` `[tools]` declarations. Only runtime pins are read; env,
 * tasks, settings and unknown namespaced tools stay untouched. A bare tool
 * name maps through the same aliases as `.tool-versions`.
 */
export function parseMise(file: string, text: string): { pins: VersionPin[]; warnings: string[] } {
  const pins: VersionPin[] = [];
  const warnings: string[] = [];
  let section = "";
  for (const statement of tomlStatements(text)) {
    const trimmed = statement.text.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      section = trimmed.replace(/^\[+/u, "").replace(/\]+$/u, "").trim();
      continue;
    }
    if (section !== "tools" && !section.startsWith("tools.")) continue;
    const assignment = splitTomlAssignment(statement.text);
    if (!assignment) continue;
    const key = unquoteTomlKey(assignment.key);
    let toolName = key;
    if (section.startsWith("tools.")) {
      if (key !== "version") continue;
      toolName = unquoteTomlKey(section.slice("tools.".length));
    }
    const runtimeId = TOOL_ALIASES[toolName.toLowerCase()];
    if (!runtimeId) {
      // `cargo:`, `npm:` and `pipx:` tools are intentionally out of scope.
      if (!toolName.includes(":")) {
        warnings.push(`${file}:${statement.line}: 未识别的工具 ${toolName}`);
      }
      continue;
    }
    const parsed = parseMiseValue(assignment.value);
    if (parsed.warning) {
      warnings.push(`${file}:${statement.line}: ${toolName}: ${parsed.warning}`);
    }
    const clean = parsed.versions.map(cleanValue).filter((value) => value && value !== "system");
    if (clean.length === 0) continue;
    pins.push({
      file,
      format: "mise",
      runtimeId,
      raw: clean[0]!,
      requested: numericVersion(clean[0]!),
      alternatives: clean.slice(1),
      line: statement.line,
    });
  }
  return { pins, warnings };
}

/** Parse one line-oriented file into pins. */
export function parseLines(
  file: string,
  format: VersionFileFormat,
  text: string,
  runtimeId?: string,
): { pins: VersionPin[]; warnings: string[] } {
  const pins: VersionPin[] = [];
  const warnings: string[] = [];
  const lines = text.split(/\r?\n/u);
  for (const [index, source] of lines.entries()) {
    const line = source.trim();
    if (!line || line.startsWith("#")) continue;
    if (format === "tool-versions" || format === "sdkman") {
      const parts = line.split(/\s+/u);
      let key: string;
      let values: string[];
      if (format === "sdkman") {
        const [name, value] = line.split("=", 2);
        if (!name || !value) continue;
        key = name.trim();
        values = [value.trim()];
      } else {
        key = parts.shift() ?? "";
        values = parts;
      }
      const mapped = TOOL_ALIASES[key.toLowerCase()];
      if (!mapped) {
        warnings.push(`${file}:${index + 1}: 未识别的工具 ${key}`);
        continue;
      }
      const clean = values.map(cleanValue).filter((value) => value && value !== "system");
      if (clean.length === 0) continue;
      pins.push({
        file,
        format,
        runtimeId: mapped,
        raw: clean[0]!,
        requested: numericVersion(clean[0]!),
        alternatives: clean.slice(1),
        line: index + 1,
      });
      continue;
    }
    const value = cleanValue(line);
    if (!value || value === "system") continue;
    const requested =
      format === "python-version" || format === "ruby-version"
        ? numericVersion(value)
        : runtimeId === "node" && (value === "node" || /^lts(?:\/|$)/iu.test(value))
          ? value === "node"
            ? "latest"
            : "lts"
          : value;
    pins.push({
      file,
      format,
      runtimeId: runtimeId ?? "node",
      raw: value,
      requested,
      line: index + 1,
    });
  }
  return { pins, warnings };
}
