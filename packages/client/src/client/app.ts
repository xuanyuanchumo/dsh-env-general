import type {
  AuditData,
  DiagnosticView,
  EffectiveEntryView,
  EnvEntryView,
  InstallResultView,
  PlanView,
  RuntimeView,
  ScopeView,
  SnapshotView,
  UpdateCheckView,
} from "./contracts.js";
import type {
  AnyRecord,
  ClientParts,
  ConfigConflictFieldView,
  ModalState,
  PanelModel,
  Ui,
} from "./types.js";
import { conflictFields, errorText, isConfigConflict } from "./types.js";
import { REPO_URL } from "./feedback.js";
import {
  fetchAuditTrail,
  useAudit,
  useOsStatus,
  useOverview,
  useToast,
  useUpdateReport,
  useVariableFilters,
} from "./hooks.js";
import { useUiPrefs } from "./ui-prefs.js";
import { buildAuditCsv } from "./audit-csv.js";

export function createApp(ui: Ui, parts: ClientParts) {
  const {
    React,
    h,
    useState,
    useEffect,
    callTool,
    scopeLabelOf,
    downloadText,
    icon,
    ACCENT,
    t,
    getLocale,
    toggleLocale,
  } = ui;
  const {
    EditModal,
    PlanModal,
    ConfirmModal,
    Toast,
    SourcesModal,
    ImportModal,
    ExportModal,
    VersionsModal,
    RuntimeSelectModal,
    RuntimeAddModal,
    RuntimeRootModal,
    RuntimeSourcesModal,
    RuntimeImportModal,
    RuntimeLockfileModal,
    ProjectModal,
    ProjectActivateModal,
    FeedbackModal,
    PathPanel,
    InstallModal,
    UseModal,
    LockModal,
    MachineModeBar,
    OverviewPage,
    VariablesPage,
    RuntimePage,
    SnapshotsPage,
    DiagnosticsPage,
    AuditPage,
    TerminalPage,
  } = parts;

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

    const openPlan = (plan: PlanView, title: string) =>
      setModal({ kind: "plan", plan, title, scope });
    const openScope = (value: string) => {
      setScope(value);
      setTab("variables");
      // The overview action means "show this scope's own variables", not
      // whichever sub-view (effective/system) was open before.
      setVariableMode("owned");
      setFilter("");
      setError("");
      setRevealed({});
      setKindFilter("all");
    };
    /** No-admin path: stay on the current tab and target the current-user scope. */
    const switchToUserScope = () => {
      setScope("user");
      if (tab === "variables" && variableMode === "system") {
        setVariableMode("owned");
        setFilter("");
        setKindFilter("all");
      }
      setError("");
    };
    const openAdd = () => setModal({ kind: "edit", scope });
    const openEdit = (entry: EnvEntryView) => setModal({ kind: "edit", scope, initial: entry });
    const openImport = () => setModal({ kind: "import", scope });
    const openExport = () => setModal({ kind: "export", scope });
    const openOverride = (entry: EnvEntryView) =>
      setModal({
        kind: "edit",
        scope,
        title: `覆盖 ${entry.key}`,
        initial: {
          key: entry.key,
          value: entry.masked ? "" : entry.value,
          kind: entry.kind,
          masked: entry.masked === true,
          inherited: true,
        },
      });
    const openMask = (entry: EnvEntryView) =>
      setModal({
        kind: "confirm",
        title: `屏蔽 ${entry.key}`,
        message: `将在 ${scope} 写入 mask(${entry.key})，使下层同名变量（来自 ${(entry.sources || []).join("、") || "较低作用域"}）不再生效。更上层仍可重新定义。`,
        confirmLabel: "生成屏蔽计划",
        onConfirm: async () => {
          const plan = await callTool("env_set", {
            scope,
            key: entry.key,
            value: "",
            strategy: "mask",
            dryRun: true,
          });
          setModal({ kind: "plan", plan, title: `屏蔽 ${entry.key}`, scope });
        },
      });
    const copyValue = async (entry: EnvEntryView) => {
      const value =
        revealed[entry.key] !== undefined
          ? revealed[entry.key]
          : entry.masked || entry.secret || entry.kind === "ref"
            ? ""
            : String(entry.value ?? "");
      if (!value) {
        notify(
          entry.masked || entry.secret || entry.kind === "ref"
            ? "密钥或 Vault 引用需要先点击「显示」才能复制"
            : "该变量的值为空",
          "error",
        );
        return;
      }
      try {
        await navigator.clipboard.writeText(value);
        notify(`已复制 ${entry.key}`);
      } catch {
        notify("当前浏览器不允许写入剪贴板", "error");
      }
    };
    const openDelete = (entry: EnvEntryView) =>
      setModal({
        kind: "confirm",
        title: `删除 ${entry.key}`,
        message: `将从 ${scope} 删除 ${entry.key}，先生成计划再确认应用。`,
        confirmLabel: "生成删除计划",
        danger: true,
        onConfirm: async () => {
          const plan = await callTool("env_unset", {
            scope,
            keys: [entry.key],
            dryRun: true,
          });
          setModal({ kind: "plan", plan, title: `删除 ${entry.key}`, scope });
        },
      });
    const openVault = (entry: EnvEntryView) =>
      setModal({
        kind: "confirm",
        title: `转入 Vault · ${entry.key}`,
        message: `将 ${entry.key} 的明文存入宿主凭据库，并在 ${scope} 原位替换为引用。插件状态、审计与快照之后只保留 refId。`,
        confirmLabel: "存入并替换",
        onConfirm: async () => {
          const result = await callTool("env_vault_import", { scope, key: entry.key });
          planDone(`已存入 Vault：${result.ref || entry.key}`);
        },
      });
    const openSources = (keyName: string) => setModal({ kind: "sources", scope, keyName });
    const runtimeRow = (runtimeId: string) =>
      (data?.runtimes || []).find((row: RuntimeView) => row.id === runtimeId);
    const openVersions = (runtimeId: string, focusVersion?: string) =>
      setModal({
        kind: "versions",
        runtimeId,
        locked: runtimeRow(runtimeId)?.locked,
        focusVersion,
      });
    const openProject = () => setModal({ kind: "project" });
    const openInstall = (runtimeId: string) =>
      setModal({
        kind: "install",
        runtimeId,
        scope,
        row: runtimeRows.find((row) => row.id === runtimeId),
      });
    const openUse = (row: RuntimeView, initial?: string) =>
      setModal({
        kind: "use",
        runtimeId: row.id,
        versions: row.installed || [],
        locked: row.locked,
        scope,
        scopeLabel,
        initial,
        active: row.scopeVersion || row.active,
        envKey: row.envKey,
        defaultEnvKey: row.defaultEnvKey,
        envKeyOverride: row.envKeyOverride,
        builtinVersions: row.adapter !== "native" ? row.nativeInstalled || [] : [],
        root: row.root,
      });
    const openLock = (row: RuntimeView) =>
      setModal({
        kind: "lock",
        runtimeId: row.id,
        versions: row.installed || [],
        locked: row.locked,
      });
    const openRollback = (snapshot: SnapshotView) =>
      setModal({
        kind: "confirm",
        title: "回滚快照",
        message: `将 ${snapshot.scope} 回滚到 revision ${snapshot.revision}（${snapshot.keys} 个键）。该操作会生成新的 revision。`,
        confirmLabel: "回滚",
        danger: true,
        onConfirm: async () => {
          await callTool("env_rollback", { snapshotRef: snapshot.ref });
          planDone("已回滚到快照");
        },
      });
    const openFix = async () => {
      try {
        const result = await callTool("env_diagnose", { scope, fix: true });
        if (result.plan?.planId) {
          setModal({ kind: "plan", plan: result.plan, title: "一键修复", scope });
        } else {
          notify((result.plan?.actions || []).join("；") || "当前作用域没有可自动修复的问题");
        }
      } catch (reason) {
        setError(errorText(reason));
      }
    };
    const fetchAllAudit = (op = "all") =>
      fetchAuditTrail((name, args) => callTool<AuditData>(name, args), {
        ...(auditScoped ? { scope } : {}),
        ...(op && op !== "all" ? { op } : {}),
      });
    const auditSuffix = (op: string) =>
      `${auditScoped ? scope.replace(/[^a-z0-9_-]/gi, "_") : "all"}${
        op && op !== "all" ? `-${op}` : ""
      }`;
    const downloadAudit = async (op = "all") => {
      try {
        const full = await fetchAllAudit(op);
        const payload = {
          exportedAt: new Date().toISOString(),
          scope: auditScoped ? scope : "all",
          op: op || "all",
          summary: full.summary,
          records: full.records ?? [],
        };
        downloadText(
          `dsh-env-audit-${auditSuffix(op)}-${Date.now()}.json`,
          JSON.stringify(payload, null, 2),
        );
        notify(`已下载 ${payload.records.length} 条审计记录`);
      } catch (reason) {
        setError(errorText(reason));
      }
    };
    const downloadAuditCsv = async (op = "all") => {
      try {
        const full = await fetchAllAudit(op);
        const rows = full.records ?? [];
        downloadText(
          `dsh-env-audit-${auditSuffix(op)}-${Date.now()}.csv`,
          buildAuditCsv(rows as unknown as AnyRecord[]),
        );
        notify(`已下载 ${rows.length} 条审计记录（CSV）`);
      } catch (reason) {
        setError(errorText(reason));
      }
    };
    const reveal = (entry: EnvEntryView) =>
      setModal({
        kind: "confirm",
        title: "显示密钥",
        message: `将在本次会话中显示 ${entry.key} 的明文。请确认当前屏幕环境可信。`,
        confirmLabel: "显示",
        onConfirm: async () => {
          const value = await callTool("env_get", {
            scope,
            key: entry.key,
            reveal: true,
            confirmReveal: true,
          });
          setRevealed((previous: Record<string, string>) => ({
            ...previous,
            [entry.key]: value.value,
          }));
          setModal(null);
        },
      });
    const hideRevealed = (key: string) =>
      setRevealed((previous: Record<string, string>) => {
        const next = { ...previous };
        delete next[key];
        return next;
      });

    const scopeChips = h(
      "div",
      { className: "dsh-env-scopebar" },
      scopes.map((row: ScopeView) =>
        h(
          "button",
          {
            key: row.id,
            className: "dsh-env-scope" + (row.id === scope ? " active" : ""),
            "aria-pressed": row.id === scope,
            onClick: () => {
              setScope(row.id);
              setError("");
              setRevealed({});
              setFilter("");
              setKindFilter("all");
            },
            title: row.readOnly ? "只读作用域" : row.id,
          },
          scopeLabelOf(row.id),
          h("span", { className: "dsh-env-count" }, String(row.count ?? 0)),
        ),
      ),
    );

    const updateRows = updateReport?.runtimes || [];
    const updateCounts = {
      update: updateRows.filter((row: UpdateCheckView) => row.status === "update").length,
      available: updateRows.filter((row: UpdateCheckView) => row.status === "available").length,
      current: updateRows.filter((row: UpdateCheckView) => row.status === "current").length,
      unavailable: updateRows.filter((row: UpdateCheckView) => row.status === "unavailable").length,
    };
    const updateFor = (id: string) =>
      updateRows.find((row: UpdateCheckView) => row.runtimeId === id);
    const openUpdate = (row: RuntimeView, update: UpdateCheckView, target: string) =>
      setModal({
        kind: "confirm",
        title: `更新 ${row.displayName || row.id}`,
        message: `将安装 ${target}（已安装则直接切换），并把 ${scope} 切换到该版本。当前 ${update.current || "-"} 会保留，可随时切回；写入后仍按版本探测校验，失败自动回滚。`,
        confirmLabel: "更新并切换",
        onConfirm: async () => {
          const result = (await callTool("runtime_update", {
            runtimeId: row.id,
            scope,
            dryRun: false,
          })) as { status?: string; target?: string };
          planDone(
            result.status === "updated"
              ? `已更新 ${row.id} 到 ${result.target || target}`
              : `未更新 ${row.id}：${result.status || "unknown"}`,
          );
        },
      });
    const updateBadge = (row: RuntimeView) => {
      const update = updateFor(row.id);
      if (!update) return null;
      const style = { border: "0", cursor: "pointer" };
      if (update.status === "update") {
        const sameMajor =
          update.latestSameMajor && update.latestSameMajor !== update.current
            ? update.latestSameMajor
            : undefined;
        return h(
          "button",
          {
            className: "dsh-env-badge warn",
            style,
            title: sameMajor
              ? `${update.current || "未安装"} → ${sameMajor}（同主版本；点击更新并切换）`
              : `${update.current || "未安装"} → ${update.nextMajor || update.latest || "?"}（跨主版本；点击查看）`,
            onClick: () =>
              sameMajor
                ? openUpdate(row, update, sameMajor)
                : update.latestInstalled
                  ? openUse(row, update.latest)
                  : openVersions(row.id, update.latest),
          },
          sameMajor ? `可更新 ${sameMajor}` : `可升级 ${update.nextMajor || update.latest || ""}`,
        );
      }
      if (update.status === "available") {
        return h(
          "button",
          {
            className: "dsh-env-badge path",
            style,
            title: "尚未安装任何版本，点击查看可安装版本",
            onClick: () => openVersions(row.id, update.latest),
          },
          `可安装 ${update.latest || ""}`,
        );
      }
      if (update.status === "unavailable") {
        return h(
          "button",
          {
            className: "dsh-env-badge error",
            style,
            title: `${update.warning || "版本索引不可用"}（点击检查版本源）`,
            onClick: () => setModal({ kind: "version-sources", runtimeId: row.id }),
          },
          "检查失败",
        );
      }
      return null;
    };
    const updateTime = updateReport?.checkedAt
      ? new Date(updateReport.checkedAt).toLocaleTimeString("zh-CN", { hour12: false })
      : "";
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

    const renderPage = () => {
      switch (tab) {
        case "overview":
          return h(OverviewPage, model);
        case "variables":
          return h(VariablesPage, model);
        case "runtimes":
          return h(RuntimePage, model);
        case "paths":
          return h(PathPanel, {
            scope,
            scopeReadOnly,
            notify,
            refreshToken,
            onChanged: () => {
              setUpdateReport(null);
              void reload();
            },
          });
        case "terminal":
          return h(TerminalPage, {
            refreshToken,
            notify,
            callTool,
            onOpenSystemValues: () => {
              setVariableMode("system");
              setTab("variables");
            },
          });
        case "snapshots":
          return h(SnapshotsPage, model);
        case "diagnostics":
          return h(DiagnosticsPage, model);
        case "audit":
          return h(AuditPage, model);
        default:
          return null;
      }
    };

    const tabs: Array<[string, string]> = [
      ["overview", t("app.tab.overview")],
      ["variables", t("app.tab.variables")],
      ["runtimes", t("app.tab.runtimes")],
      ["paths", t("app.tab.paths")],
      ["terminal", t("app.tab.terminal")],
      ["snapshots", t("app.tab.snapshots")],
      ["diagnostics", t("app.tab.diagnostics")],
      ["audit", t("app.tab.audit")],
    ];
    const onTabKeyDown = (event: AnyRecord) => {
      if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const currentIndex = tabs.findIndex(([id]) => id === tab);
      let nextIndex = currentIndex < 0 ? 0 : currentIndex;
      if (event.key === "ArrowRight") nextIndex = (nextIndex + 1) % tabs.length;
      else if (event.key === "ArrowLeft") nextIndex = (nextIndex - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") nextIndex = 0;
      else if (event.key === "End") nextIndex = tabs.length - 1;
      const nextId = tabs[nextIndex]![0];
      const nextButton = document.getElementById(`dsh-env-tab-${nextId}`);
      if (nextButton instanceof HTMLElement) nextButton.focus();
      setTab(nextId);
    };

    return h(
      "div",
      { className: "dsh-env-root", "data-locale": locale },
      h(
        "div",
        { className: "dsh-env-head" },
        h(
          "div",
          null,
          h(
            "div",
            { className: "dsh-env-title" },
            h("span", { className: "dsh-env-mark" }, icon("terminal", 17)),
            t("app.title"),
            h("span", { className: "dsh-env-badge" }, "v" + (data?.version || "…")),
          ),
          h("div", { className: "dsh-env-sub" }, t("app.subtitle")),
        ),
        h(
          "div",
          { className: "dsh-env-actions" },
          loading || detailLoading
            ? h("span", { className: "dsh-env-spin", style: { color: ACCENT } })
            : null,
          h(
            "a",
            {
              className: "dsh-env-btn ghost",
              href: REPO_URL,
              target: "_blank",
              rel: "noopener noreferrer",
              title: t("app.githubTitle"),
              "aria-label": t("app.githubTitle"),
            },
            icon("external", 14),
            h("span", { className: "dsh-env-github-label" }, t("app.github")),
          ),
          h(
            "button",
            {
              className: "dsh-env-btn ghost",
              onClick: () => setModal({ kind: "feedback" }),
              title: t("app.feedbackTitle"),
              "aria-label": t("app.feedbackTitle"),
            },
            icon("message", 14),
            h("span", { className: "dsh-env-feedback-label" }, t("app.feedback")),
          ),
          h(
            "button",
            {
              className: "dsh-env-btn ghost",
              onClick: () => {
                const next = toggleLocale();
                setLocaleState(next);
              },
              title: t("app.languageTitle"),
            },
            t("app.language"),
          ),
          h(
            "button",
            { className: "dsh-env-btn", onClick: refreshAll, disabled: busy },
            icon("refresh", 14),
            t("app.refresh"),
          ),
        ),
      ),
      h(
        "div",
        {
          className: "dsh-env-tabs",
          role: "tablist",
          "aria-label": "环境面板视图",
          onKeyDown: onTabKeyDown,
        },
        tabs.map(([id, label]) =>
          h(
            "button",
            {
              key: id,
              id: `dsh-env-tab-${id}`,
              type: "button",
              role: "tab",
              tabIndex: tab === id ? 0 : -1,
              "aria-selected": tab === id,
              "aria-controls": "dsh-env-tabpanel",
              className: "dsh-env-tab" + (tab === id ? " active" : ""),
              onClick: () => setTab(id),
            },
            label,
          ),
        ),
      ),
      h(
        "div",
        {
          id: "dsh-env-tabpanel",
          className: "dsh-env-scroll",
          role: "tabpanel",
          "aria-labelledby": `dsh-env-tab-${tab}`,
          ref: scrollRef,
        },
        error
          ? h(
              "div",
              { className: "dsh-env-banner dsh-env-banner-row" },
              h(
                "span",
                null,
                isConfigConflict(error) ? `${t("app.conflictHint")} ${error}` : error,
              ),
              h(
                "div",
                { className: "dsh-env-banner-actions" },
                isConfigConflict(error) && !(conflict && conflict.length > 0)
                  ? h(
                      "button",
                      {
                        className: "dsh-env-btn",
                        onClick: () => {
                          void discardConflict();
                        },
                        disabled: busy || conflictBusy,
                      },
                      t("app.conflictReload"),
                    )
                  : null,
                h(
                  "button",
                  {
                    className: "dsh-env-link",
                    onClick: () => copyText(error, t("app.errorCopied")),
                  },
                  t("common.copy"),
                ),
                isConfigConflict(error)
                  ? null
                  : h(
                      "button",
                      { className: "dsh-env-link", onClick: reload, disabled: busy },
                      t("common.retry"),
                    ),
              ),
            )
          : null,
        conflict && conflict.length > 0
          ? h(
              "div",
              { className: "dsh-env-conflict" },
              h("div", { className: "dsh-env-conflict-title" }, t("app.conflictTitle")),
              h("div", { className: "dsh-env-conflict-hint" }, t("app.conflictChoose")),
              ...conflict.map((field) =>
                h(
                  "div",
                  { className: "dsh-env-conflict-row", key: field.path },
                  h("code", { className: "dsh-env-conflict-path" }, field.path),
                  h(
                    "div",
                    { className: "dsh-env-conflict-base" },
                    h("span", { className: "dsh-env-conflict-label" }, t("app.conflictBase")),
                    h("code", null, field.base || "—"),
                  ),
                  h(
                    "div",
                    { className: "dsh-env-conflict-choices" },
                    h(
                      "button",
                      {
                        className:
                          "dsh-env-conflict-choice" +
                          (conflictChoices[field.path] === "mine" ? " active" : ""),
                        onClick: () =>
                          setConflictChoices((current) => ({
                            ...current,
                            [field.path]: "mine",
                          })),
                        disabled: conflictBusy,
                      },
                      h("span", { className: "dsh-env-conflict-label" }, t("app.conflictMine")),
                      h("code", null, field.mine),
                    ),
                    h(
                      "button",
                      {
                        className:
                          "dsh-env-conflict-choice" +
                          (conflictChoices[field.path] === "disk" ? " active" : ""),
                        onClick: () =>
                          setConflictChoices((current) => ({
                            ...current,
                            [field.path]: "disk",
                          })),
                        disabled: conflictBusy,
                      },
                      h("span", { className: "dsh-env-conflict-label" }, t("app.conflictDisk")),
                      h("code", null, field.disk),
                    ),
                  ),
                ),
              ),
              h(
                "div",
                { className: "dsh-env-conflict-actions" },
                h(
                  "button",
                  {
                    className: "dsh-env-btn primary",
                    onClick: () => void resolveConflict(),
                    disabled: conflictBusy || busy,
                  },
                  conflictBusy ? h("span", { className: "dsh-env-spin" }) : null,
                  t("app.conflictApply"),
                ),
                h(
                  "button",
                  {
                    className: "dsh-env-btn",
                    onClick: () => void discardConflict(),
                    disabled: conflictBusy || busy,
                  },
                  t("app.conflictDiscard"),
                ),
              ),
            )
          : null,
        h(MachineModeBar, {
          notify,
          onChanged: reload,
          onOpenUserScope: switchToUserScope,
        }),
        scopeChips,
        !data && !error ? h("div", { className: "dsh-env-empty" }, t("app.loading")) : renderPage(),
      ),
      modal?.kind === "edit"
        ? h(EditModal, {
            scope: modal.scope,
            initial: modal.initial,
            title: modal.title,
            onClose: () => setModal(null),
            onPlan: openPlan,
          })
        : null,
      modal?.kind === "plan"
        ? h(PlanModal, {
            plan: modal.plan,
            title: modal.title,
            onClose: () => setModal(null),
            onDone: planDone,
          })
        : null,
      modal?.kind === "import"
        ? h(ImportModal, {
            scope: modal.scope,
            onClose: () => setModal(null),
            onPlan: openPlan,
          })
        : null,
      modal?.kind === "export"
        ? h(ExportModal, {
            scope: modal.scope,
            onClose: () => setModal(null),
            onDone: notify,
          })
        : null,
      modal?.kind === "lock"
        ? h(LockModal, {
            runtimeId: modal.runtimeId,
            versions: modal.versions,
            locked: modal.locked,
            onClose: () => setModal(null),
            onDone: planDone,
          })
        : null,
      modal?.kind === "confirm"
        ? h(ConfirmModal, { ...modal, onClose: () => setModal(null) })
        : null,
      modal?.kind === "versions"
        ? h(VersionsModal, {
            runtimeId: modal.runtimeId,
            locked: modal.locked,
            focusVersion: modal.focusVersion,
            onClose: () => setModal(null),
            onChanged: () => {
              setUpdateReport(null);
              reload();
            },
          })
        : null,
      modal?.kind === "install"
        ? h(InstallModal, {
            runtimeId: modal.runtimeId,
            row: modal.row,
            onClose: () => setModal(null),
            onDone: (result: InstallResultView) =>
              planDone(
                `已安装 ${result?.runtimeId || modal.runtimeId} ${result?.version || ""}${
                  result?.path ? ` → ${result.path}` : ""
                }`,
              ),
          })
        : null,
      modal?.kind === "use"
        ? h(UseModal, {
            runtimeId: modal.runtimeId,
            versions: modal.versions,
            scope: modal.scope,
            scopeLabel: modal.scopeLabel,
            locked: modal.locked,
            initial: modal.initial,
            active: modal.active,
            envKey: modal.envKey,
            defaultEnvKey: modal.defaultEnvKey,
            envKeyOverride: modal.envKeyOverride,
            builtinVersions: modal.builtinVersions,
            root: modal.root,
            onClose: () => setModal(null),
            onDone: planDone,
          })
        : null,
      modal?.kind === "runtime-add"
        ? h(RuntimeAddModal, {
            initial: modal.initial,
            onClose: () => setModal(null),
            onDone: planDone,
          })
        : null,
      modal?.kind === "runtime-root"
        ? h(RuntimeRootModal, {
            initial: modal.row,
            notify,
            onClose: () => setModal(null),
            onChanged: () => reload(),
            onDone: planDone,
          })
        : null,
      modal?.kind === "version-sources"
        ? h(RuntimeSourcesModal, {
            runtimeId: modal.runtimeId,
            onClose: () => {
              setModal(null);
              reload();
            },
          })
        : null,
      modal?.kind === "runtime-import"
        ? h(RuntimeImportModal, {
            cwd: modal.cwd,
            onChanged: () => reload(),
            onClose: () => {
              setModal(null);
              reload();
            },
          })
        : null,
      modal?.kind === "runtime-lockfile"
        ? h(RuntimeLockfileModal, {
            cwd: modal.cwd,
            onChanged: () => reload(),
            onClose: () => {
              setModal(null);
              reload();
            },
          })
        : null,
      modal?.kind === "runtime-select"
        ? h(RuntimeSelectModal, {
            runtimes: modal.runtimes,
            onClose: () => setModal(null),
            onDone: planDone,
          })
        : null,
      modal?.kind === "project"
        ? h(ProjectModal, {
            onClose: () => setModal(null),
            onPreview: (preview: AnyRecord) =>
              setModal({ kind: "project-activate", preview, title: "确认激活项目" }),
            onDone: planDone,
          })
        : null,
      modal?.kind === "project-activate"
        ? h(ProjectActivateModal, {
            preview: modal.preview,
            title: modal.title,
            onClose: () => setModal(null),
            onDone: planDone,
          })
        : null,
      modal?.kind === "feedback"
        ? h(FeedbackModal, {
            version: data?.version,
            platform: data?.platform,
            scope,
            lastError: error || undefined,
            onClose: () => setModal(null),
            notify,
          })
        : null,
      modal?.kind === "sources"
        ? h(SourcesModal, {
            scope: modal.scope,
            keyName: modal.keyName,
            onClose: () => setModal(null),
          })
        : null,
      h(Toast, { toast }),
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
