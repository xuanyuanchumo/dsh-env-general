import type {
  AuditData,
  EffectiveEntryView,
  EnvEntryView,
  OverviewData,
  UpdateReportView,
} from "./contracts.js";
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

export function useOverview(ui: Ui, scope: string) {
  const { React, useState, useEffect, useCallback, request } = ui;
  const sequence = React.useRef(0);
  const active = React.useRef<AbortController | null>(null);
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    const id = ++sequence.current;
    active.current?.abort();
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
      setData(summary);
      setLoading(false);
      setDetailLoading(true);
      const full = await request<OverviewData>(
        `api/dsh-env/overview?scope=${encodeURIComponent(scope)}`,
        { signal: controller.signal },
      );
      if (id !== sequence.current) return;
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
  useEffect(() => {
    reload();
    return () => {
      sequence.current += 1;
      active.current?.abort();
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
  return { data, loading, detailLoading, error, setError, reload };
}

export function useAudit(
  ui: Ui,
  scope: string,
  tab: string,
  auditScoped: boolean,
  onError: (message: string) => void,
) {
  const { React, useState, useEffect, useCallback, callTool } = ui;
  const sequence = React.useRef(0);
  const active = React.useRef<AbortController | null>(null);
  const [audit, setAudit] = useState<AuditData | null>(null);
  const [auditBusy, setAuditBusy] = useState(false);
  const loadAudit = useCallback(
    async (scoped: boolean) => {
      const id = ++sequence.current;
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      setAuditBusy(true);
      try {
        const next = await callTool<AuditData>(
          "env_journal",
          scoped ? { scope, limit: 100 } : { limit: 100 },
          { signal: controller.signal },
        );
        if (id === sequence.current) setAudit(next);
      } catch (reason) {
        if (!controller.signal.aborted && id === sequence.current) onError(errorText(reason));
      } finally {
        if (active.current === controller) active.current = null;
        if (id === sequence.current) setAuditBusy(false);
      }
    },
    [scope, callTool, onError],
  );
  useEffect(() => {
    if (tab === "audit") loadAudit(auditScoped);
    return () => {
      sequence.current += 1;
      active.current?.abort();
    };
  }, [tab, auditScoped, loadAudit]);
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
