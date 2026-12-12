/**
 * Cross-process change feed for the panel.
 *
 * DSH can run more than one host process against the same `dataDir`. A browser
 * `BroadcastChannel` cannot cross that process boundary, so the HTTP server
 * watches the two durable documents and emits a generic SSE event when either
 * changes. Only file metadata is inspected; document contents never cross the
 * boundary.
 * @module dsh-env-client/change-feed
 */
import { type FSWatcher } from "node:fs";
import type { ServerResponse } from "node:http";
interface FileStamp {
    mtimeMs: number;
    size: number;
}
export interface ChangeFeedOptions {
    /** Directory shared by core (`state.json`) and runtime (`runtime.json`). */
    dataDir?: string;
    /** Metadata poll interval; the safety net when the watcher is unavailable. */
    pollMs?: number;
    /** Keep-alive interval for idle SSE clients. */
    heartbeatMs?: number;
    /** Coalesce filesystem watcher bursts; default 80 ms. */
    watchDebounceMs?: number;
    /** Poll interval while the watcher is unavailable; default 250 ms. */
    fallbackPollMs?: number;
    /** First retry delay after a watcher failure; doubles to 5 min. */
    watchRetryMs?: number;
    /** Disable the watcher fast path; polling alone still detects changes. */
    watch?: boolean;
    /** Testing seam for `node:fs.watch`. */
    watchFactory?: (dir: string, listener: (event: string, fileName: string | Buffer | null) => void) => FSWatcher;
    /** Injectable clock for deterministic tests. */
    now?: () => number;
    /** Injectable stat for tests or alternate storage. */
    statFile?: (file: string) => Promise<FileStamp>;
}
/**
 * Result of one long-poll wait. `cursor` is the revision the caller should
 * send on the next request. `reset` means the caller's cursor is ahead of this
 * process (the host restarted), so the panel must re-read its models.
 */
export interface ChangeWaitResult {
    revision: number;
    changed: boolean;
    reset: boolean;
    /** The wait window elapsed with no change; the caller should poll again. */
    timeout: boolean;
    /** The feed was closed while the caller was waiting. */
    closed: boolean;
}
export interface ChangeFeed {
    /** Attach one SSE response; the caller owns the HTTP handshake headers. */
    subscribe(res: ServerResponse): () => void;
    /**
     * Wait until the shared documents move past `cursor`, the timeout elapses or
     * the signal aborts. This is the transport fallback for hosts where
     * `EventSource` cannot open a `dsh-app://` stream.
     */
    waitForChange(cursor: number, timeoutMs: number, signal?: AbortSignal): Promise<ChangeWaitResult>;
    /** Poll once; exported so tests do not wait for a timer. */
    pollNow(): Promise<void>;
    /**
     * Announce a change observed inside this host process, such as core's
     * `env/changed` event. This path does not depend on the marker file, so a
     * read-only data directory still wakes local panels.
     */
    bump(): void;
    /** Stop timers and close every attached response and waiter. */
    close(): void;
    /** Monotonic change count; resets to 0 when the host process restarts. */
    readonly revision: number;
    /** `watch` when a live handle exists, `poll` while degraded or disabled. */
    readonly watchMode: "watch" | "poll";
    /** Consecutive watcher rebuilds; resets on a successful handle. */
    readonly watchRetries: number;
    /** Epoch milliseconds of the next rebuild attempt, 0 when healthy. */
    readonly watchRetryAt: number;
    readonly clients: number;
    readonly waiters: number;
}
export declare function createChangeFeed(options?: ChangeFeedOptions): ChangeFeed;
export {};
