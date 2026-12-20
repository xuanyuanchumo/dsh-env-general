/**
 * Read-only import of ecosystem version files.
 *
 * The parser never writes the source files. It maps common version pins
 * (`.nvmrc`, `.python-version`, `.tool-versions`, `global.json`, ...) to the
 * runtime families this plugin manages, so a project can be inspected before
 * any scope is changed.
 */

import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

/** File formats understood by the importer. */
export const VERSION_FILE_FORMATS = [
  "nvm",
  "node-version",
  "python-version",
  "ruby-version",
  "mise",
  "tool-versions",
  "rust-toolchain",
  "global-json",
  "sdkman",
  "java-version",
  "package-json",
] as const;

export type VersionFileFormat = (typeof VERSION_FILE_FORMATS)[number];

/** One requested runtime version found in a file. */
export interface VersionPin {
  /** File name relative to the project root. */
  file: string;
  format: VersionFileFormat;
  runtimeId: string;
  /** Raw value as written, before vendor/prefix normalization. */
  raw: string;
  /** Value passed to the version matcher. */
  requested: string;
  /** Additional versions on the same line (tool-versions allows fallbacks). */
  alternatives?: string[];
  /** True when `requested` is a compatibility range, not an installable version. */
  range?: boolean;
  /** One-based line number when the format is line-oriented. */
  line?: number;
  /** A higher-precedence file already pinned this runtime. */
  shadowed?: boolean;
}

/** Result of scanning one project directory. */
export interface VersionFileScan {
  root: string;
  files: Array<{ file: string; format: VersionFileFormat }>;
  pins: VersionPin[];
  warnings: string[];
}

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
const FILE_FORMATS: Array<{ file: string; format: VersionFileFormat }> = [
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
function cleanValue(value: string): string {
  return value.trim().replace(/^v(?=\d)/u, "");
}

/** Extract the numeric core from a vendor-prefixed value such as `temurin-21`. */
function numericVersion(value: string): string {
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
function parseMise(file: string, text: string): { pins: VersionPin[]; warnings: string[] } {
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
function parseLines(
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

/** Parse a single version file. */
export function parseVersionFile(
  file: string,
  format: VersionFileFormat,
  text: string,
): { pins: VersionPin[]; warnings: string[] } {
  // UTF-8 BOMs are common in Windows-saved `.nvmrc` and JSON files. Strip the
  // marker once at the boundary so line formats and JSON/TOML parsers agree.
  return parseVersionFileText(file, format, text.replace(/^\uFEFF/u, ""));
}

function parseVersionFileText(
  file: string,
  format: VersionFileFormat,
  text: string,
): { pins: VersionPin[]; warnings: string[] } {
  if (format === "mise") return parseMise(file, text);
  if (format === "package-json") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { pins: [], warnings: [`${file}: JSON 解析失败`] };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { pins: [], warnings: [`${file}: 顶层必须是 JSON 对象`] };
    }
    const root = parsed as Record<string, unknown>;
    const pins: VersionPin[] = [];
    const warnings: string[] = [];
    const seen = new Set<string>();
    const volta = root.volta;
    if (volta !== undefined && (!volta || typeof volta !== "object" || Array.isArray(volta))) {
      warnings.push(`${file}: volta 必须是对象`);
    } else if (volta && typeof volta === "object") {
      for (const [runtimeId, key] of [
        ["node", "node"],
        ["npm", "npm"],
        ["pnpm", "pnpm"],
        ["yarn", "yarn"],
      ] as const) {
        const value = (volta as Record<string, unknown>)[key];
        if (value === undefined) continue;
        if (typeof value !== "string" || !value.trim()) {
          warnings.push(`${file}: volta.${key} 必须是非空字符串`);
          continue;
        }
        const raw = value.trim();
        pins.push({
          file,
          format,
          runtimeId,
          raw,
          requested: cleanValue(raw),
        });
        seen.add(runtimeId);
      }
    }
    // Corepack's `packageManager` is an exact package-manager pin. Volta
    // remains authoritative when both declare the same runtime.
    const packageManager = root.packageManager;
    if (packageManager !== undefined) {
      if (typeof packageManager !== "string" || !packageManager.trim()) {
        warnings.push(`${file}: packageManager 必须是非空字符串`);
      } else {
        const value = packageManager.trim();
        const parsed = /^(@[^@/\s]+\/[^@\s]+|[^@\s]+)@([^+\s]+)(?:\+.*)?$/u.exec(value);
        if (!parsed) {
          warnings.push(`${file}: packageManager 必须是 name@version，实际为 ${value}`);
        } else {
          const runtimeId = parsed[1]!.toLowerCase();
          const raw = parsed[2]!;
          const current = pins.find((pin) => pin.runtimeId === runtimeId);
          if (current) {
            if (current.requested !== cleanValue(raw)) {
              warnings.push(
                `${file}: packageManager ${runtimeId}@${raw} 与 Volta 的 ` +
                  `${current.requested} 冲突；保留 Volta`,
              );
            }
          } else {
            pins.push({
              file,
              format,
              runtimeId,
              raw,
              requested: cleanValue(raw),
            });
            seen.add(runtimeId);
          }
        }
      }
    }
    // `engines` is a compatibility range, not an exact pin. Only use it when
    // an exact declaration did not already pin the same runtime.
    const engines = root.engines;
    if (engines !== undefined) {
      if (!engines || typeof engines !== "object" || Array.isArray(engines)) {
        warnings.push(`${file}: engines 必须是对象`);
      } else {
        for (const runtimeId of ["node", "npm", "pnpm"] as const) {
          if (seen.has(runtimeId)) continue;
          const value = (engines as Record<string, unknown>)[runtimeId];
          if (typeof value === "string" && value.trim()) {
            const raw = value.trim();
            pins.push({
              file,
              format,
              runtimeId,
              raw,
              requested: raw,
              range: true,
            });
            seen.add(runtimeId);
          } else if (value !== undefined) {
            warnings.push(`${file}: engines.${runtimeId} 必须是字符串`);
          }
        }
      }
    }
    return { pins, warnings };
  }
  if (format === "global-json") {
    try {
      const parsed = JSON.parse(text) as { sdk?: { version?: unknown } };
      const value = typeof parsed.sdk?.version === "string" ? parsed.sdk.version.trim() : "";
      if (!value) return { pins: [], warnings: [`${file}: sdk.version 缺失`] };
      return {
        pins: [
          {
            file,
            format,
            runtimeId: "dotnet",
            raw: value,
            requested: numericVersion(value),
          },
        ],
        warnings: [],
      };
    } catch {
      return { pins: [], warnings: [`${file}: JSON 解析失败`] };
    }
  }
  if (format === "rust-toolchain") {
    const match = /^\s*channel\s*=\s*"([^"]+)"/mu.exec(text);
    const value = cleanValue(match?.[1] ?? "");
    if (!value) return { pins: [], warnings: [`${file}: 未找到 toolchain.channel`] };
    return {
      pins: [
        {
          file,
          format,
          runtimeId: "rust",
          raw: value,
          requested: value,
        },
      ],
      warnings: [],
    };
  }
  if (format === "ruby-version") {
    return parseLines(file, format, text, "ruby");
  }
  if (format === "nvm" || format === "node-version") {
    return parseLines(file, format, text, "node");
  }
  if (format === "python-version") {
    return parseLines(file, format, text, "python");
  }
  if (format === "java-version") {
    const lines = text
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
    if (lines.length === 0) return { pins: [], warnings: [] };
    const value = cleanValue(lines[0]!);
    return {
      pins: [
        {
          file,
          format,
          runtimeId: "java",
          raw: value,
          requested: numericVersion(value),
        },
      ],
      warnings: [],
    };
  }
  return parseLines(file, format, text);
}

