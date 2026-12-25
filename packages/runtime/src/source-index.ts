import { createHash } from "node:crypto";
import { EnvError, ErrorCode } from "dsh-env-core";
import type { Config } from "./config.js";
import { recordMetric } from "./metrics.js";
import { fetchIndexMeta, type IndexEntry } from "./sources.js";
import type { SourceSignatureMetadata } from "./signature.js";
import type { RuntimeDoc, SourceHealth, SourceProbe, SourceSpec } from "./types.js";

/** Cache row kept for one signed or unsigned source index. */
interface IndexCacheEntry {
  at: number;
  rows: IndexEntry[];
  etag?: string;
  expiresAt?: string;
}

/**
 * Persistence and locking surface owned by the runtime service. The source
 * index store never touches the document directly; it goes through these
 * callbacks so sequence state stays behind the service's global save lock.
 */
export interface SourceIndexHost {
  readonly config: Pick<Config, "defaultMirror" | "indexCacheMs" | "indexTimeoutMs">;
  document(): RuntimeDoc;
  lock<T>(key: string, task: () => Promise<T>): Promise<T>;
  saveDocument(): Promise<void>;
}

/**
 * TTL cache, in-flight deduplication, health records and sequence replay
 * protection for runtime version source indexes. Keeping these concerns in one
 * store lets the runtime service dispose them with a single `clear()` call.
 */
export class SourceIndexStore {
  private readonly cache = new Map<string, IndexCacheEntry>();
  /**
   * Concurrent no-signal reads of one source share a single fetch. Signals are
   * caller-owned, so a caller that can abort never joins another caller's
   * request.
   */
  private readonly inflight = new Map<string, Promise<IndexEntry[]>>();
  private readonly health = new Map<string, SourceHealth>();

  constructor(private readonly host: SourceIndexHost) {}

  /** Stable cache key: runtime, source identity and index trust root. */
  key(runtimeId: string, source: SourceSpec): string {
    const spec = source.indexSignature;
    // The legacy single-key fingerprint is kept byte-for-byte so an upgrade
    // does not reset cached indexes or accepted manifest sequences. Keyring
    // entries extend the fingerprint only by key material and id; `notAfter`,
    // `revoked` and `maxValidityMs` are local trust/verification policy, not
    // part of the trust root, so the TTL cache re-verifies them without
    // resetting sequences.
    const signature = spec
      ? createHash("sha256")
          .update(
            [
              `${spec.algorithm}\0${spec.format ?? "raw"}\0${spec.url}\0${spec.publicKey ?? ""}`,
              ...(spec.publicKeys ?? []).map((key) => `${key.id ?? ""}\0${key.publicKey}`),
            ].join("\0"),
          )
          .digest("hex")
      : "unsigned";
    return `${runtimeId}|${source.id}|${source.url}|${source.format}|${signature}`;
  }

  /** Drop manifest sequence records that can no longer match any source. */
  forgetSequences(runtimeId: string, sourceId?: string): void {
    const doc = this.host.document();
    if (!doc.indexSequences) return;
    const prefix = sourceId ? `${runtimeId}|${sourceId}|` : `${runtimeId}|`;
    for (const key of Object.keys(doc.indexSequences)) {
      if (key.startsWith(prefix)) delete doc.indexSequences[key];
    }
  }

  /** Fetch one index through the TTL cache. Errors are not cached. */
  async indexFor(
    runtimeId: string,
    source: SourceSpec,
    signal?: AbortSignal,
    force = false,
  ): Promise<IndexEntry[]> {
    const key = this.key(runtimeId, source);
    const cached = this.cache.get(key);
    if (!force && cached && this.fresh(cached)) {
      recordMetric("indexCacheHits");
      return cached.rows;
    }
    recordMetric("indexCacheMisses");
    // A forced probe and an abortable caller keep their own request. Only
    // cache-miss reads without a signal share an in-flight fetch, so one
    // caller's abort cannot cancel another caller's result.
    const pending = !force && signal === undefined ? this.inflight.get(key) : undefined;
    if (pending) return pending;
    const task = this.loadIndex(key, source, signal, cached);
    if (!force && signal === undefined) {
      this.inflight.set(key, task);
      const cleanup = (): void => {
        if (this.inflight.get(key) === task) this.inflight.delete(key);
      };
      void task.then(cleanup, cleanup);
    }
    return task;
  }

