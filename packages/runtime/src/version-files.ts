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
import {
  FILE_FORMATS,
  cleanValue,
  numericVersion,
  parseLines,
  parseMise,
} from "./version-files-parsers.js";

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
