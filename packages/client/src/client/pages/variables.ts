import type { VariablesPageProps, Ui } from "../types.js";
import { renderOwnedVariables } from "./variables-owned-view.js";
import { renderEffectiveVariables } from "./variables-effective-view.js";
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
          ? renderOwnedVariables({
              ui: { React, h, icon, badge, t },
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
            })
          : renderEffectiveVariables({
              ui: { React, h, icon, badge, scopeLabelOf, t },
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
            }),
      effectiveMore,
    );
  };
}
