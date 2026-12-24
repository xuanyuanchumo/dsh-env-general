// R43: OS status polling hook split from hooks.ts.
import type { OsStatusData } from "./contracts.js";
import { osScanPending } from "./os-model.js";
import type { Ui } from "./types.js";
import { errorText } from "./types.js";

/**
 * Values-free system inventory status. The server warms one scan at plugin
 * activation; this hook only polls while that scan is idle, running, stale or
 * refreshing, then stops. It deliberately drives the overview card without
 * pulling thousands of OS values into first paint.
 */
export function useOsStatus(ui: Ui, scope: string, refreshToken = 0) {
  const { React, useState, useEffect, useCallback, request } = ui;
  const sequence = React.useRef(0);
  const active = React.useRef<AbortController | null>(null);
  const attempts = React.useRef(0);
  const [data, setData] = useState<OsStatusData | null>(null);
  const [error, setError] = useState("");
  const [exhausted, setExhausted] = useState(false);
  const load = useCallback(async () => {
    const id = ++sequence.current;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setError("");
    try {
      const next = await request<OsStatusData>(
        `api/dsh-env/os?status=1&scope=${encodeURIComponent(scope)}`,
        { signal: controller.signal },
      );
      if (id === sequence.current) setData(next);
    } catch (reason) {
      if (controller.signal.aborted || id !== sequence.current) return;
      setError(errorText(reason));
    } finally {
      if (active.current === controller) active.current = null;
    }
  }, [scope]);
  /** A user-visible retry gets a fresh polling budget even after the cap. */
  const reloadOsStatus = useCallback(async () => {
    attempts.current = 0;
    setExhausted(false);
    await load();
  }, [load]);
  useEffect(() => {
    attempts.current = 0;
    setExhausted(false);
    void load();
    return () => {
      sequence.current += 1;
      active.current?.abort();
    };
  }, [load, refreshToken]);
  useEffect(() => {
    const scan = data?.scan;
    if (!scan) {
      setExhausted(false);
      return;
    }
    if (!osScanPending(scan)) {
      attempts.current = 0;
      setExhausted(false);
      return;
    }
    if (attempts.current >= 12) {
      // The server may still be scanning, but the panel must stop hammering
      // the status endpoint; the overview exposes an explicit retry instead.
      setExhausted(true);
      return;
    }
    const timer = setTimeout(() => {
      attempts.current += 1;
      void load();
    }, 1_200);
    return () => clearTimeout(timer);
  }, [data?.scan, load]);
  return { data, error, exhausted, reloadOsStatus };
}
