import type * as ReactNS from "react";
import type { AnyProps, AnyRecord, Locale } from "./types.js";
import { createApp } from "./app.js";
import { createEditModal } from "./components/edit-modal.js";
import { createFeedbackModal } from "./components/feedback.js";
import { createMachineModeBar } from "./components/machine-mode.js";
import { createPathPanel } from "./components/path-panel.js";
import { createPlanModal } from "./components/plan-modal.js";
import { createProjectModal } from "./components/project-modal.js";
import { createProjectActivateModal } from "./components/project-activate-modal.js";
import { createRuntimeActions } from "./components/runtime-actions.js";
import { createRuntimeEditor } from "./components/runtime-editor.js";
import { createRuntimeSources } from "./components/runtime-sources.js";
import { createRuntimeImport } from "./components/runtime-import.js";
import { createRuntimeLockfile } from "./components/runtime-lockfile.js";
import { registerEnvOsToolview } from "./components/toolview.js";
import { createVariablesModals } from "./components/variables-modals.js";
import { createVersionsModal } from "./components/versions-modal.js";
import { MESSAGES, normalizeLocale } from "./i18n.js";
import { createAuditPage } from "./pages/audit.js";
import { createDiagnosticsPage } from "./pages/diagnostics.js";
import { createOverviewPage } from "./pages/overview.js";
import { createRuntimePage } from "./pages/runtimes.js";
import { createSnapshotsPage } from "./pages/snapshots.js";
import { createTerminalPage } from "./pages/terminal.js";
import { createVariablesPage } from "./pages/variables.js";
import { createUi, type UiLocale } from "./ui.js";

/** Structural view of the host client locale service. */
interface HostLocaleFace {
  register?(ns: string, dicts: Record<string, Record<string, string>>): () => void;
  bind?(ns: string): (key: string, vars?: Record<string, string | number>) => string;
  getSnapshot?(): { active: string };
  setLocale?(id: string): void;
  subscribe?(fn: () => void): () => void;
}

type EffectFace = (factory: () => () => void, label: string) => unknown;

/** Translate through the host locale when available, keeping the local store as a fallback. */
export function hostLocaleOf(
  ctx: AnyRecord,
  effect?: EffectFace,
): { ui?: UiLocale; dispose?: () => void } {
  const locale = ctx.locale as HostLocaleFace | undefined;
  if (!locale?.bind || !locale.getSnapshot) return {};
  let dispose: (() => void) | undefined;
  const register = () => {
    try {
      dispose = locale.register?.("dsh.env", { zh: MESSAGES.zh, en: MESSAGES.en });
    } catch {
      // A repeated hot reload may already own the namespace; bind still works.
    }
  };
  if (effect) {
    effect(() => {
      register();
      return () => dispose?.();
    }, "dsh-env-client: locale dictionaries");
  } else {
    register();
  }
  const t = locale.bind("dsh.env");
  const getLocale = (): Locale => normalizeLocale(locale.getSnapshot?.().active);
  const setLocale = (next: Locale): Locale => {
    locale.setLocale?.(next);
    return next;
  };
  return {
    ui: {
      t,
      getLocale,
      setLocale,
      toggle: () => setLocale(getLocale() === "zh" ? "en" : "zh"),
      subscribe: locale.subscribe ? (fn) => locale.subscribe!(fn) : undefined,
    },
    dispose: effect ? undefined : dispose,
  };
}

export function createClient(React: typeof ReactNS) {
  function apply(ctx: AnyRecord) {
    const effect = typeof ctx.effect === "function" ? (ctx.effect as EffectFace) : undefined;
    const host = hostLocaleOf(ctx, effect);
    const ui = createUi(React, host.ui);
    const { h, ensureStyles, icon, PANEL_ID } = ui;
    const parts = {
      Toast: ui.Toast,
      ConfirmModal: ui.ConfirmModal,
      ...createEditModal(ui),
      ...createPlanModal(ui),
      ...createProjectModal(ui),
      ...createProjectActivateModal(ui),
      ...createPathPanel(ui),
      ...createVariablesModals(ui),
      ...createVersionsModal(ui),
      ...createRuntimeEditor(ui),
      ...createRuntimeSources(ui),
      ...createRuntimeImport(ui),
      ...createRuntimeLockfile(ui),
      ...createRuntimeActions(ui),
      ...createMachineModeBar(ui),
      ...createFeedbackModal(ui),
      OverviewPage: createOverviewPage(ui),
      VariablesPage: createVariablesPage(ui),
      RuntimePage: createRuntimePage(ui),
      SnapshotsPage: createSnapshotsPage(ui),
      DiagnosticsPage: createDiagnosticsPage(ui),
      AuditPage: createAuditPage(ui),
      TerminalPage: createTerminalPage(ui),
    };
    const App = createApp(ui, parts);
    let disposeStyle: (() => void) | undefined;
    if (effect) {
      effect(() => {
        disposeStyle = ensureStyles();
        return () => disposeStyle?.();
      }, "dsh-env-client: styles");
    } else {
      disposeStyle = ensureStyles();
    }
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
          label: () => ui.t("app.title"),
          order: 64,
        },
        renderIcon,
      );
      disposers.push(dispose);
    });
    // The tool presentation package is an optional peer: a host without the
    // keyed Tool slot must keep the generic row and still load this panel.
    const toolview = registerEnvOsToolview(ctx.slots, ui, disposers);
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
        toolview?.();
        sidebar?.();
        main?.();
      } finally {
        for (const dispose of disposers) dispose();
        host.dispose?.();
        if (!effect) disposeStyle?.();
      }
    };
  }

  return { inject: ["slots", "layout", "locale"], apply };
}
