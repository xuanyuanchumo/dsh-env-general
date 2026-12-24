import type * as ReactNS from "react";
import type { InstallResultView, OverviewData, PlanView } from "./contracts.js";
import {
  isConfigConflict,
  type AnyRecord,
  type ClientParts,
  type ConfigConflictFieldView,
  type H,
  type Locale,
  type ModalState,
  type ToastKind,
  type ToastState,
  type Ui,
} from "./types.js";
import { REPO_URL } from "./feedback.js";

export interface AppShellProps {
  ui: Pick<Ui, "h" | "icon" | "ACCENT" | "t">;
  parts: ClientParts;
  locale: Locale;
  data: OverviewData | null;
  loading: boolean;
  detailLoading: boolean;
  busy: boolean;
  tab: string;
  tabs: Array<[string, string]>;
  onTabKeyDown: (event: AnyRecord) => void;
  setTab: (value: string) => void;
  setModal: (value: ModalState | null) => void;
  setLocaleState: (value: Locale) => void;
  toggleLocale: () => Locale;
  refreshAll: () => void;
  error: string | null;
  conflict: ConfigConflictFieldView[] | null;
  conflictChoices: Record<string, "mine" | "disk">;
  conflictBusy: boolean;
  setConflictChoices: ReactNS.Dispatch<ReactNS.SetStateAction<Record<string, "mine" | "disk">>>;
  discardConflict: () => unknown;
  resolveConflict: () => unknown;
  copyText: (text: string, message: string) => unknown;
  reload: () => void;
  notify: (text: string, kind?: ToastKind) => void;
  switchToUserScope: () => unknown;
  scopeChips: ReactNS.ReactNode;
  renderPage: () => ReactNS.ReactNode;
  planDone: (message: string) => void;
  openPlan: (plan: PlanView, title: string) => void;
  setUpdateReport: (value: null) => void;
  scope: string;
  modal: ModalState | null;
  scrollRef: ReactNS.RefObject<HTMLDivElement | null>;
  toast: ToastState | null;
}

/** Presentational shell: header, tabs, banners, pages and modal host. */
export function renderAppShell(props: AppShellProps, h: H): ReactNS.ReactNode {
  const {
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
  } = props;
  const { icon, ACCENT, t } = ui;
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
    InstallModal,
    UseModal,
    LockModal,
    MachineModeBar,
  } = parts;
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
            h("span", null, isConfigConflict(error) ? `${t("app.conflictHint")} ${error}` : error),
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
    modal?.kind === "confirm" ? h(ConfirmModal, { ...modal, onClose: () => setModal(null) }) : null,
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
