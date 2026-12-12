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

/**
 * Files whose metadata means "models moved". `state.json` exists for the JSON
 * backend; the marker is written by core after every durable commit, including
 * hosts that keep state in a KV unit; `runtime.json` is always a file.
 */
const WATCHED_FILES = ["state.json", "runtime.json", ".dsh-env-change.json"] as const;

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
  /** Stop timers and close every attached response and waiter. */
  close(): void;
  /** Monotonic change count; resets to 0 when the host process restarts. */
  readonly revision: number;
  readonly clients: number;
  readonly waiters: number;
}

interface Client {
  res: ServerResponse;
  lastWrite: number;
}

interface Waiter {
  cursor: number;
  settled: boolean;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  onAbort?: () => void;
  finish: (result: ChangeWaitResult) => void;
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
  const waiters = new Set<Waiter>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let baseline: string | undefined;
  let closed = false;
  let revision = 0;

  function clearTimer(): void {
    if (timer) clearInterval(timer);
    timer = undefined;
  }

  /** Keep polling while at least one SSE client or long-poll waiter exists. */
  function maybeClearTimer(): void {
    if (clients.size === 0 && waiters.size === 0) clearTimer();
  }

  function remove(res: ServerResponse): void {
    clients.delete(res);
    maybeClearTimer();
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
    revision += 1;
    for (const res of clients.keys())
      write(res, frame("changed", { at: new Date(now()).toISOString() }));
    settleWaiters();
  }

  /** Resolve every waiter whose cursor predates the new revision. */
  function settleWaiters(): void {
    // Removing the current entry from a Set during iteration is safe.
    for (const waiter of waiters) {
      if (waiter.cursor >= revision) continue;
      settle(waiter, { revision, changed: true, reset: false, timeout: false, closed: false });
    }
  }

  function settle(waiter: Waiter, result: ChangeWaitResult): void {
    if (waiter.settled) return;
    waiter.settled = true;
    clearTimeout(waiter.timer);
    if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener("abort", waiter.onAbort);
    waiters.delete(waiter);
    maybeClearTimer();
    waiter.finish(result);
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
    for (const waiter of waiters) {
      settle(waiter, { revision, changed: false, reset: false, timeout: false, closed: true });
    }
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

  function waitForChange(
    cursor: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<ChangeWaitResult> {
    const at = Number.isFinite(cursor) && cursor > 0 ? Math.floor(cursor) : 0;
    if (closed) {
      return Promise.resolve({
        revision,
        changed: false,
        reset: false,
        timeout: false,
        closed: true,
      });
    }
    if (at > revision) {
      // The process restarted and lost its revision counter. The caller's
      // models may predate the restart, so force one fresh read.
      return Promise.resolve({
        revision,
        changed: true,
        reset: true,
        timeout: false,
        closed: false,
      });
    }
    if (at < revision) {
      return Promise.resolve({
        revision,
        changed: true,
        reset: false,
        timeout: false,
        closed: false,
      });
    }
    return new Promise<ChangeWaitResult>((resolve) => {
      const waiter: Waiter = {
        cursor: at,
        settled: false,
        timer: undefined as unknown as ReturnType<typeof setTimeout>,
        signal,
        finish: resolve,
      };
      const window = Math.min(
        Math.max(Number.isFinite(timeoutMs) ? timeoutMs : 25_000, 100),
        55_000,
      );
      waiter.timer = setTimeout(() => {
        settle(waiter, { revision, changed: false, reset: false, timeout: true, closed: false });
      }, window);
      waiter.timer.unref?.();
      if (signal) {
        waiter.onAbort = () => {
          settle(waiter, {
            revision,
            changed: false,
            reset: false,
            timeout: false,
            closed: false,
          });
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      waiters.add(waiter);
      ensureTimer();
      // Establish the metadata baseline now instead of after the first tick,
      // so a change that lands right after the request is not missed.
      void pollNow().catch(() => undefined);
    });
  }

  return {
    subscribe,
    waitForChange,
    pollNow,
    close,
    get revision() {
      return revision;
    },
    get clients() {
      return clients.size;
    },
    get waiters() {
      return waiters.size;
    },
  };
}
