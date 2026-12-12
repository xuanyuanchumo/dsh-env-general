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
import type { ServerResponse } from "node:http";
interface FileStamp {
    mtimeMs: number;
    size: number;
}
export interface ChangeFeedOptions {
    /** Directory shared by core (`state.json`) and runtime (`runtime.json`). */
    dataDir?: string;
    /** Metadata poll interval. */
    pollMs?: number;
    /** Keep-alive interval for idle SSE clients. */
    heartbeatMs?: number;
    /** Injectable clock for deterministic tests. */
    now?: () => number;
    /** Injectable stat for tests or alternate storage. */
    statFile?: (file: string) => Promise<FileStamp>;
}
export interface ChangeFeed {
    /** Attach one SSE response; the caller owns the HTTP handshake headers. */
    subscribe(res: ServerResponse): () => void;
    /** Poll once; exported so tests do not wait for a timer. */
    pollNow(): Promise<void>;
    /** Stop timers and close every attached response. */
    close(): void;
    readonly clients: number;
}
export declare function createChangeFeed(options?: ChangeFeedOptions): ChangeFeed;
export {};
