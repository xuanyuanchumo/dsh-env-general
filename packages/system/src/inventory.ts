/**
 * Process-local inventory cache around the read-only OS environment domains.
 *
 * A panel can open long after plugin activation, but the first paint must not
 * pay for three registry queries or a shell-profile read. The cache warms in the
 * background, serves a stale snapshot while one refresh is in flight, and keeps
 * only one reader per domain set so repeated route calls cannot stampede the OS.
 *
 * Values stay in memory only. The status projection deliberately exposes counts
 * and reasons, never values: the OS panel still goes through `env_os` for the
 * masked rows.
 */

import { OS_DOMAINS, type OsDomain, type OsDomainRead } from "./domains.js";

/** Why a scan started. */
export type OsScanTrigger = "startup" | "request" | "refresh" | "write";

/** Coarse state shown next to the system-environment summary. */
export type OsScanState = "idle" | "scanning" | "ready" | "degraded" | "error";

/** Per-domain status without any values. */
export interface OsScanDomainView {
  id: OsDomain;
  available: boolean;
  writable: boolean;
  count: number;
  source?: string;
  reason?: string;
  unresolved?: number;
}

/** Status projection attached to `/os` and `/os?status=1`. */
export interface OsScanView {
  state: OsScanState;
  trigger?: OsScanTrigger;
  startedAt?: string;
  finishedAt?: string;
  /** Milliseconds between scan start and the captured snapshot. */
  durationMs?: number;
  /** Milliseconds since the snapshot was captured. */
  ageMs?: number;
  /** The snapshot is older than `cacheMs` or was invalidated by a write. */
  stale: boolean;
  /** A refresh is in flight while an older snapshot is still served. */
  refreshing: boolean;
  revision: number;
  cacheMs: number;
  domains: OsScanDomainView[];
  available: number;
  unavailable: number;
  total: number;
  /** Sum of values across available domains; duplicates are counted per domain. */
  entries: number;
  error?: string;
}

/** Cached values plus their status projection. */
export interface OsInventory {
  domains: OsDomainRead[];
  scan: OsScanView;
}

/** Options accepted by one inventory read. */
export interface OsInventoryOptions {
  /** Wait for a fresh read instead of serving a stale snapshot. */
  force?: boolean;
  trigger?: OsScanTrigger;
}

/** Injectable clock and reader, primarily for tests. */
export interface OsInventoryDeps {
  read: (ids: readonly OsDomain[]) => Promise<OsDomainRead[]>;
  defaultDomains: () => readonly OsDomain[];
  /**
   * Cache lifetime in milliseconds. A function keeps host settings live:
   * `Config.inventoryCacheMs` is volatile, so reading it once in the constructor
   * would silently ignore a settings-page change until the next host restart.
   */
  cacheMs?: number | (() => number | undefined);
  now?: () => number;
  /** Minimum gap between two failed scans of the same domain set. */
  retryMs?: number;
}

interface CacheEntry {
  domains: OsDomainRead[];
  startedAt: number;
  capturedAt: number;
  durationMs: number;
  trigger: OsScanTrigger;
  revision: number;
  invalidated: boolean;
}

interface ScanFailure {
  startedAt: number;
  capturedAt: number;
  durationMs: number;
  trigger: OsScanTrigger;
  error: string;
}

const DEFAULT_CACHE_MS = 30_000;
/** A failed scan is not repeated on every status poll; the panel retries later. */
const DEFAULT_RETRY_MS = 3_000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function iso(value: number): string {
  return new Date(value).toISOString();
}

/** Keep a stable request order and reject duplicates while preserving caller order. */
function normalizeDomains(
  ids: readonly OsDomain[] | undefined,
  fallback: readonly OsDomain[],
): OsDomain[] {
  const requested = ids && ids.length > 0 ? ids : fallback;
  const out: OsDomain[] = [];
  for (const id of requested) {
    if (!OS_DOMAINS.includes(id) || out.includes(id)) continue;
    out.push(id);
  }
  return out;
}

/** Cache key is order-insensitive; the read still preserves caller order. */
function cacheKey(domains: readonly OsDomain[]): string {
  return [...domains].sort().join("|");
}

function summarize(domains: readonly OsDomainRead[]): OsScanDomainView[] {
  return domains.map((domain) => ({
    id: domain.id,
    available: domain.available,
    writable: domain.writable,
    count: Object.keys(domain.values).length,
    ...(domain.source ? { source: domain.source } : {}),
    ...(domain.reason ? { reason: domain.reason } : {}),
    ...(domain.unresolved && domain.unresolved.length > 0
      ? { unresolved: domain.unresolved.length }
      : {}),
  }));
}

function stateOf(domains: readonly OsDomainRead[]): OsScanState {
  if (domains.length === 0) return "error";
  const available = domains.filter((domain) => domain.available).length;
  if (available === 0) return "error";
  return available === domains.length ? "ready" : "degraded";
}

