// R43: OS panel toolbar, scan status and safety banner split from os-panel.ts.
import type { AnyRecord } from "../types.js";

export interface OsToolbarProps {
  ui: {
    h: any;
    badge: any;
    icon: any;
    t: any;
  };
  summary: any;
  filter: any;
  setFilter: any;
  load: any;
  loading: any;
  reveal: any;
  chooseVisible: any;
  visibleImportable: any;
  runImport: any;
  importing: any;
  chosen: any;
  scanText: any;
  safety: any;
  safetyRisk: any;
  safetyPaths: any;
  scopeLabelOf: any;
  hardening: any;
  snapshotTitle: any;
  layerCount: any;
  snapshotCount: any;
  toggleSnapshots: any;
  snapshotsOpen: any;
}

export function renderOsToolbar(props: OsToolbarProps) {
  const { h, badge, icon, t } = props.ui;
  const {
    summary,
    filter,
    setFilter,
    load,
    loading,
    reveal,
    chooseVisible,
    visibleImportable,
    runImport,
    importing,
    chosen,
    scanText,
    safety,
    safetyRisk,
    safetyPaths,
    scopeLabelOf,
    hardening,
    snapshotTitle,
    layerCount,
    snapshotCount,
    toggleSnapshots,
    snapshotsOpen,
  } = props;
  return [
    h(
      "div",
      { className: "dsh-env-toolbar" },
      h("div", { className: "dsh-env-section-title" }, t("os.title")),
      h(
        "span",
        { className: "dsh-env-muted" },
        t("os.summary", {
          same: Number(summary.same ?? 0),
          differs: Number(summary.differs ?? 0),
          osOnly: Number(summary["os-only"] ?? 0),
          pluginOnly: Number(summary["plugin-only"] ?? 0),
        }),
      ),
      h("span", { style: { flex: 1 } }),
      h("input", {
        className: "dsh-env-input",
        "aria-label": t("os.filter"),
        style: { width: "150px" },
        placeholder: t("os.filter"),
        value: filter,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => setFilter(event.target.value),
        onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
          if (event.key === "Escape" && filter) {
            event.preventDefault();
            setFilter("");
          }
        },
      }),
      filter
        ? h(
            "button",
            {
              className: "dsh-env-link",
              type: "button",
              onClick: () => setFilter(""),
            },
            t("os.clearFilter"),
          )
        : null,
      h(
        "button",
        { className: "dsh-env-btn", onClick: () => void load(true), disabled: loading },
        loading ? h("span", { className: "dsh-env-spin" }) : icon("refresh", 13),
        t("os.refresh"),
      ),
      h(
        "button",
        { className: "dsh-env-btn", onClick: () => void reveal(), disabled: loading },
        icon("eye", 13),
        t("os.reveal"),
      ),
      h(
        "button",
        {
          className: "dsh-env-btn",
          onClick: chooseVisible,
          disabled: visibleImportable.length === 0,
        },
        t("os.selectImportable"),
      ),
      h(
        "button",
        {
          className: "dsh-env-btn primary",
          onClick: () => void runImport(),
          disabled: importing || chosen.length === 0,
          title: t("os.importHint"),
        },
        importing ? h("span", { className: "dsh-env-spin" }) : icon("upload", 13),
        t("os.import", { count: chosen.length }),
      ),
    ),
    scanText
      ? h(
          "div",
          { className: "dsh-env-muted", style: { margin: "0 0 6px" }, title: scanText },
          scanText,
        )
      : null,
    safety
      ? h(
          "div",
          {
            className: "dsh-env-banner dsh-env-banner-row",
            "data-testid": "os-safety",
            style: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" },
          },
          badge(
            `${t("os.safety.title")} · ${t(`os.safety.risk.${safetyRisk}`)}`,
            safetyRisk === "high" ? "secret" : safetyRisk === "warn" ? "warn" : "",
          ),
          h(
            "span",
            { className: "dsh-env-muted" },
            t("os.safety.summary", { count: Number(safety.protectedKeys?.length ?? 0) }),
          ),
          ...safetyPaths.map((row: any) =>
            h(
              "span",
              {
                key: String(row.scope),
                className: "dsh-env-muted",
                title: (row.findings || [])
                  .slice(0, 3)
                  .map((item: AnyRecord) => `${item.code}: ${item.detail}`)
                  .join("; "),
              },
              `${scopeLabelOf(String(row.scope))}: ${t(`os.safety.risk.${String(row.risk ?? "ok")}`)} · ${Number(row.segments ?? 0)}`,
            ),
          ),
          safety.elevated ? badge(t("os.safety.elevated"), "path") : null,
          hardening
            ? h(
                "span",
                {
                  className: "dsh-env-muted",
                  "data-testid": "os-safety-layers",
                  title: snapshotTitle || undefined,
                },
                `${t("os.safety.hardening", { count: layerCount })} · ${t("os.safety.snapshots", { count: snapshotCount })}`,
              )
            : null,
          hardening
            ? h(
                "button",
                {
                  className: "dsh-env-btn",
                  type: "button",
                  "data-testid": "os-snapshots-toggle",
                  title: t("os.snapshots.hint"),
                  onClick: toggleSnapshots,
                },
                snapshotsOpen
                  ? t("os.snapshots.manage")
                  : `${t("os.snapshots.manage")} (${snapshotCount})`,
              )
            : null,
        )
      : null,
  ];
}
