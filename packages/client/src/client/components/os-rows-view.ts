// R43: OS domain comparison rows and empty states split from os-panel.ts.
import { osDomainLabel } from "../os-model.js";

export interface OsRowsProps {
  ui: {
    h: any;
    badge: any;
    t: any;
  };
  rows: any;
  loading: any;
  data: any;
  error: any;
  filtered: any;
  setFilter: any;
  setScroll: any;
  viewport: any;
  window: any;
  spacer: any;
  importable: any;
  selected: any;
  toggle: any;
  statusBadge: any;
}

export function renderOsRows(props: OsRowsProps) {
  const { h, t } = props.ui;
  const ui = props.ui;
  const {
    rows,
    loading,
    data,
    error,
    filtered,
    setFilter,
    setScroll,
    viewport,
    window,
    spacer,
    importable,
    selected,
    toggle,
    statusBadge,
  } = props;
  return rows.length === 0
    ? loading || (!data && !error)
      ? h("div", { className: "dsh-env-empty" }, t("os.loading"))
      : error
        ? null
        : h(
            "div",
            { className: "dsh-env-empty" },
            h("div", null, t("os.empty")),
            h(
              "div",
              { className: "dsh-env-muted", style: { marginTop: "6px" } },
              t("os.emptyHint"),
            ),
          )
    : filtered.length === 0
      ? h(
          "div",
          { className: "dsh-env-empty" },
          t("os.filterEmpty"),
          h(
            "button",
            {
              className: "dsh-env-link",
              type: "button",
              style: { marginLeft: "6px" },
              onClick: () => setFilter(""),
            },
            t("os.clearFilter"),
          ),
        )
      : h(
          "div",
          {
            style: { maxHeight: `${viewport}px`, overflow: "auto" },
            onScroll: (event: React.UIEvent<HTMLDivElement>) =>
              setScroll(event.currentTarget.scrollTop),
          },
          h(
            "table",
            { className: "dsh-env-table" },
            h(
              "thead",
              { style: { position: "sticky", top: 0, zIndex: 2 } },
              h(
                "tr",
                null,
                h("th", { style: { width: "34px" } }, ""),
                h("th", null, t("os.columnKey")),
                h("th", null, t("os.columnStatus")),
                h("th", null, t("os.columnPlugin")),
                h("th", null, t("os.columnOs")),
                h("th", null, t("os.columnDomains")),
              ),
            ),
            h(
              "tbody",
              null,
              window.start > 0 ? spacer(window.top, 6, "os-top") : null,
              filtered.slice(window.start, window.end).map((row: any) =>
                h(
                  "tr",
                  { key: row.key },
                  h(
                    "td",
                    null,
                    importable(row)
                      ? h("input", {
                          type: "checkbox",
                          "aria-label": `${t("os.importOne")} ${row.key}`,
                          checked: Boolean(selected[row.key]),
                          onChange: () => toggle(row.key),
                        })
                      : null,
                  ),
                  h("td", { className: "dsh-env-key" }, row.key),
                  h("td", null, statusBadge(ui, String(row.status))),
                  h(
                    "td",
                    {
                      className: "dsh-env-value",
                      title: row.plugin?.masked ? t("os.masked") : row.plugin?.value,
                    },
                    row.plugin
                      ? String(row.plugin.value)
                      : h("span", { className: "dsh-env-muted" }, "—"),
                  ),
                  h(
                    "td",
                    {
                      className: "dsh-env-value",
                      title: row.os?.masked ? t("os.masked") : row.os?.value,
                    },
                    row.os ? String(row.os.value) : h("span", { className: "dsh-env-muted" }, "—"),
                  ),
                  h(
                    "td",
                    null,
                    h(
                      "div",
                      { className: "dsh-env-sourcechain" },
                      (row.os?.domains || []).map((id: string) =>
                        h("span", { key: id, className: "dsh-env-badge path" }, osDomainLabel(id)),
                      ),
                    ),
                  ),
                ),
              ),
              window.end < filtered.length ? spacer(window.bottom, 6, "os-bottom") : null,
            ),
          ),
        );
}