  /** A signed index cache entry is only fresh until its manifest expires. */
  private fresh(entry: { at: number; expiresAt?: string }): boolean {
    if (Date.now() - entry.at >= this.host.config.indexCacheMs) return false;
    return !entry.expiresAt || Date.parse(entry.expiresAt) > Date.now();
  }

  /** Run one index request and update the cache and source health. */
  private async loadIndex(
    key: string,
    source: SourceSpec,
    signal: AbortSignal | undefined,
    cached: IndexCacheEntry | undefined,
  ): Promise<IndexEntry[]> {
    const expiredCache =
      cached?.expiresAt !== undefined && Date.parse(cached.expiresAt) <= Date.now();
    const conditional = expiredCache ? undefined : cached?.etag;
    try {
      const result = await fetchIndexMeta(
        source,
        this.host.config.indexTimeoutMs,
        signal,
        conditional,
      );
      if (result.signature) await this.acceptSequence(key, result.signature);
      const at = Date.now();
      if (result.notModified && cached && !expiredCache) {
        this.cache.set(key, {
          at,
          rows: cached.rows,
          etag: result.etag,
          ...(cached.expiresAt ? { expiresAt: cached.expiresAt } : {}),
        });
        this.health.set(key, {
          ok: true,
          at,
          etag: result.etag,
          confidence: this.nextConfidence(key, true),
        });
        return cached.rows;
      }
      if (result.notModified) {
        throw new EnvError(
          ErrorCode.signatureInvalid,
          "signed index cache expired and the server returned 304 without a fresh manifest",
        );
      }
      this.cache.set(key, {
        at,
        rows: result.rows,
        etag: result.etag,
        ...(result.signature?.expiresAt ? { expiresAt: result.signature.expiresAt } : {}),
      });
      this.health.set(key, {
        ok: true,
        at,
        etag: result.etag,
        confidence: this.nextConfidence(key, true),
      });
      return result.rows;
    } catch (error) {
      const at = Date.now();
      const hardFailure =
        error instanceof EnvError &&
        (error.code === ErrorCode.signatureInvalid || error.code === ErrorCode.stateInconsistent);
      this.health.set(key, {
        ok: false,
        at,
        error: (error as Error).message,
        stale: cached !== undefined && !hardFailure && !expiredCache,
        confidence: this.nextConfidence(key, false),
      });
      if (cached && !hardFailure && !expiredCache) return cached.rows;
      throw error;
    }
  }

  /**
   * Accept a signed manifest only when its sequence advances, or repeats the
   * exact digest already accepted. The record is persisted before the index is
   * cached, so a restart cannot forget the last seen sequence.
   */
  private async acceptSequence(key: string, meta: SourceSignatureMetadata): Promise<void> {
    // One global lock serializes sequence mutations and their saveDoc write, so
    // two sources cannot overwrite each other's just-accepted sequence.
    await this.host.lock("index-sequences", async () => {
      const doc = this.host.document();
      const previous = doc.indexSequences?.[key];
      if (previous) {
        if (meta.sequence < previous.sequence) {
          recordMetric("indexReplayRejected");
          throw new EnvError(
            ErrorCode.signatureInvalid,
            `index sequence ${meta.sequence} is older than accepted sequence ${previous.sequence}`,
          );
        }
        if (meta.sequence === previous.sequence && meta.digest !== previous.digest) {
          recordMetric("indexReplayRejected");
          throw new EnvError(
            ErrorCode.signatureInvalid,
            `index sequence ${meta.sequence} was already used by another digest`,
          );
        }
        if (meta.sequence === previous.sequence && meta.digest === previous.digest) return;
      }
      doc.indexSequences ??= {};
      doc.indexSequences[key] = { ...meta };
      try {
        await this.host.saveDocument();
      } catch (error) {
        if (previous) doc.indexSequences[key] = previous;
        else delete doc.indexSequences[key];
        throw new EnvError(
          ErrorCode.stateInconsistent,
          `cannot persist index sequence state: ${(error as Error).message}`,
        );
      }
    });
  }

