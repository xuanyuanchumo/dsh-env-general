import type {
  DiagnosticView,
  EffectiveEntryView,
  EnvEntryView,
  RuntimeView,
  ScopeView,
} from "./contracts.js";
import type { ClientParts, ConfigConflictFieldView, ModalState, PanelModel, Ui } from "./types.js";
import { conflictFields, errorText } from "./types.js";
import {
  useAudit,
  useOsStatus,
  useOverview,
  useToast,
  useUpdateReport,
  useVariableFilters,
} from "./hooks.js";
import { useUiPrefs } from "./ui-prefs.js";
import { renderAppShell } from "./app-shell.js";
import { createAppActions } from "./app-actions.js";
import { createPageNavigation } from "./app-pages.js";
import { renderScopeChips } from "./app-scope.js";
import { createRuntimeUpdateView } from "./app-update.js";

export function createApp(ui: Ui, parts: ClientParts) {
  const {
    React,
    h,
    useState,
    useEffect,
    callTool,
    scopeLabelOf,
    downloadText,
    t,
    getLocale,
    toggleLocale,
  } = ui;
  function App() {
    const [scope, setScope] = useState("project");
    const [tab, setTab] = useState("overview");
    const [locale, setLocaleState] = useState(getLocale());
    useEffect(() => {
      if (!ui.subscribeLocale) return;
      return ui.subscribeLocale(() => setLocaleState(getLocale()));
    }, []);
    const [modal, setModal] = useState<ModalState | null>(null);
    const [runtimeFilter, setRuntimeFilter] = useState("");
    const [auditScoped, setAuditScoped] = useState(false);
    const [auditOp, setAuditOp] = useState("all");
    const {
      prefs: uiPrefs,
      setOverviewPrefs,
      setRuntimePrefs,
      resetOverviewPrefs,
      resetRuntimePrefs,
    } = useUiPrefs(ui);
    /** Bumped whenever a write settles so lazily loaded tabs re-read their own data. */
    const [refreshToken, setRefreshToken] = useState(0);
    const { toast, notify } = useToast(ui);
    const {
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
    } = useOverview(ui, scope);
    const {
      data: osStatus,
      error: osStatusError,
      exhausted: osStatusExhausted,
      reloadOsStatus,
    } = useOsStatus(ui, scope, refreshToken);
    const { audit, auditBusy, loadAudit } = useAudit(
      ui,
      scope,
      tab,
      auditScoped,
      auditOp,
      setError,
    );
    const { updateReport, setUpdateReport, updateBusy, runUpdateCheck } = useUpdateReport(
      ui,
      notify,
      setError,
    );
    const [conflict, setConflict] = useState<ConfigConflictFieldView[] | null>(null);
    const [conflictChoices, setConflictChoices] = useState<Record<string, "mine" | "disk">>({});
    const [conflictBusy, setConflictBusy] = useState(false);
    const scrollRef = React.useRef<HTMLDivElement | null>(null);

    useEffect(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    }, [tab, scope]);

    useEffect(() => {
      if (!ui.subscribeConfigConflict) return;
      return ui.subscribeConfigConflict((fields, reason) => {
        setConflict(fields);
        setConflictChoices(Object.fromEntries(fields.map((field) => [field.path, "mine"])));
        setError(errorText(reason));
        // The resolver is global; close the triggering modal so the field
        // choices are reachable without hunting behind an overlay.
        setModal(null);
      });
    }, []);

    const scopes: ScopeView[] = data?.scopes || [];
    const entries: EnvEntryView[] = data?.entries || [];
    const busy = loading || detailLoading;
    const effectiveEntries: EffectiveEntryView[] = Array.isArray(data?.effective)
      ? data.effective
      : [];
    const {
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
    } = useVariableFilters(ui, entries, effectiveEntries);
    const diagnostics = data?.diagnostics || [];
    const errors = diagnostics.filter((row: DiagnosticView) => row.severity === "error").length;
    const warnings = diagnostics.filter((row: DiagnosticView) => row.severity === "warning").length;
    const runtimeRows: RuntimeView[] = data?.runtimes || [];
    const selectedRuntimes = runtimeRows.filter((row: RuntimeView) => row.selected !== false);
    const installedCount = selectedRuntimes.reduce(
      (total: number, row: RuntimeView) => total + (row.installed ? row.installed.length : 0),
      0,
    );
    const scopeLabel = scopeLabelOf(scope);

    const scopeRow: ScopeView | undefined = (data?.scopes || []).find(
      (row: ScopeView) => row.id === scope,
    );
    const scopeReadOnly = scopeRow ? scopeRow.readOnly === true : scope === "sys";

    const planDone = (message: string) => {
      setModal(null);
      setUpdateReport(null);
      setError("");
      // Writes can rotate or remove secrets; revealed plaintext is now stale.
      setRevealed({});
      notify(message);
      reload();
      // The OS tab keeps its own snapshot; bump the token so an applied import
      // or registry sync is re-read instead of leaving yesterday's table.
      setRefreshToken((value) => value + 1);
      if (tab === "audit") loadAudit(auditScoped);
    };

    const refreshAll = () => {
      setError("");
      setRevealed({});
      void reload();
      setRefreshToken((value) => value + 1);
    };

    const clearConflict = () => {
      setConflict(null);
      setConflictChoices({});
    };

    /** POST one resolver decision; both actions persist/discard under the doc lock. */
    const applyConflictAction = async (body: Record<string, unknown>, message: string) => {
      setConflictBusy(true);
      try {
        await ui.request("/api/dsh-env/conflict", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        clearConflict();
        setError("");
        notify(message);
        refreshAll();
      } catch (reason) {
        const fields = conflictFields(reason);
        if (fields.length > 0) {
          setConflict(fields);
          setConflictChoices((current) =>
            Object.fromEntries(fields.map((field) => [field.path, current[field.path] ?? "mine"])),
          );
        }
        setError(errorText(reason));
      } finally {
        setConflictBusy(false);
      }
    };

    const resolveConflict = () =>
      applyConflictAction(
        { action: "resolve", choices: conflictChoices },
        t("app.conflictResolved"),
      );
    const discardConflict = () =>
      applyConflictAction({ action: "discard" }, t("app.conflictDiscarded"));

    const copyText = async (text: string, message: string) => {
      try {
        await navigator.clipboard.writeText(text);
        notify(message);
      } catch {
        notify(t("feedback.copyFailed"), "error");
      }
    };

    const {
      openPlan,
      openScope,
      switchToUserScope,
      openAdd,
      openEdit,
      openImport,
      openExport,
      openOverride,
      openMask,
      copyValue,
      openDelete,
      openVault,
      openSources,
      openVersions,
      openProject,
      openInstall,
      openUse,
      openLock,
      openRollback,
      openFix,
      downloadAudit,
      downloadAuditCsv,
      reveal,
      hideRevealed,
    } = createAppActions({
      scope,
      tab,
      variableMode,
      scopeLabel,
      auditScoped,
      revealed,
      runtimeRows,
      data,
      setScope,
      setTab,
      setVariableMode,
      setFilter,
      setKindFilter,
      setError,
      setRevealed,
      setModal,
      callTool,
      downloadText,
      notify,
      planDone,
    });

    const scopeChips = renderScopeChips(ui, {
      scopes,
      scope,
      setScope,
      setError,
      setRevealed,
      setFilter,
      setKindFilter,
    });

    const { updateCounts, updateTime, updateBadge } = createRuntimeUpdateView(ui, {
      updateReport,
      scope,
      callTool,
      planDone,
      setModal,
      openUse,
      openVersions,
    });
    const runtimeQuery = runtimeFilter.trim().toLowerCase();
    const visibleRuntimes = (data?.runtimes || []).filter(
      (row: RuntimeView) =>
        !runtimeQuery ||
        `${row.id} ${row.displayName || ""} ${row.adapter || ""}`
          .toLowerCase()
          .includes(runtimeQuery),
    );

    const model: PanelModel = {
      data,
      osStatus,
      osStatusError,
      osStatusExhausted,
      reloadOsStatus,
      detailLoading,
      pageBusy,
      loadMoreEntries,
      loadEffective,
      loadMoreEffective,
      scopes,
      entries,
      effectiveEntries,
      filtered,
      filteredEffective,
      diagnostics,
      runtimeRows,
      selectedRuntimes,
      scopeRow,
      scopeLabel,
      scope,
      scopeReadOnly,
      tab,
      audit,
      updateReport,
      auditScoped,
      auditOp,
      auditBusy,
      updateBusy,
      filter,
      kindFilter,
      runtimeFilter,
      runtimeQuery,
      variableMode,
      revealed,
      visibleRuntimes,
      installedCount,
      errors,
      warnings,
      updateTime,
      updateCounts,
      overviewPrefs: uiPrefs.overview,
      runtimePrefs: uiPrefs.runtimes,
      setOverviewPrefs,
      setRuntimePrefs,
      resetOverviewPrefs,
      resetRuntimePrefs,
      setModal,
      setScope,
      setTab,
      setFilter,
      setKindFilter,
      setRuntimeFilter,
      setVariableMode,
      setAuditScoped,
      setAuditOp,
      load: reload,
      loadAudit,
      runUpdateCheck,
      openVersions,
      openProject,
      openScope,
      openImport,
      openExport,
      openAdd,
      openSources,
      openEdit,
      openVault,
      openDelete,
      openOverride,
      openMask,
      openFix,
      openInstall,
      openLock,
      openUse,
      openRollback,
      openPlan,
      planDone,
      reveal,
      hideRevealed,
      copyValue,
      updateBadge,
      downloadAudit,
      downloadAuditCsv,
      callTool,
      notify,
      refreshToken,
    };

    const { renderPage, tabs, onTabKeyDown } = createPageNavigation(ui, parts, {
      tab,
      model,
      scope,
      scopeReadOnly,
      notify,
      refreshToken,
      setUpdateReport,
      reload,
      callTool,
      setVariableMode,
      setTab,
    });

    return renderAppShell(
      {
        ui,
        parts,
        locale,
        data,
        loading,
        detailLoading,
        busy,
        tab,
        tabs,
        onTabKeyDown,
        setTab,
        setModal,
        setLocaleState,
        toggleLocale,
        refreshAll,
        error,
        conflict,
        conflictChoices,
        conflictBusy,
        setConflictChoices,
        discardConflict,
        resolveConflict,
        copyText,
        reload,
        notify,
        switchToUserScope,
        scopeChips,
        renderPage,
        planDone,
        openPlan,
        setUpdateReport,
        scope,
        modal,
        scrollRef,
        toast,
      },
      h,
    );
  }

  class AppBoundary extends React.Component<
    { children: React.ReactNode },
    { message: string | null }
  > {
    override state: { message: string | null } = { message: null };
    override componentDidCatch(error: Error) {
      this.setState({ message: error.message || String(error) });
    }
    override render() {
      if (this.state.message) {
        return h(
          "div",
          { className: "dsh-env-banner" },
          t("app.renderFailed", { message: this.state.message }),
          h(
            "button",
            {
              className: "dsh-env-btn ghost",
              type: "button",
              onClick: () => this.setState({ message: null }),
            },
            t("common.retry"),
          ),
        );
      }
      return this.props.children;
    }
  }

  function Root() {
    return h(AppBoundary, null, h(App));
  }
  return Root;
}
