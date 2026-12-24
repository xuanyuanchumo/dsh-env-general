// R43: variables page renderEffectiveVariables renderer split from variables.ts.

export interface EffectiveVariablesProps {
  ui: {
    React: any;
    h: any;
    icon: any;
    badge: any;
    scopeLabelOf: any;
    t: any;
  };
  data: any;
  pageBusy: any;
  filteredEffective: any;
  effectiveWindow: any;
  spacer: any;
  entries: any;
  scopeReadOnly: any;
  revealed: any;
  viewport: any;
  setEffectiveScroll: any;
  openSources: any;
  reveal: any;
  copyValue: any;
  hideRevealed: any;
  openOverride: any;
  openMask: any;
  openEdit: any;
  openVault: any;
  openDelete: any;
  filter: any;
}

export function renderEffectiveVariables(props: EffectiveVariablesProps) {
  const { React, h, icon, badge, scopeLabelOf, t } = props.ui;
  const {
    data,
    pageBusy,
    filteredEffective,
    effectiveWindow,
    spacer,
    entries,
    scopeReadOnly,
    revealed,
    viewport,
    setEffectiveScroll,
    openSources,
    reveal,
    copyValue,
    hideRevealed,
    openOverride,
    openMask,
    openEdit,
    openVault,
    openDelete,
    filter,
  } = props;
  return !Array.isArray(data?.effective)
    ? h(
        "div",
        { className: "dsh-env-empty" },
        (data?.effectiveCount ?? 0) > 0
          ? pageBusy
            ? "正在加载合并视图…"
            : "合并视图按需加载，请点击「生效值」重试。"
          : "当前宿主没有提供合并视图。",
      )
    : filteredEffective.length
      ? h(
          React.Fragment,
          null,
          h(
            "div",
            {
              style: { maxHeight: `${viewport}px`, overflow: "auto" },
              onScroll: (event: React.UIEvent<HTMLDivElement>) =>
                setEffectiveScroll(event.currentTarget.scrollTop),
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
                  h("th", null, "生效值"),
                  h("th", null, "类型"),
                  h("th", null, "来源链"),
                  h("th", null, "操作"),
                ),
              ),
              h(
                "tbody",
                null,
                effectiveWindow.start > 0 ? spacer(effectiveWindow.top, 5, "effective-top") : null,
                filteredEffective
                  .slice(effectiveWindow.start, effectiveWindow.end)
                  .map((entry: any) => {
                    const secret = entry.secret === true || entry.kind === "secret";
                    const rawEntry = entries.find(
                      (row: any) => row.key.toLowerCase() === entry.key.toLowerCase(),
                    );
                    return h(
                      "tr",
                      { key: entry.key },
                      h(
                        "td",
                        { className: "dsh-env-key" },
                        entry.key,
                        entry.owned ? null : badge("继承", "warn"),
                      ),
                      h(
                        "td",
                        {
                          className: "dsh-env-value",
                          title: secret ? "密钥已掩码" : entry.value,
                        },
                        revealed[entry.key] !== undefined
                          ? revealed[entry.key]
                          : entry.masked
                            ? "****"
                            : String(entry.value ?? ""),
                      ),
                      h(
                        "td",
                        null,
                        secret
                          ? badge("密钥", "secret")
                          : entry.kind === "path"
                            ? badge("PATH", "path")
                            : badge(entry.kind || "string"),
                      ),
                      h(
                        "td",
                        null,
                        h(
                          "div",
                          { className: "dsh-env-sourcechain" },
                          (entry.sources || []).map((source: string) =>
                            h(
                              "span",
                              { className: "dsh-env-badge path", key: source },
                              scopeLabelOf(source),
                            ),
                          ),
                        ),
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
                          (secret || entry.kind === "ref") && revealed[entry.key] === undefined
                            ? h(
                                "button",
                                {
                                  className: "dsh-env-btn ghost",
                                  onClick: () => reveal(entry),
                                },
                                "显示",
                              )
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
                          !scopeReadOnly && !entry.owned
                            ? h(
                                "button",
                                {
                                  className: "dsh-env-btn ghost",
                                  onClick: () => openOverride(entry),
                                },
                                "覆盖",
                              )
                            : null,
                          !scopeReadOnly && !entry.owned
                            ? h(
                                "button",
                                {
                                  className: "dsh-env-btn ghost",
                                  title: "显式屏蔽下层定义",
                                  onClick: () => openMask(entry),
                                },
                                "屏蔽",
                              )
                            : null,
                          !scopeReadOnly &&
                            entry.owned &&
                            rawEntry &&
                            rawEntry.kind !== "ref" &&
                            rawEntry.strategy !== "mask" &&
                            (!rawEntry.masked || rawEntry.kind === "secret")
                            ? h(
                                "button",
                                {
                                  className: "dsh-env-btn ghost",
                                  onClick: () => openEdit(rawEntry),
                                },
                                "编辑",
                              )
                            : null,
                          !scopeReadOnly && entry.owned && entry.kind === "secret"
                            ? h(
                                "button",
                                {
                                  className: "dsh-env-btn ghost",
                                  title: "存入宿主 Vault 并替换为引用",
                                  onClick: () => openVault(rawEntry || entry),
                                },
                                "Vault",
                              )
                            : null,
                          !scopeReadOnly && entry.owned
                            ? h(
                                "button",
                                {
                                  className: "dsh-env-btn ghost danger",
                                  onClick: () => openDelete(rawEntry || entry),
                                },
                                "删除",
                              )
                            : null,
                        ),
                      ),
                    );
                  }),
                effectiveWindow.end < filteredEffective.length
                  ? spacer(effectiveWindow.bottom, 5, "effective-bottom")
                  : null,
              ),
            ),
          ),
        )
      : h(
          "div",
          { className: "dsh-env-empty" },
          data?.partial
            ? "变量明细正在后台加载…"
            : filter
              ? "没有匹配的变量或来源。"
              : "当前作用域没有合并后的环境变量。",
        );
}
