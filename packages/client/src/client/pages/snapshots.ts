import type { SnapshotsPageProps, Ui } from "../types.js";

export function createSnapshotsPage(ui: Ui) {
  const { React, h } = ui;
  return function SnapshotsPage(props: SnapshotsPageProps) {
    const { data, openRollback } = props;
    return h(
      React.Fragment,
      null,
      h(
        "div",
        { className: "dsh-env-section" },
        h("div", { className: "dsh-env-section-title" }, "快照与回滚"),
        h("span", { className: "dsh-env-muted" }, "应用变更前自动保存"),
      ),
      (data?.snapshots || []).length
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
              (data?.snapshots || []).map((row) =>
                h(
                  "tr",
                  { key: row.ref },
                  h("td", { className: "dsh-env-key" }, row.ref),
                  h("td", null, row.scope),
                  h("td", null, String(row.revision)),
                  h("td", null, String(row.keys)),
                  h("td", { className: "dsh-env-muted" }, new Date(row.createdAt).toLocaleString()),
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
        : h("div", { className: "dsh-env-empty" }, "还没有快照。首次应用变更后会自动生成。"),
    );
  };
}
