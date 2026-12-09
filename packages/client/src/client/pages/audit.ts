import type { AuditPageProps, Ui } from "../types.js";

export function createAuditPage(ui: Ui) {
  const { React, h, icon, badge, formatTime } = ui;
  return function AuditPage(props: AuditPageProps) {
    const {
      audit,
      data,
      auditScoped,
      setAuditScoped,
      loadAudit,
      auditBusy,
      downloadAudit,
      downloadAuditCsv,
    } = props;
    const auditRecords = (audit?.records || data?.journal || []).filter(Boolean);
    return h(
      React.Fragment,
      null,
      h(
        "div",
        { className: "dsh-env-section" },
        h(
          "div",
          { className: "dsh-env-section-title" },
          "审计轨迹",
          badge(`${audit?.total ?? data?.journalTotal ?? 0} 条`, ""),
        ),
        h("span", { style: { flex: 1 } }),
        h(
          "div",
          { className: "dsh-env-segment", role: "group", "aria-label": "审计范围" },
          h(
            "button",
            {
              type: "button",
              className: auditScoped ? "" : "active",
              onClick: () => setAuditScoped(false),
            },
            "全部作用域",
          ),
          h(
            "button",
            {
              type: "button",
              className: auditScoped ? "active" : "",
              onClick: () => setAuditScoped(true),
            },
            "当前作用域",
          ),
        ),
        h(
          "button",
          {
            className: "dsh-env-btn ghost",
            onClick: () => loadAudit(auditScoped),
            disabled: auditBusy,
          },
          auditBusy ? h("span", { className: "dsh-env-spin" }) : icon("refresh", 12),
          "刷新",
        ),
        h(
          "button",
          {
            className: "dsh-env-btn ghost",
            onClick: downloadAudit,
            disabled: !auditRecords.length,
          },
          icon("download", 12),
          "下载 JSON",
        ),
        h(
          "button",
          {
            className: "dsh-env-btn ghost",
            onClick: downloadAuditCsv,
            disabled: !auditRecords.length,
          },
          icon("download", 12),
          "下载 CSV",
        ),
      ),
      h(
        "div",
        { className: "dsh-env-banner info", style: { marginBottom: "9px" } },
        "每条记录包含作用域、revision、操作人、触碰的键与掩码 diff；密钥值不会写入审计文件。",
      ),
      auditRecords.length
        ? h(
            "table",
            { className: "dsh-env-table" },
            h(
              "thead",
              null,
              h(
                "tr",
                null,
                h("th", null, "时间"),
                h("th", null, "操作"),
                h("th", null, "作用域"),
                h("th", null, "变更"),
                h("th", null, "操作人"),
              ),
            ),
            h(
              "tbody",
              null,
              auditRecords.map((row) => {
                const diff = Array.isArray(row.diff) ? row.diff : [];
                const added = diff.filter((item) => item.action === "add").length;
                const changed = diff.filter((item) => item.action === "update").length;
                const removed = diff.filter((item) => item.action === "remove").length;
                return h(
                  "tr",
                  { key: row.seq },
                  h("td", { className: "dsh-env-muted" }, formatTime(row.ts)),
                  h("td", null, badge(row.op, row.op === "rollback" ? "warn" : "success")),
                  h("td", { className: "dsh-env-code" }, row.scope),
                  h(
                    "td",
                    null,
                    h(
                      "div",
                      { className: "dsh-env-chips" },
                      added ? badge(`+${added}`, "success") : null,
                      changed ? badge(`~${changed}`, "warn") : null,
                      removed ? badge(`-${removed}`, "error") : null,
                      diff.length
                        ? null
                        : h(
                            "span",
                            { className: "dsh-env-muted" },
                            (row.keys || []).join(", ") || "—",
                          ),
                    ),
                  ),
                  h(
                    "td",
                    { className: "dsh-env-muted" },
                    row.actor || "unknown",
                    row.before ? ` · 快照 ${row.before}` : "",
                  ),
                );
              }),
            ),
          )
        : h(
            "div",
            { className: "dsh-env-empty" },
            auditBusy ? "正在读取审计记录…" : "还没有审计记录。应用一次变更后会出现在这里。",
          ),
    );
  };
}
