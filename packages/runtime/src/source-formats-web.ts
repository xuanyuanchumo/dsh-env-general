// R43: web/ecosystem source index parsers (GitHub, HTML, npm, generic JSON).
import { EnvError, ErrorCode } from "dsh-env-core";
import { parseVersion } from "./versions.js";
import {
  ARCHIVE_PATH,
  ARCHIVE_TEXT,
  GITHUB_ARCH_TOKENS,
  GITHUB_PLATFORM_TOKENS,
  HTML_ANCHOR_WINDOW,
  MAX_HTML_INDEX_ANCHORS,
  pushRow,
  type IndexEntry,
} from "./source-index-shared.js";

/** Match a separator-delimited token without letting `darwin` match `win`. */
export function hasToken(name: string, tokens: readonly string[]): boolean {
  for (const token of tokens) {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    if (new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "iu").test(name)) return true;
  }
  return false;
}

/** Pick the GitHub asset for this platform without accepting another OS build. */
export function githubAsset(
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
export function githubEntries(
  payload: string,
  platform: NodeJS.Platform,
  arch: string,
): IndexEntry[] {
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

export function decodeHtml(value: string): string {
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
export function versionFromLink(value: string): string | undefined {
  const core = /\d+\.\d+\.\d+/u.exec(value);
  if (!core) return undefined;
  const rest = value.slice(core.index + core[0].length);
  const pre = /^[.-](rc|alpha|beta|pre|ea|snapshot|m)(?:[.-]?(\d+))?/iu.exec(rest);
  return pre ? `${core[0]}-${pre[1]!.toLowerCase()}${pre[2] ? `.${pre[2]}` : ""}` : core[0];
}

/** Extract archive links and their versions from an official HTML index page. */
export function htmlEntries(payload: string, sourceUrl?: string): IndexEntry[] {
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

export function integrityToSha512(value: unknown): string | undefined {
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
export function npmEntries(payload: string): IndexEntry[] {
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
export function npmBin(value: unknown, packageName: string): Record<string, string> | undefined {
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

export function genericEntry(raw: Record<string, unknown>): IndexEntry | undefined {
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
