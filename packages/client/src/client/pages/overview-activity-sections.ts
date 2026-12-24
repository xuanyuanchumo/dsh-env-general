// R43: overview jobs, diagnostics and journal section bodies split from overview.ts.

export interface OverviewActivityProps {
  ui: { React: any; h: any; badge: any; t: any; scopeLabelOf: any; formatTime: any };
  data: any;
  jobsExpanded: any;
  setJobsExpanded: any;
  jobBusy: any;
  runJob: any;
  pending: any;
  diagnostics: any;
}

export function createOverviewActivitySections(props: OverviewActivityProps) {
  const { React, h, badge, t, scopeLabelOf, formatTime } = props.ui;
  const { data, jobsExpanded, setJobsExpanded, jobBusy, runJob, pending, diagnostics } = props;
  const allJobs = data?.jobs || [];
  const visibleJobs = jobsExpanded ? allJobs : allJobs.slice(0, 4);
  const jobsSectionBody = allJobs.length
    ? h(
        React.Fragment,
        null,
        visibleJobs.map((row: any, index: number) =>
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
        .map((row: any, index: number) =>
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
        .map((row: any) =>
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
  return { jobsSectionBody, diagnosticsSectionBody, journalSectionBody };
}
