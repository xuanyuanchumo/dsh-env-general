// R43: overview runtime section body split from overview.ts.
import { sameUiPath } from "../runtime-paths.js";

export interface OverviewRuntimeSectionProps {
  ui: { h: any; badge: any };
  selectedRuntimes: any;
  openVersions: any;
  openInstall: any;
  pending: any;
  runtimeRows: any;
}

export function renderOverviewRuntimeSection(props: OverviewRuntimeSectionProps) {
  const { h, badge } = props.ui;
  const { selectedRuntimes, openVersions, openInstall, pending, runtimeRows } = props;
  return selectedRuntimes.length
    ? h(
        "div",
        { className: "dsh-env-runtime-grid" },
        selectedRuntimes.map((row: any) =>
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
}
