import { EnvError, ErrorCode } from "dsh-env-core";
import { idleTimeout } from "./idle-timeout.js";
import { verifySourceSignatureBytes, type SourceSignatureMetadata } from "./signature.js";
import { SOURCE_FORMATS, type SourceFormat, type SourceSpec } from "./types.js";
import { hasControlCharacters } from "./url-safety.js";
import { compareVersions, parseVersion } from "./versions.js";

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
const HTML_ANCHOR_WINDOW = 4096;

/** Append one parsed row, failing fast once the row cap is reached. */
function pushRow(rows: IndexEntry[], entry: IndexEntry): void {
  if (rows.length >= MAX_SOURCE_INDEX_ROWS) {
    throw new EnvError(ErrorCode.network, `version index exceeds ${MAX_SOURCE_INDEX_ROWS} rows`);
  }
  rows.push(entry);
}

const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/u;

/**
 * Return the safe download URL for one index row, resolving relative rows
 * against the source URL when available. Absolute non-http(s) schemes
 * (`file:`, `ftp:`, `data:`) are dropped so an untrusted index cannot make the
 * downloader leave HTTP(S). Relative rows without a base are preserved for
 * callers that parse fixtures; the downloader rejects them at transfer time.
 */
function normalizeIndexUrl(value: string, base?: string): string | undefined {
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

function finishIndex(rows: IndexEntry[], sourceUrl?: string): IndexEntry[] {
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

interface NodeFile {
  filename?: string;
  url?: string;
  sha256?: string;
  size?: number;
}

const NODE_OS: Record<string, string> = { win32: "win", darwin: "darwin", linux: "linux" };
const NODE_ARCH: Record<string, string> = { x64: "x64", arm64: "arm64", ia32: "x86" };
const GO_OS: Record<string, string> = { win32: "windows", darwin: "darwin", linux: "linux" };
const GO_ARCH: Record<string, string> = { x64: "amd64", arm64: "arm64", ia32: "386" };

const ARCHIVE_PATH = /\.(?:zip|tar\.gz|tgz|tar\.xz|tar\.bz2|7z|msi|exe|pkg)$/iu;
const ARCHIVE_TEXT = /\.(?:zip|tar\.gz|tgz|tar\.xz|tar\.bz2|7z|msi|exe|pkg)(?:$|[\s"'<>])/iu;
const GITHUB_PLATFORM_TOKENS: Record<string, readonly string[]> = {
  win32: ["windows", "win32", "win64", "win"],
  darwin: ["macos", "darwin", "osx", "mac"],
  linux: ["linux"],
  freebsd: ["freebsd"],
};
const GITHUB_ARCH_TOKENS: Record<string, readonly string[]> = {
  x64: ["x86_64", "amd64", "x64"],
  arm64: ["aarch64", "arm64"],
  ia32: ["i686", "i386", "x86"],
  arm: ["armv7", "armhf", "arm"],
};

/** True when `value` names one of the supported index formats. */
export function isSourceFormat(value: string): value is SourceFormat {
  return (SOURCE_FORMATS as readonly string[]).includes(value);
}

/** Match a separator-delimited token without letting `darwin` match `win`. */
function hasToken(name: string, tokens: readonly string[]): boolean {
  for (const token of tokens) {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    if (new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "iu").test(name)) return true;
  }
  return false;
}

/** Pick the GitHub asset for this platform without accepting another OS build. */
function githubAsset(
  assets: Record<string, unknown>[],
  platform: NodeJS.Platform,
  arch: string,
): Record<string, unknown> | undefined {
  const named = assets.filter(
    (asset) =>
      typeof asset.name === "string" &&
      typeof asset.browser_download_url === "string" &&
      ARCHIVE_PATH.test((asset.browser_download_url as string).split(/[?#]/u)[0] ?? ""),
  );
  if (named.length === 0) return undefined;
  const platformOf = (name: string): string | undefined => {
    for (const [id, tokens] of Object.entries(GITHUB_PLATFORM_TOKENS)) {
      if (hasToken(name, tokens)) return id;
    }
    return undefined;
  };
  const names = new Map(named.map((asset) => [asset, String(asset.name ?? "").toLowerCase()]));
  const current = named.filter((asset) => platformOf(names.get(asset) ?? "") === platform);
  // A platform-neutral package (no OS token at all) is still eligible; a build
  // explicitly labelled for another OS never is.
  const neutral = named.filter((asset) => platformOf(names.get(asset) ?? "") === undefined);
  const pool = current.length > 0 ? current : neutral;
  if (pool.length === 0) return undefined;
  const archTokens = GITHUB_ARCH_TOKENS[arch];
  const archMatch = archTokens
    ? pool.filter((asset) => hasToken(names.get(asset) ?? "", archTokens))
    : [];
  if (archMatch.length > 0) return archMatch[0];
  const otherArch = Object.entries(GITHUB_ARCH_TOKENS)
    .filter(([id]) => id !== arch)
    .flatMap(([, tokens]) => tokens);
  if (pool.some((asset) => hasToken(names.get(asset) ?? "", otherArch))) return undefined;
  return pool[0];
}

/** Parse the GitHub Releases API array into the common index shape. */
function githubEntries(payload: string, platform: NodeJS.Platform, arch: string): IndexEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(payload);
  } catch {
    throw new EnvError(ErrorCode.providerFailed, "GitHub releases index is not valid JSON");
  }
  if (!Array.isArray(data)) {
    throw new EnvError(ErrorCode.providerFailed, "GitHub releases index must be an array");
  }
  const rows: IndexEntry[] = [];
  const seen = new Set<string>();
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const release = item as Record<string, unknown>;
    if (release.draft === true) continue;
    const tag =
      typeof release.tag_name === "string"
        ? release.tag_name
        : typeof release.name === "string"
          ? release.name
          : "";
    const version = parseVersion(tag);
    // A pre-release flag on a clean semver tag would otherwise be selected as
    // stable; only tags that carry their own semver pre-release suffix pass.
    if (!version || seen.has(version)) continue;
    if (release.prerelease === true && !version.includes("-")) continue;
    const assets = Array.isArray(release.assets)
      ? release.assets.filter(
          (asset): asset is Record<string, unknown> =>
            Boolean(asset) && typeof asset === "object" && !Array.isArray(asset),
        )
      : [];
    const chosen = githubAsset(assets, platform, arch);
    if (!chosen || typeof chosen.browser_download_url !== "string") continue;
    const digest =
      typeof chosen.digest === "string" ? /^sha256:([0-9a-f]{64})$/iu.exec(chosen.digest) : null;
    seen.add(version);
    pushRow(rows, {
      version,
      url: chosen.browser_download_url,
      sha256: digest?.[1]?.toLowerCase(),
      size: typeof chosen.size === "number" ? chosen.size : undefined,
      ...(release.prerelease === true ? { channel: "next" } : {}),
    });
  }
  return rows;
}

function decodeHtml(value: string): string {
  const entities: Record<string, string> = {
    "&amp;": "&",
    "&quot;": '"',
    "&#39;": "'",
    "&lt;": "<",
    "&gt;": ">",
    "&nbsp;": " ",
  };
  return value.replace(/&(?:amp|quot|#39|lt|gt|nbsp);/gu, (match) => entities[match] ?? match);
}

/**
 * Extract a version from an archive path or link text. A full semver parser
 * would swallow filename suffixes such as `-linux-x64`, so only the numeric
 * core plus a recognised pre-release marker is kept.
 */
function versionFromLink(value: string): string | undefined {
  const core = /\d+\.\d+\.\d+/u.exec(value);
  if (!core) return undefined;
  const rest = value.slice(core.index + core[0].length);
  const pre = /^[.-](rc|alpha|beta|pre|ea|snapshot|m)(?:[.-]?(\d+))?/iu.exec(rest);
  return pre ? `${core[0]}-${pre[1]!.toLowerCase()}${pre[2] ? `.${pre[2]}` : ""}` : core[0];
}

/** Extract archive links and their versions from an official HTML index page. */
function htmlEntries(payload: string, sourceUrl?: string): IndexEntry[] {
  if (!sourceUrl) {
    throw new EnvError(ErrorCode.providerFailed, "HTML index requires a source URL");
  }
  // Count anchor starts with a literal scan before running the full anchor
  // regex. Each anchor can cost up to one bounded window of backtracking, so
  // capping the count keeps the total work linear in the payload size.
  const probe = /<a\b/giu;
  let anchors = 0;
  while (probe.exec(payload) !== null) {
    anchors += 1;
    if (anchors > MAX_HTML_INDEX_ANCHORS) {
      throw new EnvError(ErrorCode.network, `HTML index exceeds ${MAX_HTML_INDEX_ANCHORS} anchors`);
    }
  }
  const rows: IndexEntry[] = [];
  const seen = new Set<string>();
  const anchor = new RegExp(
    `<a\\b[^>]{0,${HTML_ANCHOR_WINDOW}}\\bhref\\s*=\\s*` +
      `(?:"([^"]{0,${HTML_ANCHOR_WINDOW}})"|'([^']{0,${HTML_ANCHOR_WINDOW}})'|([^\\s>]{1,${HTML_ANCHOR_WINDOW}}))` +
      `[^>]{0,${HTML_ANCHOR_WINDOW}}>([\\s\\S]{0,${HTML_ANCHOR_WINDOW}}?)<\\/a>`,
    "giu",
  );
  for (const match of payload.matchAll(anchor)) {
    const href = decodeHtml((match[1] ?? match[2] ?? match[3] ?? "").trim());
    if (!href || href.startsWith("#")) continue;
    let url: URL;
    try {
      url = new URL(href, sourceUrl);
    } catch {
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    let path = url.pathname;
    try {
      path = decodeURIComponent(path);
    } catch {
      // Keep the raw path; a malformed escape only affects version extraction.
    }
    const text = decodeHtml((match[4] ?? "").replace(/<[^>]*>/gu, " ")).trim();
    if (!ARCHIVE_PATH.test(path) && !ARCHIVE_TEXT.test(text)) continue;
    const version = versionFromLink(path) ?? versionFromLink(text);
    if (!version || seen.has(version)) continue;
    seen.add(version);
    url.hash = "";
    pushRow(rows, { version, url: url.href });
  }
  if (rows.length === 0) {
    throw new EnvError(ErrorCode.providerFailed, "HTML index has no archive links with versions");
  }
  return rows;
}

/** Pick the archive that matches this platform. */
function nodeEntry(
  raw: { version?: string; lts?: unknown; files?: unknown },
  platform: NodeJS.Platform,
  arch: string,
): IndexEntry | undefined {
  const version = raw.version ? parseVersion(raw.version) : undefined;
  if (!version) return undefined;
  const os = NODE_OS[platform];
  const cpu = NODE_ARCH[arch];
  if (!os || !cpu) return undefined;
  const filename = `node-v${version}-${os}-${cpu}.${platform === "win32" ? "zip" : "tar.gz"}`;
  const url = `https://nodejs.org/dist/v${version}/${filename}`;
  const file = Array.isArray(raw.files)
    ? raw.files.find(
        (item): item is NodeFile =>
          typeof item === "object" && item !== null && (item as NodeFile).filename === filename,
      )
    : undefined;
  const lts = typeof raw.lts === "string" && raw.lts ? raw.lts : raw.lts === true;
  return {
    version,
    url: file?.url ?? url,
    sha256: file?.sha256,
    size: file?.size,
    lts: lts || undefined,
  };
}

function goEntry(
  raw: {
    version?: string;
    files?: Array<{
      filename?: string;
      os?: string;
      arch?: string;
      kind?: string;
      sha256?: string;
      size?: number;
    }>;
  },
  platform: NodeJS.Platform,
  arch: string,
): IndexEntry | undefined {
  const version = raw.version ? parseVersion(raw.version) : undefined;
  const os = GO_OS[platform];
  const cpu = GO_ARCH[arch];
  if (!version || !os || !cpu) return undefined;
  const file = raw.files?.find(
    (item) => item.os === os && item.arch === cpu && item.kind === "archive",
  );
  if (!file?.filename) return undefined;
  return {
    version,
    url: `https://go.dev/dl/${file.filename}`,
    sha256: file.sha256,
    size: file.size,
  };
}

function adoptiumEntry(raw: Record<string, unknown>): IndexEntry | undefined {
  const semver =
    typeof raw.version === "object" && raw.version !== null
      ? (raw.version as { semver?: unknown }).semver
      : undefined;
  const version = typeof semver === "string" ? parseVersion(semver) : undefined;
  const pkg =
    typeof raw.binary === "object" && raw.binary !== null
      ? (raw.binary as { package?: unknown }).package
      : undefined;
  if (!version || !pkg || typeof pkg !== "object") return undefined;
  const record = pkg as { link?: unknown; checksum?: unknown; size?: unknown };
  if (typeof record.link !== "string") return undefined;
  return {
    version,
    url: record.link,
    sha256: typeof record.checksum === "string" && record.checksum ? record.checksum : undefined,
    size: typeof record.size === "number" ? record.size : undefined,
  };
}

/** Derive the python-build-standalone target triple for this platform. */
function pythonTarget(platform: NodeJS.Platform, arch: string): string | undefined {
  const cpu = arch === "x64" ? "x86_64" : arch === "arm64" ? "aarch64" : undefined;
  if (!cpu) return undefined;
  if (platform === "win32") return `${cpu}-pc-windows-msvc`;
  if (platform === "darwin") return `${cpu}-apple-darwin`;
  if (platform === "linux") return `${cpu}-unknown-linux-gnu`;
  return undefined;
}

/**
 * python-build-standalone release payload. GitHub returns one release object
 * (`/releases/latest`) or an array (`/releases?per_page=N`); both are accepted.
 * Assets are named `cpython-<version>[<pre>]+<release>-<target>-install_only.tar.gz`.
 */
function pythonEntries(payload: string, platform: NodeJS.Platform, arch: string): IndexEntry[] {
  const target = pythonTarget(platform, arch);
  if (!target) return [];
  let data: unknown;
  try {
    data = JSON.parse(payload);
  } catch {
    throw new EnvError(ErrorCode.providerFailed, "Python index is not valid JSON");
  }
  if (!data || typeof data !== "object") {
    throw new EnvError(ErrorCode.providerFailed, "Python index must be an object or array");
  }
  const releases = Array.isArray(data) ? data : [data];
  const rows: IndexEntry[] = [];
  const seen = new Set<string>();
  for (const item of releases) {
    if (!item || typeof item !== "object") continue;
    const release = item as { draft?: unknown; prerelease?: unknown; assets?: unknown };
    if (release.draft === true || release.prerelease === true || !Array.isArray(release.assets)) {
      continue;
    }
    for (const raw of release.assets) {
      if (!raw || typeof raw !== "object") continue;
      const asset = raw as {
        name?: unknown;
        browser_download_url?: unknown;
        digest?: unknown;
        size?: unknown;
      };
      if (typeof asset.name !== "string" || typeof asset.browser_download_url !== "string")
        continue;
      const match =
        /^cpython-(\d+\.\d+\.\d+)((?:a|b|rc)\d+)?\+([^-]+)-(.+)-install_only\.tar\.gz$/u.exec(
          asset.name,
        );
      if (!match || match[4] !== target) continue;
      const core = match[1]!;
      const pre = match[2];
      const version = pre ? `${core}-${pre}` : core;
      if (seen.has(version)) continue;
      seen.add(version);
      const digest =
        typeof asset.digest === "string" ? asset.digest.replace(/^sha256:/iu, "") : undefined;
      pushRow(rows, {
        version,
        url: asset.browser_download_url,
        sha256: digest && /^[0-9a-f]{64}$/iu.test(digest) ? digest.toLowerCase() : undefined,
        size: typeof asset.size === "number" ? asset.size : undefined,
      });
    }
  }
  return rows.sort((left, right) => compareVersions(right.version, left.version));
}

/** Derive the repository base from a Maven metadata URL so mirrors stay mirrors. */
function mavenBase(sourceUrl?: string): string {
  const official = "https://repo.maven.apache.org/maven2";
  if (!sourceUrl) return official;
  try {
    const url = new URL(sourceUrl);
    const marker = "/org/apache/maven/apache-maven/";
    const index = url.pathname.indexOf(marker);
    if (index < 0) return official;
    return `${url.origin}${url.pathname.slice(0, index)}`;
  } catch {
    return official;
  }
}

/** Maven Central metadata; archive URLs stay on the configured mirror. */
function mavenEntries(payload: string, sourceUrl?: string): IndexEntry[] {
  const base = mavenBase(sourceUrl);
  const rows: IndexEntry[] = [];
  // Bounded whitespace and version length keep a hostile payload of unclosed
  // `<version>` tags from backtracking over the whole body per occurrence.
  for (const match of payload.matchAll(/<version>\s{0,64}([^<\s]{1,128})\s{0,64}<\/version>/g)) {
    const raw = match[1];
    if (!raw || !/^\d+\.\d+\.\d+$/.test(raw)) continue;
    pushRow(rows, {
      version: raw,
      url: `${base}/org/apache/maven/apache-maven/${raw}/apache-maven-${raw}-bin.zip`,
    });
  }
  return rows;
}

/** Gradle services index: stable final releases only, with distribution URLs. */
function gradleEntries(payload: string): IndexEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(payload);
  } catch {
    throw new EnvError(ErrorCode.providerFailed, "Gradle index is not valid JSON");
  }
  if (!Array.isArray(data)) {
    throw new EnvError(ErrorCode.providerFailed, "Gradle index must be an array");
  }
  const rows: IndexEntry[] = [];
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    // The service publishes release metadata, not a `final` flag: RC,
    // milestone, snapshot and broken builds are marked by these fields.
    if (
      record.final === false ||
      record.snapshot === true ||
      record.nightly === true ||
      record.releaseNightly === true ||
      record.activeRc === true ||
      record.broken === true ||
      (typeof record.rcFor === "string" && record.rcFor.trim() !== "") ||
      (typeof record.milestoneFor === "string" && record.milestoneFor.trim() !== "") ||
      typeof record.downloadUrl !== "string" ||
      typeof record.version !== "string"
    ) {
      continue;
    }
    const raw = record.version.trim();
    // Gradle uses two-part release names such as 8.6; the rest of the service
    // treats versions as three-part semver, so normalize the storage key while
    // keeping the published archive URL untouched.
    const version = parseVersion(raw) ?? (/^\d+\.\d+$/u.test(raw) ? `${raw}.0` : undefined);
    if (!version) continue;
    pushRow(rows, {
      version,
      url: record.downloadUrl,
      sha256: typeof record.checksum === "string" ? record.checksum : undefined,
    });
  }
  return rows;
}

/** Decode npm's SRI `sha512-<base64>` integrity into a hexadecimal digest. */
function integrityToSha512(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^sha512-([A-Za-z0-9+/=]+)$/u.exec(value.trim());
  if (!match?.[1]) return undefined;
  try {
    return Buffer.from(match[1], "base64").toString("hex");
  } catch {
    return undefined;
  }
}

/** Parse an npm registry packument for one package. */
function npmEntries(payload: string): IndexEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(payload);
  } catch {
    throw new EnvError(ErrorCode.providerFailed, "npm index is not valid JSON");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new EnvError(ErrorCode.providerFailed, "npm index must be an object");
  }
  const versions = (data as { versions?: unknown }).versions;
  if (!versions || typeof versions !== "object" || Array.isArray(versions)) {
    throw new EnvError(ErrorCode.providerFailed, "npm index has no versions object");
  }
  const rows: IndexEntry[] = [];
  const packageName =
    typeof (data as { name?: unknown }).name === "string" ? (data as { name: string }).name : "";
  for (const [rawVersion, raw] of Object.entries(versions as Record<string, unknown>)) {
    const version = parseVersion(rawVersion);
    if (!version || !raw || typeof raw !== "object") continue;
    const record = raw as { dist?: unknown; bin?: unknown };
    const dist = record.dist;
    if (!dist || typeof dist !== "object") continue;
    const distRecord = dist as { tarball?: unknown; integrity?: unknown; unpackedSize?: unknown };
    if (typeof distRecord.tarball !== "string") continue;
    pushRow(rows, {
      version,
      url: distRecord.tarball,
      sha512: integrityToSha512(distRecord.integrity),
      size: typeof distRecord.unpackedSize === "number" ? distRecord.unpackedSize : undefined,
      bin: npmBin(record.bin, packageName),
    });
  }
  return rows;
}

/** Normalize npm's string-or-object `bin` field into command -> script. */
function npmBin(value: unknown, packageName: string): Record<string, string> | undefined {
  if (typeof value === "string" && value.trim()) {
    const name = packageName.split("/").pop() || packageName;
    return name ? { [name]: value.trim() } : undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim() !== "",
    )
    .map(([name, script]) => [name, script.trim()] as const);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function genericEntry(raw: Record<string, unknown>): IndexEntry | undefined {
  const version = typeof raw.version === "string" ? parseVersion(raw.version) : undefined;
  const url = typeof raw.url === "string" ? raw.url : undefined;
  if (!version || !url) return undefined;
  return {
    version,
    url,
    sha256: typeof raw.sha256 === "string" ? raw.sha256 : undefined,
    sha512: typeof raw.sha512 === "string" ? raw.sha512 : undefined,
    size: typeof raw.size === "number" ? raw.size : undefined,
    lts: typeof raw.lts === "string" && raw.lts ? raw.lts : raw.lts === true ? true : undefined,
    channel: typeof raw.channel === "string" ? raw.channel : undefined,
  };
}

/** Parse one index payload into normalized entries. */
export function parseIndex(
  format: SourceFormat,
  payload: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  sourceUrl?: string,
): IndexEntry[] {
  if (format === "text") {
    const rows: IndexEntry[] = [];
    // Scan lines without materializing a full split array: a 16 MiB payload of
    // newlines would otherwise allocate millions of string slots before any
    // row cap could apply.
    let start = 0;
    while (start <= payload.length) {
      const end = payload.indexOf("\n", start);
      const line = (end < 0 ? payload.slice(start) : payload.slice(start, end)).trim();
      start = end < 0 ? payload.length + 1 : end + 1;
      if (line.length === 0 || line.startsWith("#")) continue;
      const [rawVersion, url, sha256] = line.split(/\s+/);
      const version = rawVersion ? parseVersion(rawVersion) : undefined;
      if (version && url) pushRow(rows, { version, url, sha256 });
    }
    return finishIndex(rows, sourceUrl);
  }

  if (format === "maven") return finishIndex(mavenEntries(payload, sourceUrl), sourceUrl);
  if (format === "npm") return finishIndex(npmEntries(payload), sourceUrl);
  if (format === "gradle") return finishIndex(gradleEntries(payload), sourceUrl);
  if (format === "python") return finishIndex(pythonEntries(payload, platform, arch), sourceUrl);
  if (format === "github") return finishIndex(githubEntries(payload, platform, arch), sourceUrl);
  if (format === "html") return finishIndex(htmlEntries(payload, sourceUrl), sourceUrl);

  let data: unknown;
  try {
    data = JSON.parse(payload);
  } catch {
    throw new EnvError(ErrorCode.providerFailed, "version index is not valid JSON");
  }
  if (!Array.isArray(data))
    throw new EnvError(ErrorCode.providerFailed, "version index must be an array");
  const rows: IndexEntry[] = [];
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const entry =
      format === "node"
        ? nodeEntry(record as { version?: string; files?: NodeFile[] }, platform, arch)
        : format === "go"
          ? goEntry(record as Parameters<typeof goEntry>[0], platform, arch)
          : format === "adoptium"
            ? adoptiumEntry(record)
            : genericEntry(record);
    if (entry) pushRow(rows, entry);
  }
  return finishIndex(rows, sourceUrl);
}

/** Result of one conditional index fetch. */
export interface IndexFetch {
  rows: IndexEntry[];
  etag?: string;
  /** Server accepted If-None-Match; `rows` is empty and callers reuse their cache. */
  notModified: boolean;
  /** Freshness metadata when a manifest signature verified the body. */
  signature?: SourceSignatureMetadata;
}

/** Read an index body with a hard cap, cancelling the stream once it is exceeded. */
async function readIndexBody(
  response: Response,
  url: string,
  onActivity?: () => void,
): Promise<Buffer> {
  const length = Number(response.headers.get("content-length") ?? "0") || undefined;
  if (length !== undefined && length > MAX_SOURCE_INDEX_BYTES) {
    throw new EnvError(
      ErrorCode.network,
      `index ${url} is larger than ${MAX_SOURCE_INDEX_BYTES} bytes`,
    );
  }
  const body = response.body;
  if (!body) return Buffer.alloc(0);
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      onActivity?.();
      total += value.byteLength;
      if (total > MAX_SOURCE_INDEX_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new EnvError(
          ErrorCode.network,
          `index ${url} is larger than ${MAX_SOURCE_INDEX_BYTES} bytes`,
        );
      }
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    if (error instanceof EnvError) throw error;
    throw new EnvError(ErrorCode.network, `cannot read ${url}: ${(error as Error).message}`);
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

/** Fetch and parse one source index with optional ETag revalidation. */
export async function fetchIndexMeta(
  source: SourceSpec,
  timeoutMs: number,
  signal?: AbortSignal,
  etag?: string,
): Promise<IndexFetch> {
  const watchdog = idleTimeout(timeoutMs, signal);
  const window = timeoutMs >= 1_000 ? `${Math.round(timeoutMs / 1_000)}s` : `${timeoutMs}ms`;
  const stalled = (): EnvError =>
    new EnvError(ErrorCode.network, `index stalled: no data from ${source.url} for ${window}`);
  try {
    let response: Response;
    try {
      response = await fetch(source.url, {
        signal: watchdog.signal,
        redirect: "follow",
        headers: {
          "user-agent": "dsh-env-general",
          ...(etag ? { "if-none-match": etag } : {}),
        },
      });
      watchdog.reset();
    } catch (error) {
      if (watchdog.timedOut()) throw stalled();
      throw new EnvError(
        ErrorCode.network,
        `cannot fetch ${source.url}: ${(error as Error).message}`,
      );
    }
    if (response.status === 304 && etag) {
      return {
        rows: [],
        etag: response.headers.get("etag") ?? etag,
        notModified: true,
      };
    }
    if (!response.ok) {
      throw new EnvError(ErrorCode.network, `${source.url} returned HTTP ${response.status}`);
    }
    let content: Buffer;
    try {
      content = await readIndexBody(response, source.url, () => watchdog.reset());
    } catch (error) {
      if (watchdog.timedOut()) throw stalled();
      throw error;
    }
    // The body is complete: stop charging the idle window while parsing JSON
    // or verifying the detached signature (which has its own timeout).
    watchdog.dispose();
    let signature: SourceSignatureMetadata | undefined;
    if (source.indexSignature) {
      signature = await verifySourceSignatureBytes(content, source.indexSignature, source.url, {
        timeoutMs,
        signal,
      });
    }
    return {
      rows: parseIndex(
        source.format,
        content.toString("utf8"),
        process.platform,
        process.arch,
        source.url,
      ),
      etag: response.headers.get("etag") ?? undefined,
      notModified: false,
      ...(signature ? { signature } : {}),
    };
  } finally {
    watchdog.dispose();
  }
}

/** Fetch and parse one source index. */
export async function fetchIndex(
  source: SourceSpec,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<IndexEntry[]> {
  return (await fetchIndexMeta(source, timeoutMs, signal)).rows;
}
