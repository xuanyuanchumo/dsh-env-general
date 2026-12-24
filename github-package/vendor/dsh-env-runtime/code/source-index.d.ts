import type { Config } from "./config.js";
import { type IndexEntry } from "./sources.js";
import type { RuntimeDoc, SourceHealth, SourceProbe, SourceSpec } from "./types.js";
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
export declare class SourceIndexStore {
    private readonly host;
    private readonly cache;
    /**
     * Concurrent no-signal reads of one source share a single fetch. Signals are
     * caller-owned, so a caller that can abort never joins another caller's
     * request.
     */
    private readonly inflight;
    private readonly health;
    constructor(host: SourceIndexHost);
    /** Stable cache key: runtime, source identity and index trust root. */
    key(runtimeId: string, source: SourceSpec): string;
    /** Drop manifest sequence records that can no longer match any source. */
    forgetSequences(runtimeId: string, sourceId?: string): void;
    /** Fetch one index through the TTL cache. Errors are not cached. */
    indexFor(runtimeId: string, source: SourceSpec, signal?: AbortSignal, force?: boolean): Promise<IndexEntry[]>;
    /** A signed index cache entry is only fresh until its manifest expires. */
    private fresh;
    /** Run one index request and update the cache and source health. */
    private loadIndex;
    /**
     * Accept a signed manifest only when its sequence advances, or repeats the
     * exact digest already accepted. The record is persisted before the index is
     * cached, so a restart cannot forget the last seen sequence.
     */
    private acceptSequence;
    /** Drop cached indexes and health records of one family. */
    invalidate(runtimeId: string): void;
    /** Read the health record of one source key. */
    healthByKey(key: string): SourceHealth | undefined;
    /** Health record of one configured source. */
    healthFor(runtimeId: string, source: SourceSpec): SourceHealth | undefined;
    /** Exponential moving average of successful index fetches. */
    private nextConfidence;
    /**
     * Health-aware source ordering. A failed index drops below an untested one,
     * a stale cache sits between them, and `defaultMirror` breaks ties between
     * official and custom sources. Priority remains an explicit multiplier so
     * operators can still force a preference. A latency probe adds a bounded
     * bonus (full 5 points at or below 100 ms, fading linearly to 0 at 2 s) only
     * after `source_test` measured it, so unprobed ordering is unchanged and
     * priority (10 points per level) still dominates.
     */
    score(source: SourceSpec, health?: SourceHealth): number;
    /** Exponential moving average of probe latencies, rounded to whole ms. */
    private nextLatency;
    /** Probe one source, update its latency EMA and return a values-free row. */
    probe(runtimeId: string, source: SourceSpec): Promise<SourceProbe>;
    /** Drop all cache, in-flight and health references on unload/hot reload. */
    clear(): void;
    /** Number of live cache entries; used by architecture and unload tests. */
    get cacheSize(): number;
    /** Number of live health entries; used by architecture and unload tests. */
    get healthSize(): number;
}
