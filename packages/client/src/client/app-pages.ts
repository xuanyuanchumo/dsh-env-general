// R43: tab navigation and page switch split from app.ts.
import type { AnyRecord, PanelModel, Ui } from "./types.js";

export interface AppPageComponents {
  PathPanel: any;
  OverviewPage: any;
  VariablesPage: any;
  RuntimePage: any;
  SnapshotsPage: any;
  DiagnosticsPage: any;
  AuditPage: any;
  TerminalPage: any;
}

export interface AppPageDeps {
  tab: string;
  model: PanelModel;
  scope: string;
  scopeReadOnly: boolean;
  notify: (text: string, kind?: "ok" | "error") => void;
  refreshToken: number;
  setUpdateReport: (value: null) => void;
  reload: () => void;
  callTool: Ui["callTool"];
  setVariableMode: (value: string) => void;
  setTab: (value: string) => void;
}

export function createPageNavigation(ui: Ui, parts: AppPageComponents, deps: AppPageDeps) {
  const { h, t } = ui;
  const {
    PathPanel,
    OverviewPage,
    VariablesPage,
    RuntimePage,
    SnapshotsPage,
    DiagnosticsPage,
    AuditPage,
    TerminalPage,
  } = parts;
  const {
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
  } = deps;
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
  return { renderPage, tabs, onTabKeyDown };
}
