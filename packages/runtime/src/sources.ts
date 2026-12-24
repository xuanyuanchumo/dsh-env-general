// R43: source index fetching/verification; parsers live in source-parser.ts.
import { EnvError, ErrorCode } from "dsh-env-core";
import { idleTimeout } from "./idle-timeout.js";
import { verifySourceSignatureBytes, type SourceSignatureMetadata } from "./signature.js";
import type { SourceSpec } from "./types.js";
import { MAX_SOURCE_INDEX_BYTES, parseIndex, type IndexEntry } from "./source-parser.js";

export {
  isSourceFormat,
  MAX_HTML_INDEX_ANCHORS,
  MAX_SOURCE_INDEX_BYTES,
  MAX_SOURCE_INDEX_ROWS,
  parseIndex,
  type IndexEntry,
} from "./source-parser.js";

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
