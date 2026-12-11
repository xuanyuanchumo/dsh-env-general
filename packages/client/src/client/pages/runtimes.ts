import type { RuntimePageProps, Ui } from "../types.js";
import { errorText } from "../types.js";
import { runtimeUseArgs } from "../runtime-use.js";

export function createRuntimePage(ui: Ui) {
  const { React, h, icon, badge } = ui;
  return function RuntimePage(props: RuntimePageProps) {
    const {
      data,
      runtimeQuery,
      visibleRuntimes,
      runtimeFilter,
      setRuntimeFilter,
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
    return h(
      React.Fragment,
      null,
      h(
        "div",
        { className: "dsh-env-section" },
        h("div", { className: "dsh-env-section-title" }, "运行时与版本"),
        h(
          "span",
          { className: "dsh-env-muted" },
          runtimeQuery
            ? `${visibleRuntimes.length} / ${(data?.runtimes || []).length} 个运行时族`
            : `${(data?.runtimes || []).length} 个运行时族`,
        ),
        h("input", {
          className: "dsh-env-input",
          style: { maxWidth: "180px" },
          value: runtimeFilter,
          placeholder: "搜索 id / 名称 / 适配器",
          "aria-label": "搜索运行时",
          onChange: (event) => setRuntimeFilter(event.target.value),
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
            onClick: () => setModal({ kind: "runtime-select", runtimes: data?.runtimes || [] }),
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
      ),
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
          )
        : null,
      (data?.runtimes || []).length
        ? visibleRuntimes.length
          ? h(
              "div",
              { className: "dsh-env-runtime-grid" },
              visibleRuntimes.map((row) =>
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
                        row.locked ? badge(`锁定 ${row.locked}`, "lock") : null,
                        updateBadge(row),
                      ),
                      h("div", { className: "dsh-env-runtime-meta" }, row.root || "未探测到根目录"),
                      h(
                        "div",
                        { className: "dsh-env-runtime-meta" },
                        h("span", null, "环境变量"),
                        ` ${row.envKey || "—"}`,
                        (row.env || []).length
                          ? ` · ${(row.env || []).map((item: any) => item.key).join(" / ")}`
                          : "",
                        (row.launchers || []).length
                          ? ` · 命令入口 ${(row.launchers || []).map((item: any) => item.name).join(" / ")}`
                          : "",
                        Number(row.pathPriority) > 0 ? ` · PATH 优先 ${row.pathPriority}` : "",
                      ),
                    ),
                    h(
                      "div",
                      { style: { display: "flex", gap: "2px", flexWrap: "wrap" } },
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
                      !row.custom && row.adapter === "native"
                        ? h(
                            "button",
                            {
                              className: "dsh-env-btn ghost",
                              onClick: () => setModal({ kind: "runtime-root", row }),
                              title: row.rootOverride ? "当前使用覆盖根" : "修改内置族的安装根",
                            },
                            "安装根",
                          )
                        : null,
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
                        ? (row.installed || []).map((version: string) =>
                            h(
                              "button",
                              {
                                className:
                                  "dsh-env-chip" +
                                  ((row.scopeVersion || row.active) === version ? " active" : ""),
                                key: version,
                                title: row.locked === version ? "已锁定版本" : "使用此版本",
                                onClick: () =>
                                  setModal({
                                    kind: "confirm",
                                    title: `使用 ${row.id} ${version}`,
                                    message:
                                      row.locked && row.locked !== version
                                        ? `${row.id} 已锁定到 ${row.locked}。切换将显式覆盖锁定，请确认。`
                                        : `将 ${scope} 的 PATH 与 ${row.envKey} 指向 ${version}；user 作用域会同步到操作系统。`,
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
                            ),
                          )
                        : h("span", { className: "dsh-env-muted" }, "尚未安装"),
                    ),
                  ),
                  h(
                    "div",
                    { style: { display: "flex", gap: "8px", alignItems: "center" } },
                    h(
                      "button",
                      {
                        className: "dsh-env-btn",
                        onClick: () => openUse(row),
                        disabled: !(row.installed || []).length,
                      },
                      "使用版本",
                    ),
                    h(
                      "button",
                      {
                        className: "dsh-env-btn ghost",
                        onClick: async () => {
                          try {
                            const detected = await callTool("runtime_detect", {
                              runtimeId: row.id,
                            });
                            notify(
                              detected.found ? `检测到 ${detected.found}` : "未检测到可执行文件",
                            );
                          } catch (reason) {
                            notify(errorText(reason), "error");
                          }
                        },
                      },
                      "探测",
                    ),
                    row.active
                      ? h("span", { className: "dsh-env-muted" }, `当前生效 ${row.active}`)
                      : null,
                  ),
                ),
              ),
            )
          : h("div", { className: "dsh-env-empty" }, "没有匹配的运行时。")
        : h("div", { className: "dsh-env-empty" }, "没有运行时数据。"),
    );
  };
}
