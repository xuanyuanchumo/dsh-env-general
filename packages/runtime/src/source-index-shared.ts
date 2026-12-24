// R43: shared source-index row model, URL normalization and platform token tables.
import { EnvError, ErrorCode } from "dsh-env-core";
import { hasControlCharacters } from "./url-safety.js";

/** Hard cap for one index response body; protects memory from runaway indexes. */
export const MAX_SOURCE_INDEX_BYTES = 16 * 1024 * 1024;

/**
 * Hard cap for parsed index rows. The byte cap bounds the wire payload; this
 * bounds the row objects kept in memory and cached. Legitimate runtime indexes
 * list hundreds to a few thousand versions, far below this limit.
 */
export const MAX_SOURCE_INDEX_ROWS = 50_000;

/**
 * Hard cap for HTML anchors examined by the link parser, and the window each
 * anchor's tag and inner text may span. Together they bound the parser to
 * linear work: without them, dense unclosed anchors make the lazy inner-text
 * scan quadratic over the payload.
 */
export const MAX_HTML_INDEX_ANCHORS = 50_000;
export const HTML_ANCHOR_WINDOW = 4096;

/** Append one parsed row, failing fast once the row cap is reached. */
export function pushRow(rows: IndexEntry[], entry: IndexEntry): void {
  if (rows.length >= MAX_SOURCE_INDEX_ROWS) {
    throw new EnvError(ErrorCode.network, `version index exceeds ${MAX_SOURCE_INDEX_ROWS} rows`);
  }
  rows.push(entry);
}

export const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/u;

/**
 * Return the safe download URL for one index row, resolving relative rows
 * against the source URL when available. Absolute non-http(s) schemes
 * (`file:`, `ftp:`, `data:`) are dropped so an untrusted index cannot make the
 * downloader leave HTTP(S). Relative rows without a base are preserved for
 * callers that parse fixtures; the downloader rejects them at transfer time.
 */
export function normalizeIndexUrl(value: string, base?: string): string | undefined {
  if (hasControlCharacters(value)) return undefined;
  const hasScheme = URL_SCHEME.test(value);
  if (hasScheme || value.startsWith("//")) {
    let parsed: URL;
    try {
      parsed = base === undefined ? new URL(value) : new URL(value, base);
    } catch {
      return undefined;
    }
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.hostname.length === 0
    ) {
      return undefined;
    }
    return hasScheme ? value : parsed.href;
  }
  if (base === undefined) return value;
  try {
    const parsed = new URL(value, base);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.hostname.length === 0
    ) {
      return undefined;
    }
    return parsed.href;
  } catch {
    return undefined;
  }
}

export function finishIndex(rows: IndexEntry[], sourceUrl?: string): IndexEntry[] {
  const out: IndexEntry[] = [];
  for (const row of rows) {
    const url = normalizeIndexUrl(row.url, sourceUrl);
    if (url === undefined) continue;
    out.push(url === row.url ? row : { ...row, url });
  }
  return out;
}

/** One row of a version index. */
export interface IndexEntry {
  version: string;
  url: string;
  sha256?: string;
  sha512?: string;
  size?: number;
  /** npm `bin` map from the packument; scripts are relative to the package root. */
  bin?: Record<string, string>;
  /** Node-style LTS codename, or a boolean when the index only exposes a flag. */
  lts?: string | boolean;
  /** Optional release channel, for example `latest` or `nightly`. */
  channel?: string;
}

export interface NodeFile {
  filename?: string;
  url?: string;
  sha256?: string;
  size?: number;
}

export const NODE_OS: Record<string, string> = { win32: "win", darwin: "darwin", linux: "linux" };
export const NODE_ARCH: Record<string, string> = { x64: "x64", arm64: "arm64", ia32: "x86" };
export const GO_OS: Record<string, string> = { win32: "windows", darwin: "darwin", linux: "linux" };
export const GO_ARCH: Record<string, string> = { x64: "amd64", arm64: "arm64", ia32: "386" };

export const ARCHIVE_PATH = /\.(?:zip|tar\.gz|tgz|tar\.xz|tar\.bz2|7z|msi|exe|pkg)$/iu;
export const ARCHIVE_TEXT = /\.(?:zip|tar\.gz|tgz|tar\.xz|tar\.bz2|7z|msi|exe|pkg)(?:$|[\s"'<>])/iu;
export const GITHUB_PLATFORM_TOKENS: Record<string, readonly string[]> = {
  win32: ["windows", "win32", "win64", "win"],
  darwin: ["macos", "darwin", "osx", "mac"],
  linux: ["linux"],
  freebsd: ["freebsd"],
};
export const GITHUB_ARCH_TOKENS: Record<string, readonly string[]> = {
  x64: ["x86_64", "amd64", "x64"],
  arm64: ["aarch64", "arm64"],
  ia32: ["i686", "i386", "x86"],
  arm: ["armv7", "armhf", "arm"],
};

/** True when `value` names one of the supported index formats. */
