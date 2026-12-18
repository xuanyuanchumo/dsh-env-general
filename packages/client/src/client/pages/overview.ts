import type { ProjectView } from "../contracts.js";
import type { OverviewPageProps, Ui } from "../types.js";
import { errorText } from "../types.js";
import { sameUiPath } from "../runtime-paths.js";
import { moveListItem } from "../ui-prefs.js";
import type { OverviewMetricId, OverviewPrefs, OverviewSectionId } from "../ui-prefs.js";

export function createOverviewPage(ui: Ui) {
  const { React, h, icon, badge, formatTime, t, useState, scopeLabelOf } = ui;
  return function OverviewPage(props: OverviewPageProps) {
    const {
      data,
      detailLoading,
      scopes,
      selectedRuntimes,
      installedCount,
      effectiveEntries,
      errors,
      warnings,
      diagnostics,
      runtimeRows,
      overviewPrefs,
      setOverviewPrefs,
      resetOverviewPrefs,
      setModal,
      setTab,
      setVariableMode,
      setFilter,
      setKindFilter,
      openVersions,
      openInstall,
      openProject,
      openScope,
      callTool,
      notify,
      load,
      osStatus,
      osStatusError,
      osStatusExhausted,
      reloadOsStatus,
    } = props;
    const [projectBusy, setProjectBusy] = useState("");
    const [pendingDelete, setPendingDelete] = useState("");
    const [customizeOpen, setCustomizeOpen] = useState(false);
    const [jobBusy, setJobBusy] = useState("");
    const [jobsExpanded, setJobsExpanded] = useState(false);
    const navigateMetric = (id: OverviewMetricId) => {
      if (id === "effective") {
        setVariableMode("effective");
        setFilter("");
        setKindFilter("all");
        setTab("variables");
      } else if (id === "system") {
        setVariableMode("system");
        setFilter("");
        setKindFilter("all");
        setTab("variables");
      } else if (id === "diagnostics") {
        setTab("diagnostics");
      } else if (id === "snapshots") {
        setTab("snapshots");
      } else {
        setTab("runtimes");
      }
    };
    const cardProps = (id: OverviewMetricId) => ({
      className: "dsh-env-card dsh-env-card-link",
      title: t("点击查看"),
      onClick: () => navigateMetric(id),
    });
    const metricHeader = (id: OverviewMetricId, iconName: string, label: string) =>
      h(
        "div",
        { className: "dsh-env-metric-head" },
        h("div", { className: "dsh-env-metric-label" }, icon(iconName, 14), label),
        h(
          "button",
          {
            type: "button",
            className: "dsh-env-metric-jump",
            title: t("点击查看"),
            "aria-label": label + " · " + t("点击查看"),
            onClick: (event: any) => {
              event.stopPropagation();
              navigateMetric(id);
            },
          },
          "→",
        ),
      );
    const runJob = async (jobId: string, action: "cancel" | "retry") => {
      if (!jobId) return;
      setJobBusy(jobId + ":" + action);
      try {
        await callTool("runtime_job", {
          action,
          jobId,
          ...(action === "cancel" ? { reason: "cancel from overview panel" } : {}),
        });
        notify(action === "cancel" ? "已请求取消后台任务" : "已重试后台任务");
        await load();
      } catch (reason) {
        notify(errorText(reason), "error");
      } finally {
        setJobBusy("");
      }
    };
    const updateOverview = (patch: Partial<OverviewPrefs>) =>
      setOverviewPrefs({ ...overviewPrefs, ...patch });
    const toggleMetric = (id: OverviewMetricId) => {
      const visible = overviewPrefs.metrics.includes(id);
      updateOverview({
        metrics: visible
          ? overviewPrefs.metrics.filter((item) => item !== id)
          : [...overviewPrefs.metrics, id],
      });
    };
    const toggleSection = (id: OverviewSectionId) => {
      const visible = overviewPrefs.sections.includes(id);
      updateOverview({
        sections: visible
          ? overviewPrefs.sections.filter((item) => item !== id)
          : [...overviewPrefs.sections, id],
      });
    };
    const toggleCollapsed = (id: OverviewSectionId) => {
      const collapsed = overviewPrefs.collapsed.includes(id);
      updateOverview({
        collapsed: collapsed
          ? overviewPrefs.collapsed.filter((item) => item !== id)
          : [...overviewPrefs.collapsed, id],
      });
    };
    const removeProject = async (row: ProjectView) => {
      setProjectBusy(row.id);
      try {
        await callTool("env_project", {
          action: "remove",
          name: row.id.replace(/^project:/u, ""),
          force: true,
        });
        setPendingDelete("");
        notify(`已删除项目 ${row.id.replace(/^project:/u, "")} 及其变量`);
        await load();
      } catch (reason) {
        notify(errorText(reason), "error");
      } finally {
        setProjectBusy("");
      }
    };
    const runProject = async (row: ProjectView, deactivate: boolean) => {
      if (!deactivate && !row.origin) {
        notify("项目根目录为空，无法激活", "error");
        return;
      }
      setProjectBusy(row.id);
      try {
        if (deactivate) {
          await callTool("env_project", { action: "deactivate" });
          notify("已取消项目激活");
          await load();
        } else {
          const preview = await callTool("env_project", {
            action: "preview",
            cwd: row.origin,
          });
          if (!preview?.found) {
            notify(`未在 ${row.origin} 找到 .dshenv.toml，请先添加项目标记文件`, "error");
            return;
          }
          setModal({ kind: "project-activate", preview, title: `激活 ${row.id}` });
        }
      } catch (reason) {
        notify(errorText(reason), "error");
      } finally {
        setProjectBusy("");
      }
    };
    const pending = data?.partial === true && detailLoading;
    const pendingValue = h("span", { className: "dsh-env-muted" }, "…");
    const pendingHint = (text: string) => h("div", { className: "dsh-env-metric-hint" }, text);
    const osScan = osStatus?.scan;
    const osScanning =
      !osScan || osScan.state === "idle" || osScan.state === "scanning" || osScan.refreshing;
    const osHint = osStatusError
      ? `状态不可用：${osStatusError}`
      : osStatusExhausted
        ? t("overview.os.polling")
        : !osScan
          ? osStatus
            ? "当前宿主未提供扫描状态"
            : "启动扫描中…"
          : osScan.state === "error"
            ? `扫描失败：${osScan.error || "部分系统域不可读"}`
            : osScan.state === "idle" || osScan.state === "scanning"
              ? "正在扫描系统环境…"
              : osScan.state === "degraded"
                ? `${osScan.unavailable} 个域不可读 · 已读取 ${osScan.entries} 项`
                : osScan.stale
                  ? `缓存于 ${osScan.finishedAt ? formatTime(osScan.finishedAt) : "较早时间"}，正在刷新…`
                  : `${osScan.entries} 项 · ${osScan.finishedAt ? formatTime(osScan.finishedAt) : "已扫描"}`;

    const effectiveLoaded = Array.isArray(data?.effective);
    const hasEffectiveCount = typeof data?.effectiveCount === "number";
    const effectiveTotal = hasEffectiveCount
      ? (data?.effectiveCount as number)
      : effectiveLoaded
        ? effectiveEntries.length
        : scopes.reduce((n: number, s) => n + (s.count || 0), 0);
    const metricCards: Record<OverviewMetricId, any> = {
      effective: h(
        "div",
        cardProps("effective"),
        metricHeader("effective", "layers", "生效变量"),
        h("div", { className: "dsh-env-metric-value" }, String(effectiveTotal)),
        h(
          "div",
          { className: "dsh-env-metric-hint" },
          hasEffectiveCount || effectiveLoaded
            ? hasEffectiveCount && effectiveLoaded && effectiveEntries.length < effectiveTotal
              ? t("overview.effectivePartial", {
                  shown: effectiveEntries.length,
                  total: effectiveTotal,
                })
              : "当前作用域跨层合并"
            : "六个作用域合计",
        ),
      ),
      runtimes: h(
        "div",
        cardProps("runtimes"),
        metricHeader("runtimes", "box", "运行时"),
        h(
          "div",
          { className: "dsh-env-metric-value" },
          pending ? pendingValue : String(selectedRuntimes.length),
        ),
        pending
          ? pendingHint("正在加载运行时…")
          : h(
              "div",
              { className: "dsh-env-metric-hint" },
              `${installedCount} 个已安装版本${runtimeRows.length > selectedRuntimes.length ? ` · ${runtimeRows.length - selectedRuntimes.length} 个未选` : ""}`,
            ),
      ),
      system: h(
        "div",
        cardProps("system"),
        metricHeader("system", "terminal", "系统环境"),
        h(
          "div",
          { className: "dsh-env-metric-value" },
          osScan ? `${osScan.available}/${osScan.total}` : "…",
        ),
        h(
          "div",
          { className: "dsh-env-metric-hint", title: osHint },
          osScanning && !osStatus ? "启动扫描中…" : osScan?.state === "error" ? "扫描失败" : osHint,
          (osStatusError || osStatusExhausted || osScan?.state === "error") &&
            h(
              "button",
              {
                className: "dsh-env-link",
                style: { marginLeft: "6px" },
                onClick: (event: any) => {
                  event.stopPropagation();
                  void reloadOsStatus();
                },
                onKeyDown: (event: any) => event.stopPropagation(),
              },
              t("overview.os.retry"),
            ),
        ),
      ),
      diagnostics: h(
        "div",
        cardProps("diagnostics"),
        metricHeader("diagnostics", "alert", "诊断"),
        h(
          "div",
          { className: "dsh-env-metric-value" },
          pending ? pendingValue : String(errors + warnings),
        ),
        pending
          ? pendingHint("正在加载诊断…")
          : h(
              "div",
              { className: "dsh-env-metric-hint" },
              errors ? `${errors} 个错误` : warnings ? `${warnings} 个警告` : "没有阻塞项",
            ),
      ),
      snapshots: h(
        "div",
        cardProps("snapshots"),
        metricHeader("snapshots", "clock", "快照"),
        h(
          "div",
          { className: "dsh-env-metric-value" },
          pending
            ? pendingValue
            : String(
                (data?.snapshots || []).filter(
                  (row: any) => row.scope === (data?.selectedScope || ""),
                ).length,
              ),
        ),
        pending
          ? pendingHint("正在加载快照…")
          : h("div", { className: "dsh-env-metric-hint" }, "可回滚的历史版本"),
      ),
    };

    const metricLabel: Record<OverviewMetricId, string> = {
      effective: "生效变量",
      runtimes: "运行时",
      system: "系统环境",
      diagnostics: "诊断",
      snapshots: "快照",
    };
    const sectionLabel: Record<OverviewSectionId, string> = {
      runtimes: "运行时概览",
      projects: "项目作用域",
      jobs: "后台任务",
      diagnostics: "最近诊断",
      journal: "最近变更",
    };
    const customizeRow = (
      key: string,
      label: string,
      visible: boolean,
      index: number,
      total: number,
      onToggle: () => void,
      onMove: (delta: number) => void,
    ) =>
      h(
        "div",
        { className: "dsh-env-customize-row", key },
        h(
          "label",
          { className: "dsh-env-check" },
          h("input", { type: "checkbox", checked: visible, onChange: onToggle }),
          label,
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
              onClick: () => onMove(-1),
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
              disabled: index >= total - 1,
              onClick: () => onMove(1),
            },
            "↓",
          ),
        ),
      );

    const customizePanel = customizeOpen
      ? h(
          "div",
          { className: "dsh-env-customize" },
          h(
            "div",
            { className: "dsh-env-customize-head" },
            h("div", { className: "dsh-env-section-title" }, "总览界面自定义"),
            h(
              "div",
              { className: "dsh-env-customize-actions" },
              h(
                "button",
                {
                  className: "dsh-env-link",
                  type: "button",
                  onClick: () => resetOverviewPrefs(),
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
            "label",
            { className: "dsh-env-check", style: { marginBottom: "10px" } },
            h("input", {
              type: "checkbox",
              checked: overviewPrefs.compact,
              onChange: (event: any) => updateOverview({ compact: event.target.checked }),
            }),
            "紧凑模式",
          ),
          h(
            "div",
            { className: "dsh-env-customize-group" },
            h("div", { className: "dsh-env-customize-label" }, "指标卡片"),
            overviewPrefs.metrics.map((id, index) =>
              customizeRow(
                "metric-" + id,
                metricLabel[id],
                true,
                index,
                overviewPrefs.metrics.length,
                () => toggleMetric(id),
                (delta) =>
                  updateOverview({
                    metrics: moveListItem(overviewPrefs.metrics, index, delta),
                  }),
              ),
            ),
            OVERVIEW_ALL_METRICS.filter((id) => !overviewPrefs.metrics.includes(id)).map((id) =>
              customizeRow(
                "metric-" + id,
                metricLabel[id],
                false,
                0,
                1,
                () => toggleMetric(id),
                () => {},
              ),
            ),
          ),
          h(
            "div",
            { className: "dsh-env-customize-group" },
            h("div", { className: "dsh-env-customize-label" }, "显示分区"),
            overviewPrefs.sections.map((id, index) =>
              customizeRow(
                "section-" + id,
                sectionLabel[id],
                true,
                index,
                overviewPrefs.sections.length,
                () => toggleSection(id),
                (delta) =>
                  updateOverview({
                    sections: moveListItem(overviewPrefs.sections, index, delta),
                  }),
              ),
            ),
            OVERVIEW_ALL_SECTIONS.filter((id) => !overviewPrefs.sections.includes(id)).map((id) =>
              customizeRow(
                "section-" + id,
                sectionLabel[id],
                false,
                0,
                1,
                () => toggleSection(id),
                () => {},
              ),
            ),
          ),
        )
      : null;

    const sectionHeader = (id: OverviewSectionId, actions: any) => {
      const collapsed = overviewPrefs.collapsed.includes(id);
      return h(
        "div",
        { className: "dsh-env-section" },
        h(
          "div",
          { className: "dsh-env-section-title" },
          h(
            "button",
            {
              className: "dsh-env-btn ghost dsh-env-collapse-btn",
              type: "button",
              title: collapsed ? "展开分区" : "收起分区",
              "aria-label": collapsed ? "展开分区" : "收起分区",
              "aria-expanded": !collapsed,
              onClick: () => toggleCollapsed(id),
            },
            collapsed ? "▸" : "▾",
          ),
          sectionLabel[id],
        ),
        actions,
      );
    };
    const isCollapsed = (id: OverviewSectionId) => overviewPrefs.collapsed.includes(id);

    const runtimeSectionBody = selectedRuntimes.length
      ? h(
          "div",
          { className: "dsh-env-runtime-grid" },
          selectedRuntimes.map((row) =>
            h(
              "div",
              { className: "dsh-env-runtime", key: row.id },
              h(
                "div",
                { className: "dsh-env-runtime-top" },
                h(
                  "div",
                  { className: "dsh-env-runtime-name" },
                  row.displayName || row.id,
                  badge(row.adapter || "native", "path"),
                  row.envKeyOverride ? badge("变量已覆盖", "path") : null,
                  row.locked ? badge(`锁定 ${row.locked}`, "lock") : null,
                ),
                h(
                  "div",
                  { className: "dsh-env-card-actions" },
                  h(
                    "button",
                    { className: "dsh-env-link", onClick: () => openVersions(row.id) },
                    "版本",
                  ),
                  h(
                    "button",
                    { className: "dsh-env-link", onClick: () => openInstall(row.id) },
                    "安装",
                  ),
                ),
              ),
              h(
                "div",
                {
                  className: "dsh-env-muted dsh-env-runtime-root",
                  title: row.root || "未探测到根目录",
                },
                row.root || "未探测到根目录",
              ),
              row.adapter !== "native" && row.nativeRoot && !sameUiPath(row.nativeRoot, row.root)
                ? h(
                    "div",
                    {
                      className: "dsh-env-muted dsh-env-runtime-root dsh-env-runtime-native-root",
                      title: row.nativeRoot,
                    },
                    "内置下载/回退根：" +
                      row.nativeRoot +
                      ((row.nativeInstalled || []).length
                        ? " · " + (row.nativeInstalled || []).length + " 个内置版本"
                        : ""),
                  )
                : null,
              h("div", { className: "dsh-env-runtime-meta" }, h("span", null, row.envKey || "—")),
              h(
                "div",
                { className: "dsh-env-chips" },
                (row.installed || []).slice(0, 8).map((version: string) =>
                  h(
                    "span",
                    {
                      className:
                        "dsh-env-chip" +
                        ((row.scopeVersion || row.active) === version ? " active" : ""),
                      key: version,
                    },
                    version,
                  ),
                ),
                (row.installed || []).length === 0
                  ? h("span", { className: "dsh-env-muted" }, "尚未安装")
                  : null,
              ),
            ),
          ),
        )
      : h(
          "div",
          { className: "dsh-env-empty" },
          pending
            ? "正在加载运行时…"
            : runtimeRows.length
              ? "未选择运行环境。点击「自选配置」勾选需要管理的运行时。"
              : "运行时服务尚未返回数据。",
        );

    const projectSectionBody = h(
      React.Fragment,
      null,
      data?.activeProject
        ? h(
            "div",
            { className: "dsh-env-muted", style: { marginBottom: "6px" } },
            "当前项目：",
            badge(data.activeProject.scope.replace(/^project:/u, ""), "success"),
            h("span", { style: { marginLeft: "8px" } }, data.activeProject.file),
          )
        : null,
      (data?.projects || []).length
        ? h(
            "div",
            { className: "dsh-env-table" },
            (data?.projects || []).map((row) => {
              const active = data?.activeProject?.scope === row.id;
              return h(
                "div",
                { className: "dsh-env-section-title", key: row.id, style: { padding: "6px 0" } },
                badge(row.id.replace(/^project:/u, ""), "path"),
                h("span", { style: { marginLeft: "8px" } }, row.origin || "—"),
                (row.globs || []).length
                  ? h("span", { className: "dsh-env-muted" }, ` · ${(row.globs || []).join(", ")}`)
                  : null,
                active ? badge("当前", "success") : null,
                h(
                  "div",
                  { className: "dsh-env-chips", style: { marginLeft: "auto" } },
                  h(
                    "button",
                    {
                      className: "dsh-env-link",
                      onClick: () => openScope(row.id),
                      title: "在变量页打开该项目作用域",
                    },
                    "查看变量",
                  ),
                  h(
                    "button",
                    {
                      className: "dsh-env-link",
                      disabled: Boolean(projectBusy),
                      title: active
                        ? "重新读取项目根目录下的 .dshenv.toml 并应用 [env]"
                        : "读取项目根目录下的 .dshenv.toml，应用 [env] 并设为当前项目",
                      onClick: () => runProject(row, false),
                    },
                    active ? "重新应用" : "激活",
                  ),
                  active
                    ? h(
                        "button",
                        {
                          className: "dsh-env-link",
                          disabled: Boolean(projectBusy),
                          onClick: () => runProject(row, true),
                        },
                        "取消激活",
                      )
                    : pendingDelete === row.id
                      ? [
                          h(
                            "button",
                            {
                              className: "dsh-env-link",
                              key: "confirm",
                              disabled: Boolean(projectBusy),
                              title: "同时删除该项目作用域下的全部变量与快照",
                              onClick: () => removeProject(row),
                            },
                            "确认删除（含变量）",
                          ),
                          h(
                            "button",
                            {
                              className: "dsh-env-link",
                              key: "cancel",
                              disabled: Boolean(projectBusy),
                              onClick: () => setPendingDelete(""),
                            },
                            "取消",
                          ),
                        ]
                      : h(
                          "button",
                          {
                            className: "dsh-env-link",
                            disabled: Boolean(projectBusy),
                            title: "删除该项目作用域，不影响磁盘文件",
                            onClick: () => setPendingDelete(row.id),
                          },
                          "删除",
                        ),
                ),
              );
            }),
          )
        : h(
            "div",
            { className: "dsh-env-empty" },
            pending ? "正在加载项目…" : "还没有绑定项目目录。子目录会继承最深匹配的项目变量。",
          ),
    );

    const allJobs = data?.jobs || [];
    const visibleJobs = jobsExpanded ? allJobs : allJobs.slice(0, 4);
    const jobsSectionBody = allJobs.length
      ? h(
          React.Fragment,
          null,
          visibleJobs.map((row, index: number) =>
            h(
              "div",
              { className: "dsh-env-diag", key: row.id || index },
              h("span", {
                className:
                  "dsh-env-diag-dot " +
                  (row.status === "failed" || row.status === "interrupted" ? "error" : "info"),
              }),
              h(
                "div",
                { className: "dsh-env-diag-body" },
                h("div", { className: "dsh-env-diag-msg" }, row.label || row.id),
                h(
                  "div",
                  { className: "dsh-env-diag-meta" },
                  `${row.status}${row.progress ? ` · ${row.progress}` : ""}${
                    row.error?.message ? ` · ${row.error.message}` : ""
                  }`,
                ),
              ),
              row.id && row.status === "running"
                ? h(
                    "button",
                    {
                      className: "dsh-env-link",
                      style: { marginLeft: "auto" },
                      disabled: jobBusy === row.id + ":cancel",
                      onClick: () => runJob(row.id, "cancel"),
                    },
                    "取消",
                  )
                : row.id && (row.status === "failed" || row.status === "interrupted")
                  ? h(
                      "button",
                      {
                        className: "dsh-env-link",
                        style: { marginLeft: "auto" },
                        disabled: jobBusy === row.id + ":retry",
                        onClick: () => runJob(row.id, "retry"),
                      },
                      "重试",
                    )
                  : null,
            ),
          ),
          allJobs.length > 4
            ? h(
                "div",
                { style: { marginTop: "6px" } },
                h(
                  "button",
                  {
                    type: "button",
                    className: "dsh-env-link",
                    "aria-expanded": jobsExpanded,
                    onClick: () => setJobsExpanded(!jobsExpanded),
                  },
                  jobsExpanded
                    ? t("overview.jobsCollapse")
                    : t("overview.jobsExpand", { count: allJobs.length }),
                ),
              )
            : null,
        )
      : h(
          "div",
          { className: "dsh-env-empty" },
          pending ? "正在加载后台任务…" : "没有后台安装任务。",
        );

    const diagnosticsSectionBody = diagnostics.length
      ? diagnostics
          .slice(0, 4)
          .map((row, index: number) =>
            h(
              "div",
              { className: "dsh-env-diag", key: index },
              h("span", { className: "dsh-env-diag-dot " + row.severity }),
              h(
                "div",
                { className: "dsh-env-diag-body" },
                h("div", { className: "dsh-env-diag-msg" }, row.message),
                h(
                  "div",
                  { className: "dsh-env-diag-meta" },
                  `${scopeLabelOf(row.scope)} · ${row.code}` + (row.key ? ` · ${row.key}` : ""),
                ),
              ),
            ),
          )
      : h(
          "div",
          { className: "dsh-env-empty" },
          pending ? "正在加载诊断…" : "当前作用域没有诊断项。",
        );

    const journalSectionBody = (data?.journal || []).length
      ? (data?.journal || [])
          .slice(0, 4)
          .map((row) =>
            h(
              "div",
              { className: "dsh-env-diag", key: row.seq },
              h("span", { className: "dsh-env-diag-dot info" }),
              h(
                "div",
                { className: "dsh-env-diag-body" },
                h(
                  "div",
                  { className: "dsh-env-diag-msg" },
                  badge(row.op, row.op === "rollback" ? "warn" : "success"),
                  " ",
                  (row.keys || []).slice(0, 6).join(", ") || row.after || "(无键)",
                ),
                h(
                  "div",
                  { className: "dsh-env-diag-meta" },
                  `${scopeLabelOf(row.scope)} · ${formatTime(row.ts)} · ${row.actor || "unknown"}`,
                ),
              ),
            ),
          )
      : h(
          "div",
          { className: "dsh-env-empty" },
          pending ? "正在加载最近变更…" : "还没有已提交的变更记录。",
        );

    const sectionActions: Record<OverviewSectionId, any> = {
      runtimes: h(
        React.Fragment,
        null,
        h(
          "button",
          {
            className: "dsh-env-link",
            onClick: () => setModal({ kind: "runtime-select", runtimes: runtimeRows }),
          },
          "自选配置",
        ),
        h("button", { className: "dsh-env-link", onClick: () => setTab("runtimes") }, "查看全部"),
      ),
      projects: h("button", { className: "dsh-env-link", onClick: openProject }, "绑定目录"),
      jobs: h("button", { className: "dsh-env-link", onClick: () => load() }, "刷新"),
      diagnostics: h(
        "button",
        { className: "dsh-env-link", onClick: () => setTab("diagnostics") },
        "打开体检",
      ),
      journal: h(
        "button",
        { className: "dsh-env-link", onClick: () => setTab("audit") },
        "审计轨迹",
      ),
    };
    const sectionBodies: Record<OverviewSectionId, any> = {
      runtimes: runtimeSectionBody,
      projects: projectSectionBody,
      jobs: jobsSectionBody,
      diagnostics: diagnosticsSectionBody,
      journal: journalSectionBody,
    };

    return h(
      React.Fragment,
      null,
      h(
        "div",
        { className: "dsh-env-overview" + (overviewPrefs.compact ? " dsh-env-compact" : "") },
        h(
          "div",
          { className: "dsh-env-toolbar dsh-env-toolbar-between" },
          h("span", { className: "dsh-env-muted" }, "可自定义总览卡片与分区，布局保存在本机。"),
          h(
            "button",
            {
              className: "dsh-env-btn ghost",
              type: "button",
              "aria-expanded": customizeOpen,
              onClick: () => setCustomizeOpen(!customizeOpen),
            },
            icon("wrench", 13),
            customizeOpen ? "完成" : "自定义总览",
          ),
        ),
        customizePanel,
        overviewPrefs.metrics.length
          ? h(
              "div",
              { className: "dsh-env-grid" },
              overviewPrefs.metrics.map((id) => metricCards[id]),
            )
          : h(
              "div",
              { className: "dsh-env-empty" },
              "所有指标卡片已隐藏，可在「自定义总览」中重新显示。",
            ),
        data?.warnings?.length
          ? h(
              "div",
              { className: "dsh-env-banner" },
              "部分数据源不可用：",
              data.warnings.join("；"),
            )
          : null,
        overviewPrefs.sections.length
          ? overviewPrefs.sections.map((id) =>
              h(
                React.Fragment,
                { key: id },
                sectionHeader(id, sectionActions[id]),
                isCollapsed(id) ? null : sectionBodies[id],
              ),
            )
          : h(
              "div",
              { className: "dsh-env-empty" },
              "所有分区已隐藏，可在「自定义总览」中重新显示。",
            ),
      ),
    );
  };
}

const OVERVIEW_ALL_METRICS: OverviewMetricId[] = [
  "effective",
  "runtimes",
  "system",
  "diagnostics",
  "snapshots",
];
const OVERVIEW_ALL_SECTIONS: OverviewSectionId[] = [
  "runtimes",
  "projects",
  "jobs",
  "diagnostics",
  "journal",
];
