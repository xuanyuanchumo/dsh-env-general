// R43: overview data hook split from hooks.ts.
import type { OverviewData } from "./contracts.js";
import type { Ui } from "./types.js";
import { errorText } from "./types.js";

export const OVERVIEW_ENTRY_PAGE = 500;
export const OVERVIEW_EFFECTIVE_PAGE = 2_000;

export function useOverview(ui: Ui, scope: string) {
  const { React, useState, useEffect, useCallback, request } = ui;
  const sequence = React.useRef(0);
  const active = React.useRef<AbortController | null>(null);
  const pageActive = React.useRef<AbortController | null>(null);
  const pageBusyRef = React.useRef(false);
  const loadedScope = React.useRef("");
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [pageBusy, setPageBusy] = useState(false);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    const id = ++sequence.current;
    active.current?.abort();
    pageActive.current?.abort();
    pageActive.current = null;
    pageBusyRef.current = false;
    setPageBusy(false);
    // A same-scope refresh keeps the current table visible to avoid flicker;
    // switching scope must not label the previous scope's rows as the new one.
    if (loadedScope.current && loadedScope.current !== scope) {
      loadedScope.current = "";
      setData(null);
    }
    const controller = new AbortController();
    active.current = controller;
    setLoading(true);
    setDetailLoading(false);
    setError("");
    try {
      const summary = await request<OverviewData>(
        `api/dsh-env/overview?scope=${encodeURIComponent(scope)}&mode=summary`,
        { signal: controller.signal },
      );
      if (id !== sequence.current) return;
      loadedScope.current = scope;
      setData(summary);
      setLoading(false);
      setDetailLoading(true);
      const full = await request<OverviewData>(
        `api/dsh-env/overview?scope=${encodeURIComponent(scope)}&entriesLimit=${OVERVIEW_ENTRY_PAGE}&effective=0`,
        { signal: controller.signal },
      );
      if (id !== sequence.current) return;
      loadedScope.current = scope;
      setData(full);
      setDetailLoading(false);
    } catch (reason) {
      if (controller.signal.aborted || id !== sequence.current) return;
      setError(errorText(reason));
      setLoading(false);
      setDetailLoading(false);
    } finally {
      if (active.current === controller) active.current = null;
    }
  }, [scope]);
  const loadMoreEntries = useCallback(async () => {
    if (pageBusyRef.current) return;
    pageActive.current?.abort();
    const controller = new AbortController();
    pageActive.current = controller;
    pageBusyRef.current = true;
    setPageBusy(true);
    setError("");
    try {
      const current = data?.entries?.length ?? 0;
      const page = await request<OverviewData>(
        `api/dsh-env/overview?scope=${encodeURIComponent(scope)}` +
          `&entriesOffset=${current}&entriesLimit=${OVERVIEW_ENTRY_PAGE}&effective=0`,
        { signal: controller.signal },
      );
      if (controller.signal.aborted || pageActive.current !== controller) return;
      loadedScope.current = scope;
      setData((previous) => {
        if (!previous) return page;
        const seen = new Set((previous.entries ?? []).map((row) => row.key));
        const entries = [...(previous.entries ?? [])];
        for (const row of page.entries ?? []) {
          if (!seen.has(row.key)) {
            seen.add(row.key);
            entries.push(row);
          }
        }
        return {
          ...previous,
          entries,
          entriesOffset: previous.entriesOffset ?? 0,
          entriesLimit: (previous.entriesLimit ?? OVERVIEW_ENTRY_PAGE) + OVERVIEW_ENTRY_PAGE,
          entriesTotal: page.entriesTotal ?? previous.entriesTotal,
        };
      });
    } catch (reason) {
      if (!controller.signal.aborted && pageActive.current === controller) {
        setError(errorText(reason));
      }
    } finally {
      if (pageActive.current === controller) {
        pageActive.current = null;
        pageBusyRef.current = false;
        setPageBusy(false);
      }
    }
  }, [scope, data?.entries?.length]);
  const loadEffective = useCallback(async () => {
    if (pageBusyRef.current) return;
    pageActive.current?.abort();
    const controller = new AbortController();
    pageActive.current = controller;
    pageBusyRef.current = true;
    setPageBusy(true);
    setError("");
    try {
      const page = await request<OverviewData>(
        `api/dsh-env/overview?scope=${encodeURIComponent(scope)}` +
          `&entriesLimit=0&effective=1&effectiveLimit=${OVERVIEW_EFFECTIVE_PAGE}`,
        { signal: controller.signal },
      );
      if (controller.signal.aborted || pageActive.current !== controller) return;
      loadedScope.current = scope;
      setData((previous) =>
        previous
          ? {
              ...previous,
              effective: page.effective ?? [],
              effectiveOffset: 0,
              effectiveLimit: OVERVIEW_EFFECTIVE_PAGE,
              effectiveCount: page.effectiveCount ?? page.effective?.length ?? 0,
              effectiveTotal: page.effectiveTotal ?? page.effectiveCount ?? 0,
            }
          : page,
      );
    } catch (reason) {
      if (!controller.signal.aborted && pageActive.current === controller) {
        setError(errorText(reason));
      }
    } finally {
      if (pageActive.current === controller) {
        pageActive.current = null;
        pageBusyRef.current = false;
        setPageBusy(false);
      }
    }
  }, [scope]);
  /** Append the next effective-view slice beyond the server's per-request cap. */
  const loadMoreEffective = useCallback(async () => {
    if (pageBusyRef.current) return;
    pageActive.current?.abort();
    const controller = new AbortController();
    pageActive.current = controller;
    pageBusyRef.current = true;
    setPageBusy(true);
    setError("");
    try {
      const current = Array.isArray(data?.effective) ? data.effective.length : 0;
      const page = await request<OverviewData>(
        `api/dsh-env/overview?scope=${encodeURIComponent(scope)}` +
          `&entriesLimit=0&effective=1&effectiveOffset=${current}` +
          `&effectiveLimit=${OVERVIEW_EFFECTIVE_PAGE}`,
        { signal: controller.signal },
      );
      if (controller.signal.aborted || pageActive.current !== controller) return;
      loadedScope.current = scope;
      setData((previous) => {
        if (!previous) return page;
        const seen = new Set((previous.effective ?? []).map((row) => row.key));
        const effective = [...(previous.effective ?? [])];
        for (const row of page.effective ?? []) {
          if (!seen.has(row.key)) {
            seen.add(row.key);
            effective.push(row);
          }
        }
        return {
          ...previous,
          effective,
          effectiveOffset: previous.effectiveOffset ?? 0,
          effectiveLimit:
            (previous.effectiveLimit ?? OVERVIEW_EFFECTIVE_PAGE) + OVERVIEW_EFFECTIVE_PAGE,
          effectiveCount:
            page.effectiveCount ?? Math.max(previous.effectiveCount ?? 0, effective.length),
          effectiveTotal: page.effectiveTotal ?? page.effectiveCount ?? previous.effectiveTotal,
        };
      });
    } catch (reason) {
      if (!controller.signal.aborted && pageActive.current === controller) {
        setError(errorText(reason));
      }
    } finally {
      if (pageActive.current === controller) {
        pageActive.current = null;
        pageBusyRef.current = false;
        setPageBusy(false);
      }
    }
  }, [scope, data?.effective?.length]);
  useEffect(() => {
    reload();
    return () => {
      sequence.current += 1;
      active.current?.abort();
      pageActive.current?.abort();
      pageActive.current = null;
      pageBusyRef.current = false;
    };
  }, [reload]);
  useEffect(() => {
    if (!ui.subscribeChanges) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = ui.subscribeChanges(() => {
      if (timer) clearTimeout(timer);
      // A sibling panel may write several fields in a row; collapse the wakeups
      // into one read so the cache is not thrashed.
      timer = setTimeout(() => reload(), 200);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [reload]);
  return {
    data,
    loading,
    detailLoading,
    pageBusy,
    error,
    setError,
    reload,
    loadMoreEntries,
    loadEffective,
    loadMoreEffective,
  };
}
