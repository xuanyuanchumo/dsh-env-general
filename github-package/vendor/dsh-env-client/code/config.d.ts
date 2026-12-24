import Schema from "@deepseek-ai/schemastery";
/** Behaviour switches for the browser bridge. */
export interface Config {
    enabled: boolean;
    maxBodyBytes: number;
    timeoutMs: number;
    /** Cross-process metadata poll interval for the SSE feed. */
    eventPollMs?: number;
    /** Poll interval while the filesystem watcher is unavailable. */
    eventFallbackPollMs?: number;
    /** First watcher retry delay; doubles up to 5 minutes. */
    eventWatchRetryMs?: number;
    /** Set false on filesystems where `fs.watch` is unreliable or costly. */
    eventWatch?: boolean;
    /** Idle SSE keep-alive interval. */
    eventHeartbeatMs?: number;
    /** Default long-poll window for hosts without `EventSource`. */
    eventWaitMs?: number;
}
/** Schemastery schema of {@link Config}. */
export declare const Config: Schema<Config>;
