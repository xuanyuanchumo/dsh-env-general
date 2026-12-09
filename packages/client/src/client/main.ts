import type * as ReactNS from "react";
import type { AnyProps, AnyRecord } from "./types.js";
import { createApp } from "./app.js";
import { createEditModal } from "./components/edit-modal.js";
import { createPathPanel } from "./components/path-panel.js";
import { createPlanModal } from "./components/plan-modal.js";
import { createProjectModal } from "./components/project-modal.js";
import { createRuntimeActions } from "./components/runtime-actions.js";
import { createRuntimeEditor } from "./components/runtime-editor.js";
import { createRuntimeSources } from "./components/runtime-sources.js";
import { createVariablesModals } from "./components/variables-modals.js";
import { createVersionsModal } from "./components/versions-modal.js";
import { createAuditPage } from "./pages/audit.js";
import { createDiagnosticsPage } from "./pages/diagnostics.js";
import { createOverviewPage } from "./pages/overview.js";
import { createRuntimePage } from "./pages/runtimes.js";
import { createSnapshotsPage } from "./pages/snapshots.js";
import { createVariablesPage } from "./pages/variables.js";
import { createUi } from "./ui.js";

export function createClient(React: typeof ReactNS) {
  const ui = createUi(React);
  const { h, ensureStyles, icon, PANEL_ID } = ui;
  const parts = {
    Toast: ui.Toast,
    ConfirmModal: ui.ConfirmModal,
    ...createEditModal(ui),
    ...createPlanModal(ui),
    ...createProjectModal(ui),
    ...createPathPanel(ui),
    ...createVariablesModals(ui),
    ...createVersionsModal(ui),
    ...createRuntimeEditor(ui),
    ...createRuntimeSources(ui),
    ...createRuntimeActions(ui),
    OverviewPage: createOverviewPage(ui),
    VariablesPage: createVariablesPage(ui),
    RuntimePage: createRuntimePage(ui),
    SnapshotsPage: createSnapshotsPage(ui),
    DiagnosticsPage: createDiagnosticsPage(ui),
    AuditPage: createAuditPage(ui),
  };
  const App = createApp(ui, parts);

  function apply(ctx: AnyRecord) {
    const disposeStyle = ensureStyles();
    const disposers: Array<() => void> = [];
    const renderIcon = (props: AnyProps) => {
      const size = props && props.size ? props.size : 18;
      return h(
        "span",
        {
          style: {
            width: size,
            height: size,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          },
        },
        icon("terminal", size - 2),
      );
    };
    const sidebar = ctx.slots.inject("sidebar.panellist", () => {
      const dispose = ctx.slots.register(
        {
          name: "sidebar.panellist",
          id: PANEL_ID,
          label: () => "环境",
          order: 64,
        },
        renderIcon,
      );
      disposers.push(dispose);
    });
    const main = ctx.slots.inject("main", () => {
      const dispose = ctx.slots.register(
        {
          name: "main",
          key: PANEL_ID,
        },
        () => h(App),
      );
      disposers.push(dispose);
    });
    return () => {
      try {
        sidebar?.();
        main?.();
      } finally {
        for (const dispose of disposers) dispose();
        disposeStyle();
      }
    };
  }

  return { inject: ["slots", "layout"], apply };
}
