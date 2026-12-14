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
import { type OsDomain, type OsDomainRead } from "./domains.js";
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
/**
 * Single-flight, stale-while-revalidate cache for OS domain reads.
 *
 * `get()` never rejects for a reader failure: it returns an error projection so
 * the panel can show the degraded state and keep its other tabs usable.
 */
export declare class OsInventoryCache {
    private readonly entries;
    private readonly inflight;
    private readonly starts;
    private readonly failures;
    private readonly deps;
    private readonly cacheMsSource;
    private readonly retryMs;
    private revision;
    private disposed;
    constructor(deps: OsInventoryDeps);
    /** Current cache lifetime, resolved on every read for volatile config. */
    private cacheMs;
    /** Last known status without starting a read. */
    status(ids?: readonly OsDomain[]): OsScanView;
    /** Read a set, reusing a fresh snapshot when possible. */
    get(ids?: readonly OsDomain[], options?: OsInventoryOptions): Promise<OsInventory>;
    /** Force one read and wait for it. */
    refresh(ids?: readonly OsDomain[], trigger?: OsScanTrigger): Promise<OsInventory>;
    /**
     * Drop cached values after a write. The next caller performs a fresh read;
     * an in-flight scan is detached so its pre-write result cannot be published.
     */
    invalidate(): void;
    /** Stop publishing results from scans still running at plugin teardown. */
    dispose(): void;
    /** Whether a failed scan may be retried now (outside the backoff window). */
    private failureReady;
    private now;
    private resolve;
    private background;
    private run;
    private project;
    private emptyScan;
    private fatal;
}
