// R43: overview project section body split from overview.ts.

export interface OverviewProjectSectionProps {
  ui: { React: any; h: any; badge: any };
  data: any;
  openScope: any;
  projectBusy: any;
  runProject: any;
  pendingDelete: any;
  setPendingDelete: any;
  removeProject: any;
  pending: any;
}

export function renderOverviewProjectSection(props: OverviewProjectSectionProps) {
  const { React, h, badge } = props.ui;
  const {
    data,
    openScope,
    projectBusy,
    runProject,
    pendingDelete,
    setPendingDelete,
    removeProject,
    pending,
  } = props;
  return h(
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
          (data?.projects || []).map((row: any) => {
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
}
