import type * as ReactNS from "react";
import type { OverviewData, PlanView } from "./contracts.js";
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
import { renderAppShellModals } from "./app-shell-modals.js";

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
  const { MachineModeBar } = parts;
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
    ...renderAppShellModals({
      h,
      parts,
      modal,
      data,
      error,
      scope,
      setModal,
      openPlan,
      planDone,
      notify,
      reload,
      setUpdateReport,
      toast,
    }),
  );
}
