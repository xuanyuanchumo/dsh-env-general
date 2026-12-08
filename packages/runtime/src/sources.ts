import { EnvError, ErrorCode } from "dsh-env-core";
import type { SourceFormat, SourceSpec } from "./types.js";
import { parseVersion } from "./versions.js";

/** One row of a version index. */
export interface IndexEntry {
  version: string;
  url: string;
  sha256?: string;
  size?: number;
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
  raw: { version?: string; files?: unknown },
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
  return { version, url: file?.url ?? url, sha256: file?.sha256, size: file?.size };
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

function mavenEntries(payload: string): IndexEntry[] {
  const rows: IndexEntry[] = [];
  for (const match of payload.matchAll(/<version>\s*([^<\s]+)\s*<\/version>/g)) {
    const raw = match[1];
    if (!raw || !/^\d+\.\d+\.\d+$/.test(raw)) continue;
    rows.push({
      version: raw,
      url: `https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/${raw}/apache-maven-${raw}-bin.zip`,
    });
  }
  return rows;
}

function genericEntry(raw: Record<string, unknown>): IndexEntry | undefined {
  const version = typeof raw.version === "string" ? parseVersion(raw.version) : undefined;
  const url = typeof raw.url === "string" ? raw.url : undefined;
  if (!version || !url) return undefined;
  return {
    version,
    url,
    sha256: typeof raw.sha256 === "string" ? raw.sha256 : undefined,
    size: typeof raw.size === "number" ? raw.size : undefined,
  };
}

/** Parse one index payload into normalized entries. */
export function parseIndex(
  format: SourceFormat,
  payload: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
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

  if (format === "maven") return mavenEntries(payload);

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

/** Fetch and parse one source index. */
export async function fetchIndex(
  source: SourceSpec,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<IndexEntry[]> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetch(source.url, { signal: combined, redirect: "follow" });
  } catch (error) {
    throw new EnvError(
      ErrorCode.network,
      `cannot fetch ${source.url}: ${(error as Error).message}`,
    );
  }
  if (!response.ok) {
    throw new EnvError(ErrorCode.network, `${source.url} returned HTTP ${response.status}`);
  }
  return parseIndex(source.format, await response.text());
}
