// R43: public source index parsing facade and dispatch.
import { EnvError, ErrorCode } from "dsh-env-core";
import { SOURCE_FORMATS, type SourceFormat } from "./types.js";
import { parseVersion } from "./versions.js";
import { finishIndex, pushRow, type IndexEntry, type NodeFile } from "./source-index-shared.js";
import { genericEntry, githubEntries, htmlEntries, npmEntries } from "./source-formats-web.js";
import {
  adoptiumEntry,
  goEntry,
  gradleEntries,
  mavenEntries,
  nodeEntry,
  pythonEntries,
} from "./source-formats-json.js";

export {
  MAX_HTML_INDEX_ANCHORS,
  MAX_SOURCE_INDEX_BYTES,
  MAX_SOURCE_INDEX_ROWS,
  type IndexEntry,
} from "./source-index-shared.js";

export function isSourceFormat(value: string): value is SourceFormat {
  return (SOURCE_FORMATS as readonly string[]).includes(value);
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
