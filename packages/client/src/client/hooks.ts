// R43: hook registry composed from cohesive domain hook modules.
import type { EffectiveEntryView, EnvEntryView } from "./contracts.js";
import type { ToastState, Ui } from "./types.js";

export { OVERVIEW_EFFECTIVE_PAGE, OVERVIEW_ENTRY_PAGE, useOverview } from "./hooks-overview.js";
export { useOsStatus } from "./hooks-os.js";
export { fetchAuditTrail, mergeAuditPages, useAudit, useUpdateReport } from "./hooks-audit.js";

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
