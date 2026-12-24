// R43: runtime page customize panel split from runtimes.ts.

export interface RuntimesCustomizeProps {
  ui: { h: any };
  customizeOpen: any;
  setCustomizeOpen: any;
  resetRuntimePrefs: any;
  runtimePrefs: any;
  updatePrefs: any;
  allRows: any;
  normalizedOrder: any;
  toggleRuntimeHidden: any;
  moveRuntime: any;
}

export function renderRuntimesCustomizePanel(props: RuntimesCustomizeProps) {
  const { h } = props.ui;
  const {
    customizeOpen,
    setCustomizeOpen,
    resetRuntimePrefs,
    runtimePrefs,
    updatePrefs,
    allRows,
    normalizedOrder,
    toggleRuntimeHidden,
    moveRuntime,
  } = props;
  return customizeOpen
    ? h(
        "div",
        { className: "dsh-env-customize" },
        h(
          "div",
          { className: "dsh-env-customize-head" },
          h("div", { className: "dsh-env-section-title" }, "运行时界面自定义"),
          h(
            "div",
            { className: "dsh-env-customize-actions" },
            h(
              "button",
              {
                className: "dsh-env-link",
                type: "button",
                onClick: () => resetRuntimePrefs(),
              },
              "恢复默认",
            ),
            h(
              "button",
              {
                className: "dsh-env-link",
                type: "button",
                onClick: () => setCustomizeOpen(false),
              },
              "完成",
            ),
          ),
        ),
        h(
          "div",
          { className: "dsh-env-customize-group" },
          h("div", { className: "dsh-env-customize-label" }, "显示方式"),
          h(
            "div",
            { className: "dsh-env-toolbar", style: { marginBottom: "6px" } },
            h(
              "div",
              { className: "dsh-env-segment" },
              h(
                "button",
                {
                  type: "button",
                  className: runtimePrefs.mode === "grid" ? "active" : "",
                  "aria-pressed": runtimePrefs.mode === "grid",
                  onClick: () => updatePrefs({ mode: "grid" }),
                },
                "卡片视图",
              ),
              h(
                "button",
                {
                  type: "button",
                  className: runtimePrefs.mode === "list" ? "active" : "",
                  "aria-pressed": runtimePrefs.mode === "list",
                  onClick: () => updatePrefs({ mode: "list" }),
                },
                "列表视图",
              ),
            ),
            h(
              "label",
              { className: "dsh-env-check" },
              h("input", {
                type: "checkbox",
                checked: runtimePrefs.compact,
                onChange: (event: any) => updatePrefs({ compact: event.target.checked }),
              }),
              "紧凑模式",
            ),
          ),
        ),
        h(
          "div",
          { className: "dsh-env-customize-group" },
          h("div", { className: "dsh-env-customize-label" }, "卡片显示与顺序"),
          allRows.length
            ? normalizedOrder.map((id: string, index: number) => {
                const row = allRows.find((item: any) => item.id === id);
                if (!row) return null;
                const hidden = runtimePrefs.hidden.includes(id);
                return h(
                  "div",
                  { className: "dsh-env-customize-row", key: id },
                  h(
                    "label",
                    { className: "dsh-env-check" },
                    h("input", {
                      type: "checkbox",
                      checked: !hidden,
                      onChange: () => toggleRuntimeHidden(id),
                    }),
                    (row.displayName || row.id) + " · " + row.id,
                  ),
                  h(
                    "div",
                    { className: "dsh-env-customize-actions" },
                    h(
                      "button",
                      {
                        className: "dsh-env-btn ghost",
                        type: "button",
                        title: "上移",
                        "aria-label": "上移",
                        disabled: index <= 0,
                        onClick: () => moveRuntime(id, -1),
                      },
                      "↑",
                    ),
                    h(
                      "button",
                      {
                        className: "dsh-env-btn ghost",
                        type: "button",
                        title: "下移",
                        "aria-label": "下移",
                        disabled: index >= normalizedOrder.length - 1,
                        onClick: () => moveRuntime(id, 1),
                      },
                      "↓",
                    ),
                  ),
                );
              })
            : h("div", { className: "dsh-env-muted" }, "没有运行时数据。"),
        ),
      )
    : null;
}