  /** Drop cached indexes and health records of one family. */
  invalidate(runtimeId: string): void {
    for (const key of this.cache.keys()) {
      if (key.startsWith(`${runtimeId}|`)) this.cache.delete(key);
    }
    for (const key of this.health.keys()) {
      if (key.startsWith(`${runtimeId}|`)) this.health.delete(key);
    }
  }

  /** Read the health record of one source key. */
  healthByKey(key: string): SourceHealth | undefined {
    return this.health.get(key);
  }

  /** Health record of one configured source. */
  healthFor(runtimeId: string, source: SourceSpec): SourceHealth | undefined {
    return this.health.get(this.key(runtimeId, source));
  }

  /** Exponential moving average of successful index fetches. */
  private nextConfidence(key: string, ok: boolean): number {
    const previous = this.health.get(key)?.confidence ?? 0.5;
    const next = previous * 0.7 + (ok ? 0.3 : 0);
    return Math.round(next * 1000) / 1000;
  }

  /**
   * Health-aware source ordering. A failed index drops below an untested one,
   * a stale cache sits between them, and `defaultMirror` breaks ties between
   * official and custom sources. Priority remains an explicit multiplier so
   * operators can still force a preference. A latency probe adds a bounded
   * bonus (full 5 points at or below 100 ms, fading linearly to 0 at 2 s) only
   * after `source_test` measured it, so unprobed ordering is unchanged and
   * priority (10 points per level) still dominates.
   */
  score(source: SourceSpec, health?: SourceHealth): number {
    const confidence = health?.confidence;
    const availability = health
      ? health.stale
        ? 55
        : health.ok
          ? confidence === undefined
            ? 100
            : 20 + 80 * confidence
          : 20
      : 70;
    const priority = Math.max(0, Math.min(100, source.priority ?? 0)) * 10;
    const preferred =
      (source.kind === "official" && this.host.config.defaultMirror === "official") ||
      (source.kind === "custom" && this.host.config.defaultMirror === "custom")
        ? 10
        : 0;
    const latency = health?.ok && !health.stale ? health.latencyMs : undefined;
    const speed =
      latency === undefined
        ? 0
        : Math.round(Math.max(0, Math.min(1, (2000 - latency) / 1900)) * 50) / 10;
    return availability + priority + preferred + speed;
  }

  /** Exponential moving average of probe latencies, rounded to whole ms. */
  private nextLatency(key: string, sampleMs: number): number {
    const previous = this.health.get(key)?.latencyMs;
    if (previous === undefined) return sampleMs;
    return Math.round(previous * 0.7 + sampleMs * 0.3);
  }

  /** Probe one source, update its latency EMA and return a values-free row. */
  async probe(runtimeId: string, source: SourceSpec): Promise<SourceProbe> {
    const key = this.key(runtimeId, source);
    try {
      const started = Date.now();
      const entries = await this.indexFor(runtimeId, source, undefined, true);
      const sample = Math.max(1, Date.now() - started);
      const health = this.health.get(key) ?? { ok: true, at: Date.now() };
      // A stale or failed record can stay behind when a caller short-circuits
      // indexFor; only a fresh successful probe earns a latency sample.
      const latencyMs = health.ok && !health.stale ? this.nextLatency(key, sample) : undefined;
      if (latencyMs !== undefined) this.health.set(key, { ...health, latencyMs });
      return {
        id: source.id,
        ok: health.ok,
        count: entries.length,
        ...(latencyMs !== undefined ? { latencyMs } : {}),
        ...(health.error ? { error: health.error } : {}),
        ...(health.stale ? { stale: true } : {}),
      };
    } catch (error) {
      return { id: source.id, ok: false, count: 0, error: (error as Error).message };
    }
  }

  /** Drop all cache, in-flight and health references on unload/hot reload. */
  clear(): void {
    this.cache.clear();
    this.inflight.clear();
    this.health.clear();
  }

  /** Number of live cache entries; used by architecture and unload tests. */
  get cacheSize(): number {
    return this.cache.size;
  }

  /** Number of live health entries; used by architecture and unload tests. */
  get healthSize(): number {
    return this.health.size;
  }
}
