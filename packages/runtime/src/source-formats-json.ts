// R43: JSON feed source index parsers (Node, Go, Adoptium, Python, Maven/Gradle).
import { EnvError, ErrorCode } from "dsh-env-core";
import { compareVersions, parseVersion } from "./versions.js";
import {
  GO_ARCH,
  GO_OS,
  NODE_ARCH,
  NODE_OS,
  pushRow,
  type IndexEntry,
  type NodeFile,
} from "./source-index-shared.js";

export function nodeEntry(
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

export function goEntry(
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

export function adoptiumEntry(raw: Record<string, unknown>): IndexEntry | undefined {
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
export function pythonTarget(platform: NodeJS.Platform, arch: string): string | undefined {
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
export function pythonEntries(
  payload: string,
  platform: NodeJS.Platform,
  arch: string,
): IndexEntry[] {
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
export function mavenBase(sourceUrl?: string): string {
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
export function mavenEntries(payload: string, sourceUrl?: string): IndexEntry[] {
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
export function gradleEntries(payload: string): IndexEntry[] {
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
