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

import { watch, type FSWatcher } from "node:fs";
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
  watchFactory?: (
    dir: string,
    listener: (event: string, fileName: string | Buffer | null) => void,
  ) => FSWatcher;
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

interface Client {
  res: ServerResponse;
  lastWrite: number;
}

interface Waiter {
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
  let pollInFlight: Promise<void> | undefined;
  let revision = 0;

  // Watcher fast path. The polling interval stays as the correctness safety
  // net: watchers are unavailable on some network shares and can be exhausted
  // under low `EMFILE` limits, while a missed poll only costs latency.
  const watchDir = options.dataDir;
  const watchEnabled = options.watch !== false && Boolean(watchDir);
  const watchDebounceMs = Math.max(0, options.watchDebounceMs ?? 80);
  const fallbackPollMs = Math.max(100, options.fallbackPollMs ?? 250);
  const watchRetryMs = Math.max(100, options.watchRetryMs ?? 30_000);
  const watchFactory =
    options.watchFactory ??
    ((dir: string, listener: (event: string, file: string | Buffer | null) => void) =>
      watch(dir, { persistent: false }, listener));
  let watcher: FSWatcher | undefined;
  let watchTimer: ReturnType<typeof setTimeout> | undefined;
  let watchBroken = false;
  let watchRetries = 0;
  let watchRetryAt = 0;
  let watchMisses = 0;
  let lastWatchEventAt = 0;

  function clearTimer(): void {
    if (timer) clearInterval(timer);
    timer = undefined;
  }

  function clearWatchTimer(): void {
    if (watchTimer) clearTimeout(watchTimer);
    watchTimer = undefined;
  }

  function closeWatcher(): void {
    clearWatchTimer();
    if (!watcher) return;
    const current = watcher;
    watcher = undefined;
    try {
      current.close();
    } catch {
      // Already closed by the filesystem.
    }
  }

  function schedulePoll(): void {
    if (closed || watchTimer) return;
    watchTimer = setTimeout(() => {
      watchTimer = undefined;
      void pollNow().catch(() => undefined);
    }, watchDebounceMs);
    watchTimer.unref?.();
  }

  /**
   * A network share can accept `fs.watch` yet never emit. Polling still sees
   * the change; two consecutive poll-observed changes with no watch event
   * prove the watcher is blind, so rebuild it and poll faster in the meantime.
   */
  function checkSilentWatcher(): void {
    if (!watchEnabled || !watcher || watchBroken || closed) return;
    if (now() - lastWatchEventAt <= pollMs * 2) return;
    watchMisses += 1;
    if (watchMisses < 2) return;
    watchMisses = 0;
    closeWatcher();
    markWatchBroken();
  }

  function noteWatchEvent(): void {
    lastWatchEventAt = now();
    watchMisses = 0;
  }

  function markWatchBroken(): void {
    watchBroken = true;
    const delay = Math.min(watchRetryMs * 2 ** watchRetries, 300_000);
    watchRetries = Math.min(watchRetries + 1, 4);
    watchRetryAt = now() + delay;
    // Poll faster while blind, then return to the normal interval on recovery.
    if (timer && (clients.size > 0 || waiters.size > 0)) startTimer(effectivePollMs());
  }

  function ensureWatcher(): void {
    if (watcher || closed || !watchEnabled || watchBroken) return;
    try {
      const created = watchFactory(watchDir!, (_event, fileName) => {
        // Any event proves the handle is alive, including temp names emitted
        // by an atomic save. Only relevant names need an immediate poll; a
        // temp-only rename must not make a healthy watcher look silent.
        noteWatchEvent();
        // Atomic saves on Windows can surface a temporary name; a null name
        // means the platform did not report one, so treat it as relevant.
        if (fileName !== null && !(WATCHED_FILES as readonly string[]).includes(String(fileName))) {
          return;
        }
        schedulePoll();
      });
      created.on("error", () => {
        // Polling still delivers every change; retry later with a growing delay.
        if (watcher === created) closeWatcher();
        markWatchBroken();
      });
      created.unref?.();
      watcher = created;
      watchRetries = 0;
      watchRetryAt = 0;
      watchMisses = 0;
      lastWatchEventAt = now();
    } catch {
      markWatchBroken();
    }
  }

