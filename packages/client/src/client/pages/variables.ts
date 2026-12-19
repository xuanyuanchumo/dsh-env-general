import type { VariablesPageProps, Ui } from "../types.js";
import { virtualWindow } from "../virtual.js";
import { createOsPanel } from "../components/os-panel.js";

export function createVariablesPage(ui: Ui) {
  const { React, h, icon, badge, scopeLabelOf, t } = ui;
  const OsPanel = createOsPanel(ui);
  return function VariablesPage(props: VariablesPageProps) {
    const {
      data,
      detailLoading,
      pageBusy,
      loadMoreEntries,
      loadEffective,
      loadMoreEffective,
      scopeLabel,
      scope,
      setScope,
      variableMode,
      setVariableMode,
      setFilter,
      entries,
      setKindFilter,
      effectiveEntries,
      filter,
      kindFilter,
      openImport,
      scopeReadOnly,
      openExport,
      openAdd,
      filtered,
      revealed,
      openSources,
      reveal,
      hideRevealed,
      copyValue,
      openEdit,
      openVault,
      openDelete,
      openOverride,
      openMask,
      filteredEffective,
      callTool,
      openPlan,
      refreshToken,
    } = props;
    const rowHeight = 34;
    const viewport = 360;
    const filtering = Boolean(filter.trim()) || kindFilter !== "all";
    const switchToUserScope = () => {
      setScope?.("user");
      setVariableMode("owned");
      setFilter("");
      setKindFilter("all");
    };
    const userScopeButton =
      scope !== "user"
        ? h(
            "button",
            {
              className: "dsh-env-btn",
              type: "button",
              "data-testid": "os-switch-user-scope",
              title: "无需管理员权限：写入当前用户环境（HKCU）与用户 PATH",
              onClick: switchToUserScope,
            },
            "改用用户作用域（无需管理员）",
          )
        : null;
    const [ownedScroll, setOwnedScroll] = React.useState(0);
    const [effectiveScroll, setEffectiveScroll] = React.useState(0);
    React.useEffect(() => {
      if (
        !pageBusy &&
        variableMode === "effective" &&
        !Array.isArray(data?.effective) &&
        (data?.effectiveCount ?? 0) > 0
      ) {
        void loadEffective();
      }
    }, [variableMode, data?.effective, data?.effectiveCount, loadEffective, pageBusy]);
    const ownedWindow = virtualWindow(filtered.length, ownedScroll, rowHeight, viewport);
    const effectiveWindow = virtualWindow(
      filteredEffective.length,
      effectiveScroll,
      rowHeight,
      viewport,
    );
    const spacer = (height: number, columns: number, key: string) =>
      h(
        "tr",
        { key, "aria-hidden": true },
        h("td", { colSpan: columns, style: { height, padding: 0, border: 0 } }),
      );
    const effectiveMore =
      variableMode === "effective" &&
      data &&
      Array.isArray(data.effective) &&
      (data.effectiveCount ?? 0) > effectiveEntries.length
        ? h(
            "div",
            { className: "dsh-env-banner info", style: { marginTop: "8px" } },
            t("variables.effectiveShown", {
              shown: effectiveEntries.length,
              total: data.effectiveCount ?? effectiveEntries.length,
            }),
            h(
              "button",
              {
                className: "dsh-env-btn",
                style: { marginLeft: "8px" },
                disabled: pageBusy,
                onClick: () => void loadMoreEffective(),
              },
              pageBusy ? t("variables.loadingMore") : t("variables.loadMore"),
            ),
          )
        : null;
    React.useEffect(() => {
      setOwnedScroll(0);
      setEffectiveScroll(0);
    }, [filter, kindFilter, variableMode]);
    return h(
      React.Fragment,
      null,
      h(
        "div",
        { className: "dsh-env-toolbar" },
        h(
          "div",
          { className: "dsh-env-section-title" },
          variableMode === "system" ? t("variables.systemTitle") : `${scopeLabel}变量`,
        ),
        h(
          "div",
          { className: "dsh-env-segment", role: "group", "aria-label": "变量视图" },
          h(
            "button",
            {
              type: "button",
              className: variableMode === "owned" ? "active" : "",
              "aria-pressed": variableMode === "owned",
              onClick: () => {
                setVariableMode("owned");
                setFilter("");
                setKindFilter("all");
              },
            },
            "本作用域",
            h("span", { className: "dsh-env-count" }, String(entries.length)),
          ),
          h(
            "button",
            {
              type: "button",
              className: variableMode === "effective" ? "active" : "",
              "aria-pressed": variableMode === "effective",
              disabled:
                data?.partial === true ||
                (!Array.isArray(data?.effective) && (data?.effectiveCount ?? 0) === 0),
              title: Array.isArray(data?.effective)
                ? "按作用域链合并后的生效环境"
                : (data?.effectiveCount ?? 0) > 0
                  ? "按需加载合并视图"
                  : "当前宿主未提供合并视图",
              onClick: () => {
                setVariableMode("effective");
                setFilter("");
                setKindFilter("all");
                if (!Array.isArray(data?.effective) && (data?.effectiveCount ?? 0) > 0) {
                  void loadEffective();
                }
              },
            },
            "生效值",
            h(
              "span",
              { className: "dsh-env-count" },
              String(
                typeof data?.effectiveCount === "number"
                  ? data.effectiveCount
                  : effectiveEntries.length,
              ),
            ),
          ),
          h(
            "button",
            {
              type: "button",
              className: variableMode === "system" ? "active" : "",
              "aria-pressed": variableMode === "system",
              title: "读取进程、注册表与 shell 中的实际环境，并与当前作用域比较",
              onClick: () => {
                setVariableMode("system");
                setFilter("");
                setKindFilter("all");
              },
            },
            t("os.tab"),
          ),
        ),
        h("span", { className: "dsh-env-muted" }, `revision ${data?.revision ?? 0}`),
        h("span", { style: { flex: 1 } }),
        variableMode === "system"
          ? h(
              "span",
              { className: "dsh-env-muted", "data-testid": "os-scope-hint" },
              t("variables.osScopeHint", { scope: scopeLabel }),
            )
          : h(
              React.Fragment,
              null,
              h(
                "div",
                { style: { position: "relative" } },
                h(
                  "span",
                  { style: { position: "absolute", left: "8px", top: "6px", opacity: 0.55 } },
                  icon("search", 13),
                ),
                h("input", {
                  className: "dsh-env-input",
                  "aria-label": "筛选变量",
                  style: { paddingLeft: "26px", width: "170px" },
                  placeholder: variableMode === "effective" ? "筛选键或来源" : "筛选变量",
                  value: filter,
                  onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
                    setFilter(event.target.value),
                  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
                    if (event.key === "Escape" && filter) {
                      event.preventDefault();
                      setFilter("");
                    }
                  },
                }),
              ),
              h(
                "select",
                {
                  className: "dsh-env-input",
                  "aria-label": "筛选类型",
                  value: kindFilter,
                  onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
                    setKindFilter(event.target.value),
                },
                h("option", { value: "all" }, "全部类型"),
                h("option", { value: "secret" }, "密钥"),
                h("option", { value: "ref" }, "Vault 引用"),
                h("option", { value: "path" }, "PATH"),
                variableMode === "owned" ? h("option", { value: "mask" }, "mask 屏蔽") : null,
              ),
              filtering
                ? h(
                    "button",
                    {
                      className: "dsh-env-btn ghost",
                      type: "button",
                      onClick: () => {
                        setFilter("");
                        setKindFilter("all");
                      },
                      title: "清空筛选",
                    },
                    "清空筛选",
                  )
                : null,
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  onClick: openImport,
                  disabled: scopeReadOnly,
                  title: scopeReadOnly ? "系统作用域只读" : `导入到 ${scopeLabel}`,
                },
                icon("upload", 13),
                "导入",
              ),
              h(
                "button",
                { className: "dsh-env-btn", onClick: openExport },
                icon("download", 13),
                "导出",
              ),
              h(
                "button",
                {
                  className: "dsh-env-btn primary",
                  onClick: openAdd,
                  disabled: scopeReadOnly,
                  title: scopeReadOnly ? "系统作用域只读" : `新增到 ${scopeLabel}`,
                },
                icon("plus", 14),
                "新增",
              ),
            ),
      ),
      variableMode === "owned" &&
        !data?.partial &&
        (data?.entriesTotal ?? 0) > entries.length &&
        entries.length < Math.min(data?.entriesTotal ?? 0, data?.entriesCap ?? 2_000)
        ? h(
            "div",
            { className: "dsh-env-banner info" },
            `已显示 ${entries.length} / ${data?.entriesTotal ?? 0} 条；列表按页加载。`,
            h(
              "button",
              {
                className: "dsh-env-btn",
                style: { marginLeft: "8px" },
                disabled: pageBusy,
                onClick: () => void loadMoreEntries(),
              },
              pageBusy ? "加载中…" : "加载更多",
            ),
          )
        : null,
      variableMode === "owned" &&
        !data?.partial &&
        (data?.entriesTotal ?? 0) > entries.length &&
        entries.length >= (data?.entriesCap ?? entries.length)
        ? h(
            "div",
            { className: "dsh-env-banner info" },
            t("variables.capNote", {
              shown: entries.length,
              total: data?.entriesTotal ?? entries.length,
            }),
          )
        : null,
      data?.partial
        ? h(
            "div",
            { className: "dsh-env-banner info" },
            detailLoading
              ? "总览已显示，变量明细正在后台加载；稍等即可筛选和编辑。"
              : "变量明细未加载，请点击刷新重试。",
          )
        : variableMode === "effective"
          ? h(
              "div",
              { className: "dsh-env-banner info" },
              "生效值按 sys → user → DSH 全局 → Profile → 会话 → 项目 合并；显示来源链，写操作仍落在当前作用域。密钥值需要单独确认显示。",
            )
          : scopeReadOnly
            ? h(
                "div",
                { className: "dsh-env-banner dsh-env-banner-row" },
                h("span", null, "系统作用域是只读的；请切换到用户、Profile 或项目作用域编辑。"),
                userScopeButton
                  ? h("div", { className: "dsh-env-banner-actions" }, userScopeButton)
                  : null,
              )
            : null,
      variableMode === "system"
        ? h(
            "div",
            { className: "dsh-env-banner info", "data-testid": "os-write-target-hint" },
            h(
              "div",
              null,
              t("variables.osWriteTargetHint", {
                scope: scopeLabel,
                sys: scopeLabelOf("sys"),
                user: scopeLabelOf("user"),
              }),
            ),
            userScopeButton
              ? h(
                  "div",
                  { className: "dsh-env-banner-actions", style: { marginTop: "6px" } },
                  userScopeButton,
                )
              : null,
          )
        : null,
      variableMode === "system"
        ? h(OsPanel, { key: scope, scope, callTool, openPlan, refreshToken })
        : variableMode === "owned"
          ? filtered.length
            ? h(
                "div",
                {
                  style: { maxHeight: `${viewport}px`, overflow: "auto" },
                  onScroll: (event: React.UIEvent<HTMLDivElement>) =>
                    setOwnedScroll(event.currentTarget.scrollTop),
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
                    filtered.slice(ownedWindow.start, ownedWindow.end).map((entry) =>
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
                            (entry.masked || entry.kind === "ref") &&
                              revealed[entry.key] === undefined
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
              )
          : !Array.isArray(data?.effective)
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
                        effectiveWindow.start > 0
                          ? spacer(effectiveWindow.top, 5, "effective-top")
                          : null,
                        filteredEffective
                          .slice(effectiveWindow.start, effectiveWindow.end)
                          .map((entry) => {
                            const secret = entry.secret === true || entry.kind === "secret";
                            const rawEntry = entries.find(
                              (row) => row.key.toLowerCase() === entry.key.toLowerCase(),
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
                                  (secret || entry.kind === "ref") &&
                                    revealed[entry.key] === undefined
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
                ),
      effectiveMore,
    );
  };
}
