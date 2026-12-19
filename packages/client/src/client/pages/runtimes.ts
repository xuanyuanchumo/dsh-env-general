import type { RuntimePageProps, Ui } from "../types.js";
import { errorText } from "../types.js";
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
              shownRows.map((row: any) => {
                const activeVersion = activeOf(row);
                const installed: string[] = Array.isArray(row.installed) ? row.installed : [];
                const orderedInstalled =
                  activeVersion && installed.includes(activeVersion)
                    ? [activeVersion, ...installed.filter((item) => item !== activeVersion)]
                    : installed;
                const adapter = row.adapter || "native";
                const nativeInstalled: string[] = Array.isArray(row.nativeInstalled)
                  ? row.nativeInstalled
                  : [];
                const showNativeRoot =
                  adapter !== "native" && row.nativeRoot && !sameUiPath(row.nativeRoot, row.root);
                const extraKeys = (row.env || []).map((item: any) => item.key);
                const launcherNames = (row.launchers || []).map((item: any) => item.name);
                const sourceCount = (row.sources || []).length;
                return h(
                  "div",
                  {
                    className: "dsh-env-runtime" + (activeVersion ? " has-active" : ""),
                    key: row.id,
                    "data-runtime-id": row.id,
                  },
                  h(
                    "div",
                    { className: "dsh-env-runtime-head" },
                    h(
                      "div",
                      { className: "dsh-env-runtime-title" },
                      h(
                        "div",
                        { className: "dsh-env-runtime-name" },
                        h(
                          "span",
                          { className: "dsh-env-runtime-title-text" },
                          row.displayName || row.id,
                        ),
                        row.displayName && row.displayName !== row.id
                          ? h(
                              "code",
                              { className: "dsh-env-runtime-id", title: "运行时 ID" },
                              row.id,
                            )
                          : null,
                        badge(adapter, "path"),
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
                        { className: "dsh-env-runtime-root-line" },
                        h("span", { className: "dsh-env-runtime-field-label" }, "根"),
                        h(
                          "code",
                          {
                            className: "dsh-env-runtime-root",
                            title: row.root || "未探测到根目录",
                          },
                          row.root || "未探测到根目录",
                        ),
                      ),
                      showNativeRoot
                        ? h(
                            "div",
                            { className: "dsh-env-runtime-root-line" },
                            h("span", { className: "dsh-env-runtime-field-label" }, "回退"),
                            h(
                              "code",
                              { className: "dsh-env-runtime-root", title: row.nativeRoot },
                              row.nativeRoot,
                            ),
                            nativeInstalled.length
                              ? h(
                                  "span",
                                  { className: "dsh-env-runtime-inline-note" },
                                  t("runtimes.nativeVersionCount", {
                                    count: nativeInstalled.length,
                                  }),
                                )
                              : null,
                          )
                        : null,
                      h(
                        "div",
                        { className: "dsh-env-runtime-tags" },
                        h(
                          "span",
                          {
                            className: "dsh-env-runtime-tag",
                            title: "激活时写入的 Home 环境变量",
                          },
                          h("span", { className: "dsh-env-runtime-tag-label" }, "环境变量"),
                          h("code", { className: "dsh-env-runtime-tag-value" }, row.envKey || "—"),
                          row.envKeyOverride && row.defaultEnvKey
                            ? h(
                                "span",
                                { className: "dsh-env-runtime-tag-note" },
                                t("runtimes.defaultEnvKeyNote", { envKey: row.defaultEnvKey }),
                              )
                            : null,
                        ),
                        extraKeys.length
                          ? h(
                              "span",
                              {
                                className: "dsh-env-runtime-tag",
                                title: "激活时同时写入的附加变量",
                              },
                              h("span", { className: "dsh-env-runtime-tag-label" }, "附加"),
                              h(
                                "span",
                                { className: "dsh-env-runtime-tag-value" },
                                extraKeys.join(" / "),
                              ),
                            )
                          : null,
                        launcherNames.length
                          ? h(
                              "span",
                              { className: "dsh-env-runtime-tag", title: "安装后生成的命令入口" },
                              h("span", { className: "dsh-env-runtime-tag-label" }, "命令"),
                              h(
                                "span",
                                { className: "dsh-env-runtime-tag-value" },
                                launcherNames.join(" / "),
                              ),
                            )
                          : null,
                        Number(row.pathPriority) > 0
                          ? h(
                              "span",
                              { className: "dsh-env-runtime-tag", title: "受管 PATH 顺序权重" },
                              h("span", { className: "dsh-env-runtime-tag-label" }, "PATH 优先"),
                              h(
                                "span",
                                { className: "dsh-env-runtime-tag-value" },
                                String(row.pathPriority),
                              ),
                            )
                          : null,
                        h(
                          "span",
                          { className: "dsh-env-runtime-tag", title: "远端版本索引源数量" },
                          h("span", { className: "dsh-env-runtime-tag-label" }, "版本源"),
                          h(
                            "span",
                            { className: "dsh-env-runtime-tag-value" },
                            sourceCount ? String(sourceCount) : "无远端",
                          ),
                        ),
                      ),
                    ),
                  ),
                  h(
                    "div",
                    { className: "dsh-env-runtime-version-panel" },
                    h(
                      "div",
                      { className: "dsh-env-runtime-version-head" },
                      h("span", { className: "dsh-env-runtime-version-label" }, "当前版本"),
                      activeVersion
                        ? h(
                            "span",
                            {
                              className: "dsh-env-runtime-active",
                              title: activeSourceTitle(),
                            },
                            h(
                              "span",
                              { className: "dsh-env-runtime-active-version" },
                              activeVersion,
                            ),
                            h(
                              "span",
                              { className: "dsh-env-runtime-active-source" },
                              activeSourceLabel(),
                            ),
                          )
                        : h("span", { className: "dsh-env-runtime-inactive" }, "尚未激活"),
                      h(
                        "button",
                        {
                          className: "dsh-env-btn",
                          type: "button",
                          onClick: () => openUse(row),
                          disabled: !installed.length,
                          title: installed.length ? "选择并切换版本" : "请先安装版本",
                        },
                        "使用版本",
                      ),
                    ),
                    installed.length
                      ? h(
                          "div",
                          { className: "dsh-env-runtime-installed" },
                          h(
                            "div",
                            { className: "dsh-env-runtime-installed-label" },
                            "已安装",
                            h("span", { className: "dsh-env-count" }, String(installed.length)),
                            h(
                              "span",
                              { className: "dsh-env-runtime-inline-note" },
                              "点击版本可直接切换",
                            ),
                          ),
                          h(
                            "div",
                            { className: "dsh-env-chips dsh-env-version-chips" },
                            orderedInstalled.map((version: string) => {
                              const isActive = activeVersion === version;
                              const builtinFallback =
                                adapter !== "native" && nativeInstalled.includes(version);
                              return h(
                                "button",
                                {
                                  className:
                                    "dsh-env-chip dsh-env-version-chip" +
                                    (isActive ? " active" : ""),
                                  key: version,
                                  type: "button",
                                  "aria-pressed": isActive,
                                  title: isActive
                                    ? t("runtimes.activeChipTitle", { version })
                                    : builtinFallback
                                      ? "位于内置下载/回退根，点击使用此版本"
                                      : row.locked === version
                                        ? "已锁定版本，点击使用此版本"
                                        : "点击使用此版本",
                                  onClick: () => openUse(row, version),
                                },
                                version,
                                isActive
                                  ? h("span", { className: "dsh-env-chip-tag active" }, "当前")
                                  : null,
                                builtinFallback
                                  ? h("span", { className: "dsh-env-chip-tag" }, "内置")
                                  : null,
                              );
                            }),
                          ),
                        )
                      : h(
                          "div",
                          { className: "dsh-env-runtime-installed-empty" },
                          h("span", { className: "dsh-env-muted" }, "尚未安装任何版本"),
                          h(
                            "button",
                            {
                              className: "dsh-env-link",
                              type: "button",
                              onClick: () => openInstall(row.id),
                            },
                            "安装版本",
                          ),
                        ),
                  ),
                  h(
                    "div",
                    { className: "dsh-env-runtime-actionsbar" },
                    h(
                      "div",
                      { className: "dsh-env-card-actions" },
                      h(
                        "button",
                        {
                          className: "dsh-env-btn ghost",
                          type: "button",
                          onClick: () => openVersions(row.id),
                        },
                        "版本",
                      ),
                      h(
                        "button",
                        {
                          className: "dsh-env-btn ghost",
                          type: "button",
                          onClick: () => openInstall(row.id),
                        },
                        "安装",
                      ),
                      h(
                        "button",
                        {
                          className: "dsh-env-btn ghost",
                          type: "button",
                          onClick: () => setModal({ kind: "version-sources", runtimeId: row.id }),
                        },
                        "源",
                      ),
                      !row.custom
                        ? h(
                            "button",
                            {
                              className: "dsh-env-btn ghost",
                              type: "button",
                              onClick: () => setModal({ kind: "runtime-root", row }),
                              title:
                                "配置安装根、安装方式与 Home 环境变量；外部管理器族也支持只读扫描根",
                            },
                            "安装根",
                          )
                        : null,
                    ),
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
                            type: "button",
                            onClick: () => openLock(row),
                            disabled: !installed.length,
                            title: row.locked ? `已锁定 ${row.locked}` : "锁定版本",
                          },
                          icon("lock", 12),
                          row.locked ? "解锁" : "锁定",
                        ),
                        h(
                          "button",
                          {
                            className: "dsh-env-btn ghost",
                            type: "button",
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
                                type: "button",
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
                                type: "button",
                                onClick: () =>
                                  setModal({
                                    kind: "confirm",
                                    title: `注销 ${row.id}`,
                                    message: installed.length
                                      ? t("runtimes.unregisterWithInstalled", {
                                          count: installed.length,
                                        })
                                      : "注销后不再管理该族，已写入的 PATH 需要单独切换。",
                                    confirmLabel: "注销",
                                    danger: true,
                                    onConfirm: async () => {
                                      await callTool("runtime_unregister", {
                                        runtimeId: row.id,
                                        force: installed.length > 0,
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
                );
              }),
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
