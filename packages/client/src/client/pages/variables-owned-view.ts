// R43: variables page renderOwnedVariables renderer split from variables.ts.

export interface OwnedVariablesProps {
  ui: {
    React: any;
    h: any;
    icon: any;
    badge: any;
    t: any;
  };
  filtered: any;
  ownedWindow: any;
  spacer: any;
  revealed: any;
  scopeReadOnly: any;
  data: any;
  filter: any;
  viewport: any;
  setOwnedScroll: any;
  openSources: any;
  reveal: any;
  copyValue: any;
  hideRevealed: any;
  openEdit: any;
  openVault: any;
  openDelete: any;
  openAdd: any;
}

export function renderOwnedVariables(props: OwnedVariablesProps) {
  const { h, icon, badge, t } = props.ui;
  const {
    filtered,
    ownedWindow,
    spacer,
    revealed,
    scopeReadOnly,
    data,
    filter,
    viewport,
    setOwnedScroll,
    openSources,
    reveal,
    copyValue,
    hideRevealed,
    openEdit,
    openVault,
    openDelete,
    openAdd,
  } = props;
  return filtered.length
    ? h(
        "div",
        {
          style: { maxHeight: `${viewport}px`, overflow: "auto" },
          onScroll: (event: any) => setOwnedScroll(event.currentTarget.scrollTop),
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
              h("th", null, "键"),
              h("th", null, "值"),
              h("th", null, "类型"),
              h("th", null, "策略"),
              h("th", null, "操作"),
            ),
          ),
          h(
            "tbody",
            null,
            ownedWindow.start > 0 ? spacer(ownedWindow.top, 5, "owned-top") : null,
            filtered.slice(ownedWindow.start, ownedWindow.end).map((entry: any) =>
              h(
                "tr",
                { key: entry.key },
                h(
                  "td",
                  { className: "dsh-env-key" },
                  entry.key,
                  entry.priority
                    ? h("span", { className: "dsh-env-muted" }, ` · P${entry.priority}`)
                    : null,
                ),
                h(
                  "td",
                  {
                    className: "dsh-env-value",
                    title:
                      entry.strategy === "mask"
                        ? "mask：屏蔽下层定义"
                        : entry.masked
                          ? "密钥已掩码"
                          : entry.value,
                  },
                  entry.strategy === "mask"
                    ? "（屏蔽下层）"
                    : revealed[entry.key] !== undefined
                      ? revealed[entry.key]
                      : entry.masked
                        ? "****"
                        : String(entry.value ?? ""),
                ),
                h(
                  "td",
                  null,
                  entry.kind === "secret"
                    ? badge("密钥", "secret")
                    : entry.kind === "path"
                      ? badge("PATH", "path")
                      : entry.kind === "ref"
                        ? badge("Vault", "secret")
                        : badge(entry.kind || "string"),
                ),
                h(
                  "td",
                  { className: "dsh-env-muted" },
                  entry.strategy === "mask"
                    ? badge("mask 屏蔽", "mask")
                    : entry.strategy || "replace",
                ),
                h(
                  "td",
                  null,
                  h(
                    "div",
                    { className: "dsh-env-row-actions" },
                    h(
                      "button",
                      {
                        className: "dsh-env-btn ghost",
                        onClick: () => openSources(entry.key),
                      },
                      "来源",
                    ),
                    (entry.masked || entry.kind === "ref") && revealed[entry.key] === undefined
                      ? h(
                          "button",
                          { className: "dsh-env-btn ghost", onClick: () => reveal(entry) },
                          "显示",
                        )
                      : entry.strategy === "mask"
                        ? null
                        : h(
                            "button",
                            {
                              className: "dsh-env-btn ghost",
                              title: "复制值",
                              onClick: () => copyValue(entry),
                            },
                            icon("copy", 12),
                            "复制",
                          ),
                    revealed[entry.key] !== undefined
                      ? h(
                          "button",
                          {
                            className: "dsh-env-btn ghost",
                            onClick: () => hideRevealed(entry.key),
                          },
                          t("variables.hide"),
                        )
                      : null,
                    !scopeReadOnly &&
                      entry.kind !== "ref" &&
                      entry.strategy !== "mask" &&
                      (!entry.masked || entry.kind === "secret")
                      ? h(
                          "button",
                          {
                            className: "dsh-env-btn ghost",
                            onClick: () => openEdit(entry),
                          },
                          "编辑",
                        )
                      : null,
                    entry.kind === "secret" && !scopeReadOnly
                      ? h(
                          "button",
                          {
                            className: "dsh-env-btn ghost",
                            title: "存入宿主 Vault 并替换为引用",
                            onClick: () => openVault(entry),
                          },
                          "Vault",
                        )
                      : null,
                    !scopeReadOnly
                      ? h(
                          "button",
                          {
                            className: "dsh-env-btn ghost danger",
                            onClick: () => openDelete(entry),
                          },
                          "删除",
                        )
                      : null,
                  ),
                ),
              ),
            ),
            ownedWindow.end < filtered.length
              ? spacer(ownedWindow.bottom, 5, "owned-bottom")
              : null,
          ),
        ),
      )
    : h(
        "div",
        { className: "dsh-env-empty" },
        h(
          "div",
          null,
          data?.partial
            ? "变量明细正在后台加载…"
            : filter
              ? "没有匹配的变量。"
              : "该作用域还没有变量。",
        ),
        !scopeReadOnly
          ? h(
              "button",
              {
                className: "dsh-env-btn primary",
                style: { marginTop: "10px" },
                onClick: openAdd,
              },
              icon("plus", 14),
              "写入第一条",
            )
          : null,
      );
}
