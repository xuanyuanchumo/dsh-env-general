import type { ProjectView } from "../contracts.js";
import type { OverviewPageProps, Ui } from "../types.js";
import { errorText } from "../types.js";

export function createOverviewPage(ui: Ui) {
  const { React, h, icon, badge, formatTime, t, useState } = ui;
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
      setModal,
      setTab,
      openVersions,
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
    return h(
      React.Fragment,
      null,
      h(
        "div",
        { className: "dsh-env-grid" },
        h(
          "div",
          { className: "dsh-env-card" },
          h("div", { className: "dsh-env-metric-label" }, icon("layers", 14), "生效变量"),
          h(
            "div",
            { className: "dsh-env-metric-value" },
            String(
              Array.isArray(data?.effective)
                ? effectiveEntries.length
                : typeof data?.effectiveCount === "number"
                  ? data.effectiveCount
                  : scopes.reduce((n: number, s) => n + (s.count || 0), 0),
            ),
          ),
          h(
            "div",
            { className: "dsh-env-metric-hint" },
            Array.isArray(data?.effective) || typeof data?.effectiveCount === "number"
              ? "当前作用域跨层合并"
              : "六个作用域合计",
          ),
        ),
        h(
          "div",
          { className: "dsh-env-card" },
          h("div", { className: "dsh-env-metric-label" }, icon("box", 14), "运行时"),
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
        h(
          "div",
          { className: "dsh-env-card" },
          h("div", { className: "dsh-env-metric-label" }, icon("terminal", 14), "系统环境"),
          h(
            "div",
            { className: "dsh-env-metric-value" },
            osScan ? `${osScan.available}/${osScan.total}` : "…",
          ),
          h(
            "div",
            { className: "dsh-env-metric-hint", title: osHint },
            osScanning && !osStatus
              ? "启动扫描中…"
              : osScan?.state === "error"
                ? "扫描失败"
                : osHint,
            (osStatusError || osStatusExhausted || osScan?.state === "error") &&
              h(
                "button",
                {
                  className: "dsh-env-link",
                  style: { marginLeft: "6px" },
                  onClick: () => void reloadOsStatus(),
                },
                t("overview.os.retry"),
              ),
          ),
        ),
        h(
          "div",
          { className: "dsh-env-card" },
          h("div", { className: "dsh-env-metric-label" }, icon("alert", 14), "诊断"),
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
        h(
          "div",
          { className: "dsh-env-card" },
          h("div", { className: "dsh-env-metric-label" }, icon("clock", 14), "快照"),
          h(
            "div",
            { className: "dsh-env-metric-value" },
            pending ? pendingValue : String((data?.snapshots || []).length),
          ),
          pending
            ? pendingHint("正在加载快照…")
            : h("div", { className: "dsh-env-metric-hint" }, "可回滚的历史版本"),
        ),
      ),
      data?.warnings?.length
        ? h("div", { className: "dsh-env-banner" }, "部分数据源不可用：" + data.warnings.join("；"))
        : null,
      h(
        "div",
        { className: "dsh-env-section" },
        h("div", { className: "dsh-env-section-title" }, "运行时概览"),
        h(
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
      ),
      selectedRuntimes.length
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
                    row.locked ? badge(`锁定 ${row.locked}`, "lock") : null,
                  ),
                  h(
                    "button",
                    { className: "dsh-env-link", onClick: () => openVersions(row.id) },
                    "版本",
                  ),
                ),
                h("div", { className: "dsh-env-muted" }, row.root || "未探测到根目录"),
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
          ),
      h(
        "div",
        { className: "dsh-env-section" },
        h("div", { className: "dsh-env-section-title" }, "项目作用域"),
        h("button", { className: "dsh-env-link", onClick: openProject }, "绑定目录"),
      ),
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
      h(
        "div",
        { className: "dsh-env-section" },
        h("div", { className: "dsh-env-section-title" }, "后台任务"),
        h("button", { className: "dsh-env-link", onClick: () => load() }, "刷新"),
      ),
      (data?.jobs || []).length
        ? (data?.jobs || []).slice(0, 4).map((row, index: number) =>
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
            ),
          )
        : h(
            "div",
            { className: "dsh-env-empty" },
            pending ? "正在加载后台任务…" : "没有后台安装任务。",
          ),
      h(
        "div",
        { className: "dsh-env-section" },
        h("div", { className: "dsh-env-section-title" }, "最近诊断"),
        h(
          "button",
          { className: "dsh-env-link", onClick: () => setTab("diagnostics") },
          "打开体检",
        ),
      ),
      diagnostics.length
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
                    `${row.scope} · ${row.code}` + (row.key ? ` · ${row.key}` : ""),
                  ),
                ),
              ),
            )
        : h(
            "div",
            { className: "dsh-env-empty" },
            pending ? "正在加载诊断…" : "当前作用域没有诊断项。",
          ),
      h(
        "div",
        { className: "dsh-env-section" },
        h("div", { className: "dsh-env-section-title" }, "最近变更"),
        h("button", { className: "dsh-env-link", onClick: () => setTab("audit") }, "审计轨迹"),
      ),
      (data?.journal || []).length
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
                    `${row.scope} · ${formatTime(row.ts)} · ${row.actor || "unknown"}`,
                  ),
                ),
              ),
            )
        : h(
            "div",
            { className: "dsh-env-empty" },
            pending ? "正在加载最近变更…" : "还没有已提交的变更记录。",
          ),
    );
  };
}
