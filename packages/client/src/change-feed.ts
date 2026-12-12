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

import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { ServerResponse } from "node:http";

const WATCHED_FILES = ["state.json", "runtime.json"] as const;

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

interface Client {
  res: ServerResponse;
  lastWrite: number;
}

function writable(res: ServerResponse): boolean {
  return !res.writableEnded && !res.destroyed;
}

function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function createChangeFeed(options: ChangeFeedOptions = {}): ChangeFeed {
  const pollMs = Math.max(100, options.pollMs ?? 750);
  const heartbeatMs = Math.max(1_000, options.heartbeatMs ?? 15_000);
  const now = options.now ?? (() => Date.now());
  const statFile =
    options.statFile ??
    (async (file: string): Promise<FileStamp> => {
      const info = await stat(file);
      return { mtimeMs: info.mtimeMs, size: info.size };
    });
  const files = options.dataDir ? WATCHED_FILES.map((name) => join(options.dataDir!, name)) : [];
  const clients = new Map<ServerResponse, Client>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let baseline: string | undefined;
  let closed = false;

  function clearTimer(): void {
    if (timer) clearInterval(timer);
    timer = undefined;
  }

  function remove(res: ServerResponse): void {
    clients.delete(res);
    if (clients.size === 0) clearTimer();
  }

  function write(res: ServerResponse, text: string): void {
    if (!writable(res)) {
      remove(res);
      return;
    }
    try {
      res.write(text);
      const client = clients.get(res);
      if (client) client.lastWrite = now();
    } catch {
      remove(res);
    }
  }

  function broadcast(): void {
    for (const res of clients.keys())
      write(res, frame("changed", { at: new Date(now()).toISOString() }));
  }

  async function snapshot(): Promise<string> {
    if (files.length === 0) return "unwatched";
    const stamps = await Promise.all(
      files.map(async (file) => {
        try {
          const info = await statFile(file);
          return `${file}:${info.mtimeMs}:${info.size}`;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return `${file}:-`;
          // A transient permission or sharing error must not tear down SSE.
          return `${file}:error`;
        }
      }),
    );
    return stamps.join("|");
  }

  async function pollNow(): Promise<void> {
    if (closed) return;
    const next = await snapshot();
    if (baseline === undefined) {
      baseline = next;
      return;
    }
    if (next !== baseline) {
      baseline = next;
      broadcast();
      return;
    }
    if (clients.size === 0) return;
    for (const client of clients.values()) {
      if (now() - client.lastWrite >= heartbeatMs) write(client.res, ": ping\n\n");
    }
  }

  function ensureTimer(): void {
    if (timer || closed) return;
    timer = setInterval(() => {
      void pollNow().catch(() => undefined);
    }, pollMs);
    timer.unref?.();
  }

  function subscribe(res: ServerResponse): () => void {
    if (closed || !writable(res)) return () => undefined;
    clients.set(res, { res, lastWrite: now() });
    ensureTimer();
    // EventSource reconnects in 5 s; start with a named ready event so the
    // browser can distinguish a live stream from a buffered response.
    write(res, "retry: 5000\n\n");
    write(res, frame("ready", { intervalMs: pollMs }));
    if (baseline === undefined) void pollNow().catch(() => undefined);
    return () => remove(res);
  }

  function close(): void {
    closed = true;
    clearTimer();
    for (const res of clients.keys()) {
      if (writable(res)) {
        try {
          res.end();
        } catch {
          // The host may already have torn down the socket.
        }
      }
    }
    clients.clear();
  }

  return {
    subscribe,
    pollNow,
    close,
    get clients() {
      return clients.size;
    },
  };
}
