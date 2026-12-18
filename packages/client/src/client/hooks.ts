import type {
  AuditData,
  EffectiveEntryView,
  EnvEntryView,
  OsStatusData,
  OverviewData,
  UpdateReportView,
} from "./contracts.js";
import { osScanPending } from "./os-model.js";
import type { ToastState, Ui } from "./types.js";
import { errorText } from "./types.js";

export function useToast(ui: Ui) {
  const { React, useState, useCallback } = ui;
  const [toast, setToast] = useState<ToastState | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const notify = useCallback((text: string, kind?: "ok" | "error") => {
    setToast({ text, kind: kind || "ok" });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 3200);
  }, []);
  ui.useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return { toast, notify };
}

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

/**
 * Append an older audit page to the records already loaded.
 *
 * Pages are newest-first. New records can arrive between requests, so a row
 * may appear on two adjacent pages; sequence numbers are stable and make a
 * cheap dedupe key.
 */
export function mergeAuditPages(previous: AuditData | null, next: AuditData): AuditData {
  if (!previous) return next;
  const seen = new Set((previous.records ?? []).map((row) => row.seq));
  const records = [...(previous.records ?? [])];
  for (const row of next.records ?? []) {
    if (!seen.has(row.seq)) {
      seen.add(row.seq);
      records.push(row);
    }
  }
  return { ...next, records, total: next.total ?? previous.total };
}

/**
 * Read every page of the audit trail for an explicit download.
 *
 * The tool caps one response at 500 rows, so walking `offset` is the only way
 * to get a complete file. Rows may shift between pages when a write lands
 * concurrently; sequence numbers dedupe overlaps. The page guard keeps a
 * retention race from looping forever.
 */
export async function fetchAuditTrail(
  call: (name: string, args: Record<string, unknown>) => Promise<AuditData>,
  base: Record<string, unknown>,
  pageSize = 500,
): Promise<AuditData> {
  const first = await call("env_journal", { ...base, limit: pageSize });
  const records = [...(first.records ?? [])];
  const seen = new Set(records.map((row) => row.seq));
  let offset = records.length;
  let total = first.total ?? records.length;
  for (let page = 0; offset < total && page < 200; page += 1) {
    const next = await call("env_journal", { ...base, limit: pageSize, offset });
    const rows = next.records ?? [];
    if (!rows.length) break;
    offset += rows.length;
    total = next.total ?? total;
    for (const row of rows) {
      if (!seen.has(row.seq)) {
        seen.add(row.seq);
        records.push(row);
      }
    }
  }
  return { ...first, records, total };
}

export function useAudit(
  ui: Ui,
  scope: string,
  tab: string,
  auditScoped: boolean,
  auditOp: string,
  onError: (message: string) => void,
) {
  const { React, useState, useEffect, useCallback, callTool } = ui;
  const sequence = React.useRef(0);
  const active = React.useRef<AbortController | null>(null);
  const lastQuery = React.useRef("");
  const [audit, setAudit] = useState<AuditData | null>(null);
  const [auditBusy, setAuditBusy] = useState(false);
  const loadAudit = useCallback(
    async (scoped: boolean, offset = 0, op = auditOp) => {
      const queryKey = `${scoped ? scope : "*"}:${op || "all"}`;
      if (offset === 0 && lastQuery.current !== queryKey) {
        lastQuery.current = queryKey;
        setAudit(null);
      }
      const id = ++sequence.current;
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      setAuditBusy(true);
      try {
        const args: Record<string, unknown> = { limit: 500 };
        if (scoped) args.scope = scope;
        if (op && op !== "all") args.op = op;
        if (offset > 0) args.offset = offset;
        const next = await callTool<AuditData>("env_journal", args, {
          signal: controller.signal,
        });
        if (id === sequence.current) {
          setAudit((previous) => (offset > 0 ? mergeAuditPages(previous, next) : next));
        }
      } catch (reason) {
        if (!controller.signal.aborted && id === sequence.current) onError(errorText(reason));
      } finally {
        if (active.current === controller) active.current = null;
        if (id === sequence.current) setAuditBusy(false);
      }
    },
    [scope, auditOp, callTool, onError],
  );
  useEffect(() => {
    if (tab === "audit") void loadAudit(auditScoped);
    return () => {
      sequence.current += 1;
      active.current?.abort();
    };
  }, [tab, auditScoped, auditOp, loadAudit]);
  return { audit, auditBusy, loadAudit };
}

export function useUpdateReport(
  ui: Ui,
  notify: (text: string, kind?: "ok" | "error") => void,
  onError: (message: string) => void,
) {
  const { React, useState, callTool } = ui;
  const inFlight = React.useRef(false);
  const active = React.useRef<AbortController | null>(null);
  const [updateReport, setUpdateReport] = useState<UpdateReportView | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  React.useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );
  const runUpdateCheck = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    const controller = new AbortController();
    active.current = controller;
    setUpdateBusy(true);
    try {
      const report = await callTool<UpdateReportView>(
        "runtime_check_updates",
        {},
        { signal: controller.signal },
      );
      setUpdateReport(report);
      const rows = report.runtimes || [];
      const count = (status: string) => rows.filter((row) => row.status === status).length;
      notify(
        `检查完成：${count("update")} 个可更新，${count("available")} 个可安装，${count("current")} 个已最新` +
          (count("unavailable") ? `，${count("unavailable")} 个失败` : ""),
      );
    } catch (reason) {
      if (!controller.signal.aborted) onError(errorText(reason));
    } finally {
      if (active.current === controller) active.current = null;
      inFlight.current = false;
      setUpdateBusy(false);
    }
  };
  return { updateReport, setUpdateReport, updateBusy, runUpdateCheck };
}

export function useVariableFilters(
  ui: Ui,
  entries: EnvEntryView[],
  effectiveEntries: EffectiveEntryView[],
) {
  const { React, useState, useMemo } = ui;
  const [filter, setFilter] = useState("");
  const [kindFilter, setKindFilter] = useState("all");
  const [variableMode, setVariableMode] = useState("owned");
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  // The input stays responsive while a large project list filters in a
  // concurrent, lower-priority render. React falls back to the live value when
  // the list is small or the browser is idle.
  const deferredFilter = React.useDeferredValue(filter);
  const filtered = useMemo(() => {
    const query = deferredFilter.trim().toLowerCase();
    return entries.filter(
      (entry: EnvEntryView) =>
        (kindFilter === "all" ||
          (kindFilter === "secret"
            ? entry.kind === "secret"
            : kindFilter === "path"
              ? entry.kind === "path"
              : kindFilter === "ref"
                ? entry.kind === "ref"
                : entry.strategy === "mask")) &&
        (!query || entry.key.toLowerCase().includes(query)),
    );
  }, [entries, deferredFilter, kindFilter]);
  const filteredEffective = useMemo(() => {
    const query = deferredFilter.trim().toLowerCase();
    return effectiveEntries.filter(
      (entry: EnvEntryView) =>
        (kindFilter === "all" ||
          (kindFilter === "secret"
            ? entry.kind === "secret"
            : kindFilter === "path"
              ? entry.kind === "path"
              : kindFilter === "ref"
                ? entry.kind === "ref"
                : entry.kind === "string")) &&
        (!query ||
          entry.key.toLowerCase().includes(query) ||
          (entry.sources || []).join(" ").toLowerCase().includes(query)),
    );
  }, [effectiveEntries, deferredFilter, kindFilter]);
  return {
    filter,
    setFilter,
    kindFilter,
    setKindFilter,
    variableMode,
    setVariableMode,
    revealed,
    setRevealed,
    filtered,
    filteredEffective,
  };
}