  /** Rebuild a failed watcher after its backoff has elapsed. */
  function retryWatcherIfDue(): void {
    if (!watchBroken || watcher || closed || now() < watchRetryAt) return;
    watchBroken = false;
    ensureWatcher();
    // Recovery restores the normal interval; keep the fast one after a throw.
    if (!watchBroken) startTimer(effectivePollMs());
  }

  /** Keep polling while at least one SSE client or long-poll waiter exists. */
  function maybeClearTimer(): void {
    if (clients.size === 0 && waiters.size === 0) {
      clearTimer();
      closeWatcher();
    }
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

  /** Resolve every waiter on the new revision. */
  function settleWaiters(): void {
    for (const waiter of waiters) {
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

  async function pollOnce(watchCheck: boolean): Promise<void> {
    const next = await snapshot();
    if (baseline === undefined) {
      baseline = next;
      return;
    }
    if (next !== baseline) {
      if (watchCheck) checkSilentWatcher();
      baseline = next;
      broadcast();
      return;
    }
    if (clients.size === 0) return;
    for (const client of clients.values()) {
      if (now() - client.lastWrite >= heartbeatMs) write(client.res, ": ping\n\n");
    }
  }

  /**
   * Serialize polls: a slow or hung stat on a network share must not let timer
   * ticks stack up unbounded. Explicit `pollNow()` callers join the in-flight
   * pass instead of starting a second one.
   */
  function runPoll(watchCheck: boolean): Promise<void> {
    if (closed) return Promise.resolve();
    if (pollInFlight) return pollInFlight;
    const task = pollOnce(watchCheck).finally(() => {
      if (pollInFlight === task) pollInFlight = undefined;
    });
    pollInFlight = task;
    return task;
  }

  async function pollNow(): Promise<void> {
    await runPoll(false);
  }

  function effectivePollMs(): number {
    return watchBroken ? Math.min(pollMs, fallbackPollMs) : pollMs;
  }

  function startTimer(interval: number): void {
    clearTimer();
    if (closed || (clients.size === 0 && waiters.size === 0)) return;
    timer = setInterval(() => {
      retryWatcherIfDue();
      void runPoll(true).catch(() => undefined);
    }, interval);
    timer.unref?.();
  }

  function ensureTimer(): void {
    if (closed) return;
    ensureWatcher();
    if (timer) return;
    startTimer(effectivePollMs());
  }

  function subscribe(res: ServerResponse): () => void {
    if (closed) {
      // The route already sent SSE headers; end the stream instead of leaving
      // the connection open forever. EventSource will retry on its own.
      if (writable(res)) {
        try {
          res.end();
        } catch {
          // The host may already have torn down the socket.
        }
      }
      return () => undefined;
    }
    if (!writable(res)) return () => undefined;
    clients.set(res, { res, lastWrite: now() });
    ensureTimer();
    // EventSource reconnects in 5 s; start with a named ready event so the
    // browser can distinguish a live stream from a buffered response.
    write(res, "retry: 5000\n\n");
    write(res, frame("ready", { intervalMs: pollMs }));
    if (baseline === undefined) void pollNow().catch(() => undefined);
    return () => remove(res);
  }

  /**
   * Announce an in-process change without touching the filesystem. Duplicate
   * notifications are harmless: the panel re-reads and the overview cache
   * answers with the same body when scope revisions did not move.
   */
  function bump(): void {
    if (closed) return;
    if (clients.size === 0 && waiters.size === 0) return;
    // The host event already covers this commit, so a following poll must not
    // count it as a missed watch event.
    noteWatchEvent();
    broadcast();
  }

  function close(): void {
    closed = true;
    clearTimer();
    closeWatcher();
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
    if (signal?.aborted) {
      // The abort already fired; adding another listener would park the waiter
      // until the full window elapses with no client left to answer.
      return Promise.resolve({
        revision,
        changed: false,
        reset: false,
        timeout: true,
        closed: false,
      });
    }
    return new Promise<ChangeWaitResult>((resolve) => {
      const waiter: Waiter = {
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
    bump,
    close,
    get revision() {
      return revision;
    },
    get watchMode() {
      return watcher ? "watch" : "poll";
    },
    get watchRetries() {
      return watchRetries;
    },
    get watchRetryAt() {
      return watchRetryAt;
    },
    get clients() {
      return clients.size;
    },
    get waiters() {
      return waiters.size;
    },
  };
}
