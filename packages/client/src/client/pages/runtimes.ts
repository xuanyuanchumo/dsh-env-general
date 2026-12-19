import type { RuntimePageProps, Ui } from "../types.js";
import { errorText } from "../types.js";
import { runtimeUseArgs } from "../runtime-use.js";
import { sameUiPath } from "../runtime-paths.js";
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
      callTool,
      openUse,
      notify,
    } = props;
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

    const customizePanel = customizeOpen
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
                h(
                  "div",
                  { className: "dsh-env-runtime", key: row.id },
                  h(
                    "div",
                    { className: "dsh-env-runtime-top" },
                    h(
                      "div",
                      null,
                      h(
                        "div",
                        { className: "dsh-env-runtime-name" },
                        row.displayName || row.id,
                        badge(row.adapter || "native", "path"),
                        row.selected === false ? badge("未选", "path") : null,
                        row.custom ? badge("自定义", "path") : null,
                        row.rootOverride ? badge("根已覆盖", "path") : null,
                        row.envKeyOverride ? badge("变量已覆盖", "path") : null,
                        row.adapterOverride ? badge("安装方式已覆盖", "path") : null,
                        row.locked ? badge(`锁定 ${row.locked}`, "lock") : null,
                        updateBadge(row),
                      ),
                      h(
                        "div",
                        {
                          className: "dsh-env-runtime-meta dsh-env-runtime-root",
                          title: row.root || "未探测到根目录",
                        },
                        row.root || "未探测到根目录",
                      ),
                      row.adapter !== "native" &&
                        row.nativeRoot &&
                        !sameUiPath(row.nativeRoot, row.root)
                        ? h(
                            "div",
                            { className: "dsh-env-runtime-meta dsh-env-runtime-native-root" },
                            "内置下载/回退根：",
                            h(
                              "span",
                              { className: "dsh-env-runtime-root", title: row.nativeRoot },
                              row.nativeRoot,
                            ),
                            (row.nativeInstalled || []).length
                              ? " · " + (row.nativeInstalled || []).length + " 个内置版本"
                              : "",
                          )
                        : null,
                      h(
                        "div",
                        { className: "dsh-env-runtime-meta" },
                        h("span", null, "环境变量"),
                        " " + (row.envKey || "—"),
                        row.envKeyOverride && row.defaultEnvKey
                          ? "（默认 " + row.defaultEnvKey + "）"
                          : "",
                        (row.env || []).length
                          ? ` · ${(row.env || []).map((item: any) => item.key).join(" / ")}`
                          : "",
                        (row.launchers || []).length
                          ? ` · 命令入口 ${(row.launchers || []).map((item: any) => item.name).join(" / ")}`
                          : "",
                        Number(row.pathPriority) > 0 ? ` · PATH 优先 ${row.pathPriority}` : "",
                        (row.sources || []).length
                          ? [" · 版本源：", String((row.sources || []).length)].join("")
                          : " · 无远端版本源",
                      ),
                    ),
                    h(
                      "div",
                      { className: "dsh-env-card-actions" },
                      h(
                        "button",
                        { className: "dsh-env-btn ghost", onClick: () => openVersions(row.id) },
                        "版本",
                      ),
                      h(
                        "button",
                        { className: "dsh-env-btn ghost", onClick: () => openInstall(row.id) },
                        "安装",
                      ),
                      h(
                        "button",
                        {
                          className: "dsh-env-btn ghost",
                          onClick: () => setModal({ kind: "version-sources", runtimeId: row.id }),
                        },
                        "源",
                      ),
                      !row.custom
                        ? h(
                            "button",
                            {
                              className: "dsh-env-btn ghost",
                              onClick: () => setModal({ kind: "runtime-root", row }),
                              title:
                                "配置安装根、安装方式与 Home 环境变量；外部管理器族也支持只读扫描根",
                            },
                            "安装根",
                          )
                        : null,
                    ),
                  ),
                  h(
                    "div",
                    null,
                    h(
                      "div",
                      { className: "dsh-env-muted", style: { marginBottom: "5px" } },
                      "已安装",
                    ),
                    h(
                      "div",
                      { className: "dsh-env-chips" },
                      (row.installed || []).length
                        ? (row.installed || []).map((version: string) => {
                            const builtinFallback =
                              row.adapter !== "native" &&
                              (row.nativeInstalled || []).includes(version);
                            return h(
                              "button",
                              {
                                className:
                                  "dsh-env-chip" +
                                  ((row.scopeVersion || row.active) === version ? " active" : ""),
                                key: version,
                                title: builtinFallback
                                  ? "位于内置下载/回退根，点击使用此版本"
                                  : row.locked === version
                                    ? "已锁定版本"
                                    : "使用此版本",
                                onClick: () =>
                                  setModal({
                                    kind: "confirm",
                                    title: `使用 ${row.id} ${version}`,
                                    message:
                                      row.locked && row.locked !== version
                                        ? `${row.id} 已锁定到 ${row.locked}。切换将显式覆盖锁定，请确认。`
                                        : scope.split(":", 1)[0] === "sys"
                                          ? t("runtimes.confirm.sys", {
                                              envKey: row.envKey,
                                              version,
                                            })
                                          : scope.split(":", 1)[0] === "user"
                                            ? t("runtimes.confirm.user", {
                                                envKey: row.envKey,
                                                version,
                                              })
                                            : t("runtimes.confirm.scope", {
                                                scope,
                                                envKey: row.envKey,
                                                version,
                                              }),
                                    confirmLabel:
                                      row.locked && row.locked !== version ? "覆盖并切换" : "切换",
                                    danger: Boolean(row.locked && row.locked !== version),
                                    onConfirm: async () => {
                                      await callTool(
                                        "runtime_use",
                                        runtimeUseArgs(
                                          row.id,
                                          version,
                                          scope,
                                          Boolean(row.locked && row.locked !== version),
                                        ),
                                      );
                                      planDone(`已切换到 ${row.id} ${version}`);
                                    },
                                  }),
                              },
                              version,
                              builtinFallback
                                ? h("span", { className: "dsh-env-chip-tag" }, "内置")
                                : null,
                            );
                          })
                        : h("span", { className: "dsh-env-muted" }, "尚未安装"),
                    ),
                  ),
                  h(
                    "div",
                    { className: "dsh-env-runtime-foot" },
                    h(
                      "button",
                      {
                        className: "dsh-env-btn",
                        onClick: () => openUse(row),
                        disabled: !(row.installed || []).length,
                      },
                      "使用版本",
                    ),
                    row.scopeVersion || row.active
                      ? h(
                          "span",
                          {
                            className: "dsh-env-muted",
                            title:
                              scope.split(":", 1)[0] === "sys"
                                ? t("runtimes.source.sys")
                                : scope.split(":", 1)[0] === "user"
                                  ? t("runtimes.source.user")
                                  : t("runtimes.source.scope"),
                          },
                          `${t("runtimes.active")} ${row.scopeVersion || row.active}` +
                            (scope.split(":", 1)[0] === "sys"
                              ? t("runtimes.activeSuffix.sys")
                              : scope.split(":", 1)[0] === "user"
                                ? t("runtimes.activeSuffix.user")
                                : ""),
                        )
                      : h("span", { className: "dsh-env-muted" }, "尚未激活"),
                    h(
                      "details",
                      { className: "dsh-env-more" },
                      h("summary", null, "更多"),
                      h(
                        "div",
                        { className: "dsh-env-more-actions" },
                        h(
                          "button",
                          {
                            className: "dsh-env-btn ghost",
                            onClick: () => openLock(row),
                            disabled: !(row.installed || []).length,
                            title: row.locked ? `已锁定 ${row.locked}` : "锁定版本",
                          },
                          icon("lock", 12),
                          row.locked ? "解锁" : "锁定",
                        ),
                        h(
                          "button",
                          {
                            className: "dsh-env-btn ghost",
                            onClick: async () => {
                              if (probingRef.current) return;
                              probingRef.current = row.id;
                              setProbing(row.id);
                              try {
                                const detected = await callTool("runtime_detect", {
                                  runtimeId: row.id,
                                });
                                notify(
                                  detected.found
                                    ? `检测到 ${detected.found}`
                                    : "未检测到可执行文件",
                                );
                              } catch (reason) {
                                notify(errorText(reason), "error");
                              } finally {
                                probingRef.current = "";
                                setProbing("");
                              }
                            },
                            disabled: Boolean(probing),
                          },
                          probing === row.id ? h("span", { className: "dsh-env-spin" }) : null,
                          "探测",
                        ),
                        row.custom
                          ? h(
                              "button",
                              {
                                className: "dsh-env-btn ghost",
                                onClick: () => setModal({ kind: "runtime-add", initial: row }),
                              },
                              "编辑",
                            )
                          : null,
                        row.custom
                          ? h(
                              "button",
                              {
                                className: "dsh-env-btn ghost danger",
                                onClick: () =>
                                  setModal({
                                    kind: "confirm",
                                    title: `注销 ${row.id}`,
                                    message: (row.installed || []).length
                                      ? `该族仍有 ${(row.installed || []).length} 个已安装版本，注销只从插件账本移除，不会删除磁盘文件；确认继续？`
                                      : "注销后不再管理该族，已写入的 PATH 需要单独切换。",
                                    confirmLabel: "注销",
                                    danger: true,
                                    onConfirm: async () => {
                                      await callTool("runtime_unregister", {
                                        runtimeId: row.id,
                                        force: (row.installed || []).length > 0,
                                      });
                                      planDone(`已注销 ${row.id}`);
                                    },
                                  }),
                              },
                              "注销",
                            )
                          : null,
                      ),
                    ),
                  ),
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
