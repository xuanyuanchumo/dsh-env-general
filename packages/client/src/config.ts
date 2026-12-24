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
export const Config: Schema<Config> = Schema.object({
  enabled: Schema.boolean().default(true),
  maxBodyBytes: Schema.number()
    .default(262_144)
    .volatile()
    .description("Maximum JSON request body accepted by the panel bridge"),
  timeoutMs: Schema.number()
    .default(60_000)
    .volatile()
    .description("Abort a panel request after this many milliseconds"),
  eventPollMs: Schema.natural().default(750),
  eventFallbackPollMs: Schema.natural().default(250),
  eventWatchRetryMs: Schema.natural().default(30_000),
  eventWatch: Schema.boolean().default(true),
  eventHeartbeatMs: Schema.natural().default(15_000),
  eventWaitMs: Schema.natural().default(25_000),
}) as unknown as Schema<Config>;
