import type { SnapshotsPageProps, Ui } from "../types.js";

export function createSnapshotsPage(ui: Ui) {
  const { React, h, useState, badge, formatTime, scopeLabelOf } = ui;
  return function SnapshotsPage(props: SnapshotsPageProps) {
    const { data, scope, openRollback } = props;
    const [scopeFilter, setScopeFilter] = useState<"all" | "current">("all");
    const all = data?.snapshots || [];
    const shown = scopeFilter === "all" ? all : all.filter((row) => row.scope === scope);
    return h(
      React.Fragment,
      null,
      h(
        "div",
        { className: "dsh-env-section" },
        h("div", { className: "dsh-env-section-title" }, "快照与回滚"),
        h("span", { className: "dsh-env-muted" }, "应用变更前自动保存"),
        h("span", { style: { flex: 1 } }),
        h(
          "div",
          { className: "dsh-env-segment", role: "group", "aria-label": "按作用域筛选快照" },
          h(
            "button",
            {
              type: "button",
              className: scopeFilter === "all" ? "active" : "",
              "aria-pressed": scopeFilter === "all",
              onClick: () => setScopeFilter("all"),
            },
            "全部",
            h("span", { className: "dsh-env-count" }, String(all.length)),
          ),
          h(
            "button",
            {
              type: "button",
              className: scopeFilter === "current" ? "active" : "",
              "aria-pressed": scopeFilter === "current",
              onClick: () => setScopeFilter("current"),
            },
            "当前作用域",
            h(
              "span",
              { className: "dsh-env-count" },
              String(all.filter((row) => row.scope === scope).length),
            ),
          ),
        ),
      ),
      shown.length
        ? h(
            "table",
            { className: "dsh-env-table" },
            h(
              "thead",
              null,
              h(
                "tr",
                null,
                h("th", null, "引用"),
                h("th", null, "作用域"),
                h("th", null, "Revision"),
                h("th", null, "键数"),
                h("th", null, "创建时间"),
                h("th", null, "操作"),
              ),
            ),
            h(
              "tbody",
              null,
              shown.map((row) =>
                h(
                  "tr",
                  { key: row.ref },
                  h("td", { className: "dsh-env-key" }, row.ref),
                  h("td", null, badge(scopeLabelOf(row.scope), "")),
                  h("td", null, String(row.revision)),
                  h("td", null, String(row.keys)),
                  h("td", { className: "dsh-env-muted" }, formatTime(row.createdAt)),
                  h(
                    "td",
                    null,
                    h(
                      "button",
                      { className: "dsh-env-btn ghost danger", onClick: () => openRollback(row) },
                      "回滚",
                    ),
                  ),
                ),
              ),
            ),
          )
        : h(
            "div",
            { className: "dsh-env-empty" },
            all.length
              ? "当前作用域还没有快照，可切换到「全部」查看其他作用域。"
              : "还没有快照。首次应用变更后会自动生成。",
          ),
    );
  };
}
