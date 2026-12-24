import type { RuntimePageProps, Ui } from "../types.js";
import { renderRuntimeCard } from "./runtimes-card-view.js";
import { renderRuntimesCustomizePanel } from "./runtimes-customize-panel.js";
import { moveListItem, normalizedRuntimeOrder, orderRuntimeRows } from "../ui-prefs.js";
import type { RuntimePrefs } from "../ui-prefs.js";

export function createRuntimePage(ui: Ui) {
  const { React, h, icon, badge, useState, t } = ui;
  return function RuntimePage(props: RuntimePageProps) {
    const {
      data,
      runtimeQuery,
      visibleRuntimes,
      runtimeFilter,
      setRuntimeFilter,
      runtimePrefs,
      setRuntimePrefs,
      resetRuntimePrefs,
      runUpdateCheck,
      updateBusy,
      setModal,
      updateReport,
      updateTime,
      updateCounts,
      updateBadge,
      openVersions,
      openInstall,
      openLock,
      planDone,
      scope,
      setScope,
      callTool,
      openUse,
      notify,
    } = props;
    const scopeKind = scope.split(":", 1)[0];
    const activeOf = (row: any): string | undefined => row.scopeVersion || row.active;
    const activeSourceLabel = (): string =>
      scopeKind === "sys" ? "系统环境" : scopeKind === "user" ? "用户环境" : "当前作用域";
    const activeSourceTitle = (): string =>
      scopeKind === "sys"
        ? t("runtimes.source.sys")
        : scopeKind === "user"
          ? t("runtimes.source.user")
          : t("runtimes.source.scope");
    const [installedFilter, setInstalledFilter] = useState("all");
    const [customizeOpen, setCustomizeOpen] = useState(false);
    const [probing, setProbing] = useState("");
    const probingRef = React.useRef("");
    const allRows = data?.runtimes || [];
    const orderedRows = orderRuntimeRows(visibleRuntimes, runtimePrefs.order);
    const filteredRows = orderedRows.filter((row: any) => {
      const count = (row.installed || []).length;
      if (installedFilter === "installed") return count > 0;
      if (installedFilter === "empty") return count === 0;
      return true;
    });
    const shownRows = filteredRows.filter((row: any) => !runtimePrefs.hidden.includes(row.id));
    const hiddenCount = allRows.filter((row: any) => runtimePrefs.hidden.includes(row.id)).length;
    const installedCount = allRows.filter((row: any) => (row.installed || []).length > 0).length;
    const emptyCount = allRows.length - installedCount;
    const updatePrefs = (patch: Partial<RuntimePrefs>) =>
      setRuntimePrefs({ ...runtimePrefs, ...patch });
    const normalizedOrder = normalizedRuntimeOrder(allRows, runtimePrefs.order);
    const toggleRuntimeHidden = (id: string) => {
      const hidden = runtimePrefs.hidden.includes(id);
      updatePrefs({
        hidden: hidden
          ? runtimePrefs.hidden.filter((item) => item !== id)
          : [...runtimePrefs.hidden, id],
      });
    };
    const moveRuntime = (id: string, delta: number) => {
      const index = normalizedOrder.indexOf(id);
      if (index < 0) return;
      updatePrefs({ order: moveListItem(normalizedOrder, index, delta) });
    };
    const updateFailures = (updateReport?.runtimes || []).filter(
      (row: any) => row.status === "unavailable",
    );
    const filterButton = (id: string, label: string, count: number) =>
      h(
        "button",
        {
          type: "button",
          className: installedFilter === id ? "active" : "",
          "aria-pressed": installedFilter === id,
          onClick: () => setInstalledFilter(id),
        },
        label,
        h("span", { className: "dsh-env-count" }, String(count)),
      );

    const customizePanel = renderRuntimesCustomizePanel({
      ui: { h },
      customizeOpen,
      setCustomizeOpen,
      resetRuntimePrefs,
      runtimePrefs,
      updatePrefs,
      allRows,
      normalizedOrder,
      toggleRuntimeHidden,
      moveRuntime,
    });

    return h(
      React.Fragment,
      null,
      h(
        React.Fragment,
        null,
        h(
          "div",
          { className: "dsh-env-section dsh-env-runtime-toolbar" },
          h("div", { className: "dsh-env-section-title" }, "运行时与版本"),
          h(
            "span",
            { className: "dsh-env-muted" },
            runtimeQuery || hiddenCount
              ? `${shownRows.length} / ${allRows.length} 个运行时族`
              : `${allRows.length} 个运行时族`,
          ),
          hiddenCount
            ? h(
                "span",
                { className: "dsh-env-muted" },
                "已隐藏 ",
                h("span", { className: "dsh-env-count" }, String(hiddenCount)),
              )
            : null,
          h(
            "div",
            { className: "dsh-env-segment", role: "group", "aria-label": "按安装状态筛选" },
            filterButton("all", "全部", allRows.length),
            filterButton("installed", "已安装", installedCount),
            filterButton("empty", "未安装", emptyCount),
          ),
          h("input", {
            className: "dsh-env-input",
            style: { maxWidth: "180px" },
            value: runtimeFilter,
            placeholder: "搜索 id / 名称 / 适配器",
            "aria-label": "搜索运行时",
            onChange: (event: any) => setRuntimeFilter(event.target.value),
            onKeyDown: (event: any) => {
              if (event.key === "Escape" && runtimeFilter) {
                event.preventDefault();
                setRuntimeFilter("");
              }
            },
          }),
          runtimeQuery
            ? h(
                "button",
                {
                  className: "dsh-env-link",
                  onClick: () => setRuntimeFilter(""),
                  title: "清除运行时搜索",
                },
                "清除",
              )
            : null,
        ),
        h(
          "div",
          { className: "dsh-env-toolbar dsh-env-runtime-actions" },
          h(
            "button",
            {
              className: "dsh-env-link",
              onClick: runUpdateCheck,
              disabled: updateBusy,
              title: "批量读取版本索引，只检查不安装",
            },
            updateBusy ? h("span", { className: "dsh-env-spin" }) : icon("refresh", 12),
            updateBusy ? "检查中…" : "检查更新",
          ),
          h(
            "button",
            {
              className: "dsh-env-link",
              onClick: () => setModal({ kind: "runtime-select", runtimes: allRows }),
            },
            "自选配置",
          ),
          h(
            "button",
            { className: "dsh-env-link", onClick: () => setModal({ kind: "runtime-add" }) },
            "新增自定义",
          ),
          h(
            "button",
            {
              className: "dsh-env-link",
              onClick: () =>
                setModal({
                  kind: "runtime-import",
                  cwd: data?.activeProject?.cwd || data?.projects?.[0]?.origin || "",
                }),
              title: "只读扫描项目版本文件，预览后应用已安装版本",
            },
            "导入项目版本",
          ),
          h(
            "button",
            {
              className: "dsh-env-link",
              onClick: () =>
                setModal({
                  kind: "runtime-lockfile",
                  cwd: data?.activeProject?.cwd || data?.projects?.[0]?.origin || "",
                }),
              title: "导出、校验或应用跨机器可复现的运行时锁文件",
            },
            "锁文件",
          ),
          h(
            "span",
            {
              className: "dsh-env-muted dsh-env-runtime-permission-note",
              title:
                "运行时安装根默认位于用户目录；project / session / profile / dshGlobal / user 作用域均无需管理员权限。仅 sys 作用域写入 HKLM 需要管理员权限与机器级写入开关。",
            },
            "安装与切换无需管理员权限",
          ),
          h("span", { style: { flex: 1 } }),
          h(
            "button",
            {
              className: "dsh-env-btn ghost",
              type: "button",
              "aria-expanded": customizeOpen,
              onClick: () => setCustomizeOpen(!customizeOpen),
            },
            icon("wrench", 13),
            customizeOpen ? "完成" : "自定义界面",
          ),
        ),
      ),
      customizePanel,
      scopeKind === "sys"
        ? h(
            "div",
            {
              className: "dsh-env-banner info dsh-env-runtime-scope-hint",
              "data-testid": "runtime-sys-scope-hint",
            },
            h(
              "span",
              null,
              "当前切换目标为系统作用域（sys）：写入 HKLM 需要管理员权限并开启机器级写入。无需管理员权限时，可改用用户作用域（仅当前用户）或项目 / 会话 / Profile / DSH 全局作用域。",
            ),
            h(
              "div",
              { className: "dsh-env-banner-actions" },
              h(
                "button",
                {
                  className: "dsh-env-btn",
                  type: "button",
                  onClick: () => setScope?.("user"),
                },
                "改用用户作用域（无需管理员）",
              ),
            ),
          )
        : scopeKind === "user"
          ? h(
              "div",
              {
                className: "dsh-env-banner info dsh-env-runtime-scope-hint",
                "data-testid": "runtime-user-scope-hint",
              },
              "用户作用域写入当前用户环境（HKCU）与用户 PATH，无需管理员权限。",
            )
          : null,
      updateReport
        ? h(
            "div",
            { className: "dsh-env-banner" },
            `更新检查 ${updateTime}：`,
            badge(`${updateCounts.update} 可更新`, updateCounts.update ? "warn" : "success"),
            badge(`${updateCounts.available} 可安装`, "path"),
            badge(`${updateCounts.current} 已最新`, "success"),
            updateCounts.unavailable
              ? badge(`${updateCounts.unavailable} 检查失败`, "error")
              : null,
            updateFailures.length
              ? updateFailures.map((row: any) =>
                  h(
                    "div",
                    {
                      key: row.runtimeId,
                      className: "dsh-env-muted",
                      style: {
                        marginTop: "4px",
                        lineHeight: "1.5",
                        display: "flex",
                        gap: "6px",
                        flexWrap: "wrap",
                      },
                    },
                    h("span", { className: "dsh-env-key" }, row.runtimeId),
                    h("span", null, row.warning || "版本索引不可用"),
                  ),
                )
              : null,
          )
        : null,
      allRows.length
        ? shownRows.length
          ? h(
              "div",
              {
                className:
                  (runtimePrefs.mode === "list" ? "dsh-env-runtime-list" : "dsh-env-runtime-grid") +
                  (runtimePrefs.compact ? " dsh-env-compact" : ""),
              },
              shownRows.map((row: any) =>
                renderRuntimeCard(
                  { h, icon, badge, t },
                  {
                    activeOf,
                    activeSourceLabel,
                    activeSourceTitle,
                    updateBadge,
                    openVersions,
                    openInstall,
                    openLock,
                    openUse,
                    setModal,
                    planDone,
                    callTool,
                    notify,
                    probing,
                    probingRef,
                    setProbing,
                  },
                  row,
                ),
              ),
            )
          : h(
              "div",
              { className: "dsh-env-empty" },
              allRows.length && hiddenCount === allRows.length
                ? "所有运行时卡片已隐藏，可在「自定义界面」中恢复显示。"
                : "没有匹配的运行时。",
            )
        : h("div", { className: "dsh-env-empty" }, "没有运行时数据。"),
    );
  };
}
