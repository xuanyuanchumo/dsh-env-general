// R43: long-poll wait state machine split from change-feed.ts.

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

export interface ChangeWaiter {
  settled: boolean;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  onAbort?: () => void;
  finish: (result: ChangeWaitResult) => void;
}

export interface ChangeWaitContext {
  isClosed(): boolean;
  currentRevision(): number;
  settle(waiter: ChangeWaiter, result: ChangeWaitResult): void;
  waiters: Set<ChangeWaiter>;
  ensureTimer(): void;
  pollNow(): Promise<void>;
}

export function waitForChange(
  context: ChangeWaitContext,
  cursor: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ChangeWaitResult> {
  const { isClosed, currentRevision, settle, waiters, ensureTimer, pollNow } = context;
  const revision = currentRevision();
  const closed = isClosed();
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
    const waiter: ChangeWaiter = {
      settled: false,
      timer: undefined as unknown as ReturnType<typeof setTimeout>,
      signal,
      finish: resolve,
    };
    const window = Math.min(Math.max(Number.isFinite(timeoutMs) ? timeoutMs : 25_000, 100), 55_000);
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
