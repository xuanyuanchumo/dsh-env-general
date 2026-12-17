/**
 * Inactivity watchdog for a network request or stream.
 *
 * `reset()` re-arms the timer after every sign of progress (response headers,
 * each body chunk). The signal only aborts when no progress happens for the
 * whole window, so slow but healthy downloads are not cut off by a total-size
 * timeout. Callers must call `dispose()` when finished.
 */
export interface IdleTimeout {
  /** Aborted when the caller cancels or no progress arrives within the window. */
  signal: AbortSignal;
  /** True only when this watchdog fired (not when the caller cancelled). */
  timedOut(): boolean;
  /** Re-arm the inactivity window after progress. */
  reset(): void;
  /** Release the timer and external abort listener. Safe to call repeatedly. */
  dispose(): void;
}

/** Create an inactivity watchdog; external aborts propagate immediately. */
export function idleTimeout(timeoutMs: number, external?: AbortSignal): IdleTimeout {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onAbort = (): void => controller.abort(external?.reason);
  if (external) {
    if (external.aborted) controller.abort(external.reason);
    else external.addEventListener("abort", onAbort, { once: true });
  }
  const arm = (): void => {
    if (controller.signal.aborted) return;
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`no data received for ${timeoutMs} ms`));
    }, timeoutMs);
    timer.unref?.();
  };
  arm();
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    reset: () => {
      if (controller.signal.aborted) return;
      if (timer) clearTimeout(timer);
      arm();
    },
    dispose: () => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      external?.removeEventListener("abort", onAbort);
    },
  };
}