/** Merge pins by runtime, preserving the first file's precedence. */
function collect(
  root: string,
  entries: Array<{ file: string; format: VersionFileFormat; text: string }>,
): VersionFileScan {
  const pins: VersionPin[] = [];
  const warnings: string[] = [];
  const seen = new Map<string, VersionPin>();
  for (const entry of entries) {
    const parsed = parseVersionFile(entry.file, entry.format, entry.text);
    warnings.push(...parsed.warnings);
    for (const pin of parsed.pins) {
      const first = seen.get(pin.runtimeId);
      if (first) {
        pin.shadowed = true;
        if (first.requested !== pin.requested) {
          warnings.push(
            `${pin.file}: ${pin.runtimeId} 请求 ${pin.requested}，` +
              `与 ${first.file} 的 ${first.requested} 冲突；保留前者`,
          );
        }
        pins.push(pin);
        continue;
      }
      seen.set(pin.runtimeId, pin);
      pins.push(pin);
    }
  }
  return {
    root,
    files: entries.map(({ file, format }) => ({ file, format })),
    pins,
    warnings,
  };
}

/**
 * Bounded streaming preview cap. A read-only preview never loads an arbitrarily
 * large project file into memory: it streams at most this many bytes. Files
 * within the cap parse in full; larger line-oriented files parse their leading
 * complete lines, while larger structured (JSON/TOML) documents are skipped
 * because a partial parse would be unsafe.
 */
export const VERSION_FILE_PREVIEW_BYTES = 256 * 1024;

/** Formats whose grammar cannot be parsed safely from a truncated prefix. */
const STRUCTURED_FORMATS = new Set<VersionFileFormat>([
  "mise",
  "rust-toolchain",
  "global-json",
  "package-json",
]);

/** Stream at most `cap` bytes of one file; constant memory regardless of size. */
async function readBounded(path: string, cap: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  const stream = createReadStream(path, { highWaterMark: 16 * 1024 });
  for await (const chunk of stream) {
    const buffer = chunk as Buffer;
    if (total + buffer.length >= cap) {
      chunks.push(buffer.subarray(0, cap - total));
      stream.destroy();
      break;
    }
    chunks.push(buffer);
    total += buffer.length;
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Read every known version file under `root`; missing files are skipped. */
export async function scanVersionFiles(root: string): Promise<VersionFileScan> {
  const entries: Array<{ file: string; format: VersionFileFormat; text: string }> = [];
  const skipped: string[] = [];
  const cap = VERSION_FILE_PREVIEW_BYTES;
  for (const { file, format } of FILE_FORMATS) {
    try {
      const path = join(root, file);
      const info = await stat(path);
      if (!info.isFile()) continue;
      const truncated = info.size > cap;
      if (truncated && STRUCTURED_FORMATS.has(format)) {
        skipped.push(
          `${file}: 超过 ${Math.round(cap / 1024)} KiB 预览上限，结构化文件无法部分解析，已跳过`,
        );
        continue;
      }
      let text = truncated ? await readBounded(path, cap) : await readFile(path, "utf8");
      if (truncated) {
        // Drop a trailing partial line so a cut version pin is never guessed.
        const lastBreak = text.lastIndexOf("\n");
        text = lastBreak >= 0 ? text.slice(0, lastBreak + 1) : "";
        skipped.push(`${file}: 超过 ${Math.round(cap / 1024)} KiB 预览上限，仅解析前导完整行`);
      }
      entries.push({ file, format, text });
    } catch {
      // A missing file is the common case.
    }
  }
  const result = collect(root, entries);
  result.warnings.unshift(...skipped);
  return result;
}