/**
 * Single-flight, stale-while-revalidate cache for OS domain reads.
 *
 * `get()` never rejects for a reader failure: it returns an error projection so
 * the panel can show the degraded state and keep its other tabs usable.
 */
export class OsInventoryCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<OsInventory>>();
  private readonly starts = new Map<string, number>();
  private readonly failures = new Map<string, ScanFailure>();
  private readonly deps: OsInventoryDeps;
  private readonly cacheMsSource: number | (() => number | undefined) | undefined;
  private readonly retryMs: number;
  private revision = 0;
  private disposed = false;

  constructor(deps: OsInventoryDeps) {
    this.deps = deps;
    this.cacheMsSource = deps.cacheMs;
    this.retryMs =
      typeof deps.retryMs === "number" && Number.isFinite(deps.retryMs)
        ? Math.max(0, Math.trunc(deps.retryMs))
        : DEFAULT_RETRY_MS;
  }

  /** Current cache lifetime, resolved on every read for volatile config. */
  private cacheMs(): number {
    const value =
      typeof this.cacheMsSource === "function" ? this.cacheMsSource() : this.cacheMsSource;
    return typeof value === "number" && Number.isFinite(value)
      ? Math.max(0, Math.trunc(value))
      : DEFAULT_CACHE_MS;
  }

  /** Last known status without starting a read. */
  status(ids?: readonly OsDomain[]): OsScanView {
    const list = this.resolve(ids);
    const key = cacheKey(list);
    const entry = this.entries.get(key);
    if (entry) {
      const ageMs = Math.max(0, this.now() - entry.capturedAt);
      const cacheMs = this.cacheMs();
      const stale = entry.invalidated || cacheMs === 0 || ageMs > cacheMs;
      return this.project(entry, stale, this.inflight.has(key));
    }
    const failure = this.failures.get(key);
    if (failure) {
      if (this.inflight.has(key)) {
        return this.emptyScan(list, "scanning", "request", this.starts.get(key), true);
      }
      const scan = this.emptyScan(list, "error", failure.trigger, failure.startedAt, false);
      scan.finishedAt = iso(failure.capturedAt);
      scan.durationMs = failure.durationMs;
      scan.error = failure.error;
      // Inside the retry window the status is a settled error, not a stale
      // snapshot: `scanStatus` only starts a retry when `stale` is true, so a
      // failing registry is not re-read on every 1.2 s poll.
      scan.stale = this.failureReady(key);
      return scan;
    }
    const startedAt = this.starts.get(key);
    return this.emptyScan(
      list,
      startedAt === undefined ? "idle" : "scanning",
      startedAt === undefined ? "request" : "request",
      startedAt,
      this.inflight.has(key),
    );
  }

  /** Read a set, reusing a fresh snapshot when possible. */
  async get(ids?: readonly OsDomain[], options: OsInventoryOptions = {}): Promise<OsInventory> {
    const list = this.resolve(ids);
    const key = cacheKey(list);
    const entry = this.entries.get(key);
    const cacheMs = this.cacheMs();
    const fresh =
      entry !== undefined &&
      !entry.invalidated &&
      cacheMs > 0 &&
      this.now() - entry.capturedAt <= cacheMs;
    if (entry && fresh && options.force !== true) {
      return { domains: entry.domains, scan: this.project(entry, false, false) };
    }
    if (entry && !entry.invalidated && cacheMs > 0 && options.force !== true) {
      // Stale-while-revalidate: return the old rows immediately and let the
      // background scan publish a newer revision for the next request.
      this.background(list, key, options.trigger ?? "request");
      return { domains: entry.domains, scan: this.project(entry, true, true) };
    }
    return this.run(list, key, options.trigger ?? (options.force === true ? "refresh" : "request"));
  }

  /** Force one read and wait for it. */
  refresh(ids?: readonly OsDomain[], trigger: OsScanTrigger = "refresh"): Promise<OsInventory> {
    const list = this.resolve(ids);
    return this.run(list, cacheKey(list), trigger);
  }

  /**
   * Drop cached values after a write. The next caller performs a fresh read;
   * an in-flight scan is detached so its pre-write result cannot be published.
   */
  invalidate(): void {
    for (const entry of this.entries.values()) entry.invalidated = true;
    this.entries.clear();
    this.inflight.clear();
    this.starts.clear();
    this.failures.clear();
  }

  /** Stop publishing results from scans still running at plugin teardown. */
  dispose(): void {
    this.disposed = true;
    this.entries.clear();
    this.inflight.clear();
    this.starts.clear();
    this.failures.clear();
  }

  /** Whether a failed scan may be retried now (outside the backoff window). */
  private failureReady(key: string): boolean {
    const failure = this.failures.get(key);
    if (!failure) return false;
    return this.now() - failure.capturedAt >= this.retryMs;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private resolve(ids?: readonly OsDomain[]): OsDomain[] {
    return normalizeDomains(ids, this.deps.defaultDomains());
  }

  private background(list: OsDomain[], key: string, trigger: OsScanTrigger): void {
    if (this.disposed || this.inflight.has(key)) return;
    void this.run(list, key, trigger).catch(() => undefined);
  }

  private run(list: OsDomain[], key: string, trigger: OsScanTrigger): Promise<OsInventory> {
    if (this.disposed) return Promise.resolve(this.fatal(list, "inventory disposed"));
    const current = this.inflight.get(key);
    if (current) return current;

    const startedAt = this.now();
    this.starts.set(key, startedAt);
    let promise!: Promise<OsInventory>;
    promise = (async () => {
      let domains: OsDomainRead[] = [];
      let error: string | undefined;
      try {
        domains = await this.deps.read(list);
      } catch (reason) {
        error = messageOf(reason);
      }
      const capturedAt = this.now();
      const durationMs = Math.max(0, capturedAt - startedAt);
      const attached = this.inflight.get(key) === promise;
      if (error || domains.length === 0) {
        const detail = error ?? "no OS domains were read";
        if (this.disposed || !attached) {
          // A scan detached by invalidate() or plugin teardown must not leave a
          // stale failure behind or delete a newer snapshot published since.
          return this.fatal(list, detail, startedAt, capturedAt, durationMs, trigger);
        }
        this.entries.delete(key);
        this.failures.set(key, {
          startedAt,
          capturedAt,
          durationMs,
          trigger,
          error: detail,
        });
        return this.fatal(list, detail, startedAt, capturedAt, durationMs, trigger);
      }
      if (this.disposed || !attached) {
        // A write invalidated this scan, or the plugin is unloading. Do not
        // publish it into the cache; the caller still gets a coherent result.
        const scan = this.project(
          {
            domains,
            startedAt,
            capturedAt,
            durationMs,
            trigger,
            revision: this.revision,
            invalidated: true,
          },
          true,
          false,
        );
        return { domains, scan };
      }
      this.revision += 1;
      this.failures.delete(key);
      const entry: CacheEntry = {
        domains,
        startedAt,
        capturedAt,
        durationMs,
        trigger,
        revision: this.revision,
        invalidated: false,
      };
      this.entries.set(key, entry);
      return { domains, scan: this.project(entry, false, false) };
    })();
    this.inflight.set(key, promise);
    void promise.then(
      () => {
        if (this.inflight.get(key) === promise) {
          this.inflight.delete(key);
          this.starts.delete(key);
        }
      },
      () => {
        if (this.inflight.get(key) === promise) {
          this.inflight.delete(key);
          this.starts.delete(key);
        }
      },
    );
    return promise;
  }

  private project(entry: CacheEntry, stale: boolean, refreshing: boolean): OsScanView {
    const domains = summarize(entry.domains);
    const available = domains.filter((domain) => domain.available).length;
    return {
      state: stateOf(entry.domains),
      trigger: entry.trigger,
      startedAt: iso(entry.startedAt),
      finishedAt: iso(entry.capturedAt),
      durationMs: entry.durationMs,
      ageMs: Math.max(0, this.now() - entry.capturedAt),
      stale,
      refreshing,
      revision: entry.revision,
      cacheMs: this.cacheMs(),
      domains,
      available,
      unavailable: domains.length - available,
      total: domains.length,
      entries: domains
        .filter((domain) => domain.available)
        .reduce((total, domain) => total + domain.count, 0),
    };
  }

  private emptyScan(
    list: readonly OsDomain[],
    state: OsScanState,
    trigger: OsScanTrigger,
    startedAt?: number,
    refreshing = false,
  ): OsScanView {
    return {
      state,
      trigger,
      ...(startedAt !== undefined ? { startedAt: iso(startedAt) } : {}),
      stale: true,
      refreshing,
      revision: this.revision,
      cacheMs: this.cacheMs(),
      domains: list.map((id) => ({
        id,
        available: false,
        writable: false,
        count: 0,
        reason: state === "idle" ? "尚未扫描" : state === "scanning" ? "正在扫描" : "扫描失败",
      })),
      available: 0,
      unavailable: list.length,
      total: list.length,
      entries: 0,
    };
  }

  private fatal(
    list: readonly OsDomain[],
    error: string,
    startedAt?: number,
    capturedAt?: number,
    durationMs?: number,
    trigger: OsScanTrigger = "request",
  ): OsInventory {
    const scan = this.emptyScan(list, "error", trigger, startedAt, false);
    scan.error = error;
    if (capturedAt !== undefined) scan.finishedAt = iso(capturedAt);
    if (durationMs !== undefined) scan.durationMs = durationMs;
    scan.revision = this.revision;
    return { domains: [], scan };
  }
}
