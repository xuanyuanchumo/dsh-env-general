import { EnvError, ErrorCode } from "dsh-env-core";
import type { SourceFormat, SourceSpec } from "./types.js";
import { parseVersion } from "./versions.js";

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
  for (const match of payload.matchAll(/<version>\s*([^<\s]+)\s*<\/version>/g)) {
    const raw = match[1];
    if (!raw || !/^\d+\.\d+\.\d+$/.test(raw)) continue;
    rows.push({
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
    rows.push({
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
    rows.push({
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
    for (const line of payload.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
      const [rawVersion, url, sha256] = trimmed.split(/\s+/);
      const version = rawVersion ? parseVersion(rawVersion) : undefined;
      if (version && url) rows.push({ version, url, sha256 });
    }
    return rows;
  }

  if (format === "maven") return mavenEntries(payload, sourceUrl);
  if (format === "npm") return npmEntries(payload);
  if (format === "gradle") return gradleEntries(payload);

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
    if (entry) rows.push(entry);
  }
  return rows;
}

/** Result of one conditional index fetch. */
export interface IndexFetch {
  rows: IndexEntry[];
  etag?: string;
  /** Server accepted If-None-Match; `rows` is empty and callers reuse their cache. */
  notModified: boolean;
}

/** Fetch and parse one source index with optional ETag revalidation. */
export async function fetchIndexMeta(
  source: SourceSpec,
  timeoutMs: number,
  signal?: AbortSignal,
  etag?: string,
): Promise<IndexFetch> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetch(source.url, {
      signal: combined,
      redirect: "follow",
      headers: etag ? { "if-none-match": etag } : undefined,
    });
  } catch (error) {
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
  return {
    rows: parseIndex(
      source.format,
      await response.text(),
      process.platform,
      process.arch,
      source.url,
    ),
    etag: response.headers.get("etag") ?? undefined,
    notModified: false,
  };
}

/** Fetch and parse one source index. */
export async function fetchIndex(
  source: SourceSpec,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<IndexEntry[]> {
  return (await fetchIndexMeta(source, timeoutMs, signal)).rows;
}
