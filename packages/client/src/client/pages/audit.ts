import type { JournalView } from "../contracts.js";
import type { AuditPageProps, Ui } from "../types.js";

/**
 * Operations the audit page can filter on.
 *
 * `reveal` joins the write operations because a clear-text disclosure is an
 * auditable event even though it never advances a revision.
 */
export const AUDIT_OP_FILTERS = ["all", "apply", "rollback", "external", "reveal"] as const;

export type AuditOpFilter = (typeof AUDIT_OP_FILTERS)[number];

/** Message key for a filter; `all` covers records of every operation. */
export const AUDIT_OP_KEYS: Record<AuditOpFilter, string> = {
  all: "audit.op.all",
  apply: "audit.op.apply",
  rollback: "audit.op.rollback",
  external: "audit.op.external",
  reveal: "audit.op.reveal",
};

export const AUDIT_MAX_ROWS = 2000;

/** Keep records matching the selected operation, preserving order. */
export function filterAuditRecords(
  records: readonly JournalView[],
  op: AuditOpFilter,
): JournalView[] {
  return op === "all" ? [...records] : records.filter((row) => row.op === op);
}

/** Message key for one journal row's operation badge, if it has one. */
export function auditOpKey(op: string): string | undefined {
  return op === "reveal" ? "audit.op.reveal" : undefined;
}

export function createAuditPage(ui: Ui) {
  const { React, h, icon, badge, formatTime, t } = ui;
  return function AuditPage(props: AuditPageProps) {
    const {
      audit,
      data,
      auditScoped,
      setAuditScoped,
      auditOp,
      setAuditOp,
      loadAudit,
      auditBusy,
      downloadAudit,
      downloadAuditCsv,
    } = props;
    const opFilter: AuditOpFilter = (AUDIT_OP_FILTERS as readonly string[]).includes(auditOp)
      ? (auditOp as AuditOpFilter)
      : "all";
    const rawRecords = (audit?.records || data?.journal || []).filter(Boolean) as JournalView[];
    const auditRecords = filterAuditRecords(rawRecords, opFilter);
    const usingAudit = Boolean(audit?.records);
    const total = usingAudit
      ? (audit?.total ?? auditRecords.length)
      : opFilter === "all"
        ? (data?.journalTotal ?? rawRecords.length)
        : auditRecords.length;
    const remaining = Math.max(0, total - rawRecords.length);
    const canLoadMore = usingAudit && remaining > 0 && rawRecords.length < AUDIT_MAX_ROWS;
    const archiveErrors = Array.isArray(audit?.archive?.errors)
      ? (audit.archive.errors as string[])
      : [];
    const countText =
      opFilter === "all" || usingAudit
        ? `${total} 条`
        : `${auditRecords.length} / ${rawRecords.length} 条`;
    return h(
      React.Fragment,
      null,
      h(
        "div",
        { className: "dsh-env-section" },
        h("div", { className: "dsh-env-section-title" }, t("audit.title"), badge(countText, "")),
        h("span", { style: { flex: 1 } }),
        h(
          "div",
          { className: "dsh-env-segment", role: "group", "aria-label": t("audit.scope") },
          h(
            "button",
            {
              type: "button",
              className: auditScoped ? "" : "active",
              "aria-pressed": !auditScoped,
              onClick: () => setAuditScoped(false),
            },
            t("audit.scopeAll"),
          ),
          h(
            "button",
            {
              type: "button",
              className: auditScoped ? "active" : "",
              "aria-pressed": auditScoped,
              onClick: () => setAuditScoped(true),
            },
            t("audit.scopeCurrent"),
          ),
        ),
        h(
          "button",
          {
            className: "dsh-env-btn ghost",
            onClick: () => loadAudit(auditScoped, 0, opFilter),
            disabled: auditBusy,
          },
          auditBusy ? h("span", { className: "dsh-env-spin" }) : icon("refresh", 12),
          "刷新",
        ),
        h(
          "button",
          {
            className: "dsh-env-btn ghost",
            onClick: () => downloadAudit(opFilter),
            disabled: !rawRecords.length || auditBusy,
          },
          icon("download", 12),
          "下载 JSON",
        ),
        h(
          "button",
          {
            className: "dsh-env-btn ghost",
            onClick: () => downloadAuditCsv(opFilter),
            disabled: !rawRecords.length || auditBusy,
          },
          icon("download", 12),
          "下载 CSV",
        ),
      ),
      h(
        "div",
        { className: "dsh-env-banner info", style: { marginBottom: "9px" } },
        t("audit.banner"),
      ),
      archiveErrors.length
        ? h(
            "div",
            { className: "dsh-env-banner error", style: { marginBottom: "9px" } },
            t("audit.archiveError", {
              count: archiveErrors.length,
              error: archiveErrors[0] ?? "",
            }),
          )
        : null,
      h(
        "div",
        { className: "dsh-env-segment", role: "group", "aria-label": t("audit.filterLabel") },
        ...AUDIT_OP_FILTERS.map((op) =>
          h(
            "button",
            {
              key: op,
              type: "button",
              className: opFilter === op ? "active" : "",
              "aria-pressed": opFilter === op,
              onClick: () => setAuditOp(op),
            },
            t(AUDIT_OP_KEYS[op]),
          ),
        ),
      ),
      remaining > 0
        ? h(
            "div",
            {
              className: "dsh-env-muted",
              style: {
                display: "flex",
                alignItems: "center",
                gap: "8px",
                marginBottom: "9px",
              },
            },
            h(
              "span",
              null,
              canLoadMore
                ? t("audit.window", { shown: rawRecords.length, total })
                : t("audit.cap", { shown: rawRecords.length, total }),
            ),
            canLoadMore
              ? h(
                  "button",
                  {
                    type: "button",
                    className: "dsh-env-btn ghost",
                    onClick: () => loadAudit(auditScoped, rawRecords.length, opFilter),
                    disabled: auditBusy,
                  },
                  auditBusy ? h("span", { className: "dsh-env-spin" }) : icon("refresh", 12),
                  t("audit.loadMoreCount", { count: Math.min(500, remaining) }),
                )
              : null,
          )
        : null,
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
                const diffKeys = diff
                  .map((item) => item.key)
                  .filter((key): key is string => Boolean(key));
                return h(
                  "tr",
                  { key: row.seq },
                  h("td", { className: "dsh-env-muted" }, formatTime(row.ts)),
                  h(
                    "td",
                    null,
                    badge(
                      auditOpKey(row.op) ? t(auditOpKey(row.op)!) : row.op,
                      row.op === "rollback" ? "warn" : row.op === "reveal" ? "info" : "success",
                    ),
                  ),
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
                      diffKeys.length
                        ? h(
                            "span",
                            {
                              className: "dsh-env-muted",
                              title: diffKeys.join(", "),
                              style: {
                                maxWidth: "180px",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              },
                            },
                            diffKeys.slice(0, 3).join(", ") + (diffKeys.length > 3 ? " …" : ""),
                          )
                        : null,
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
            auditBusy
              ? "正在读取审计记录…"
              : opFilter === "all"
                ? t("audit.empty")
                : t("audit.emptyFiltered", { op: t(AUDIT_OP_KEYS[opFilter]) }),
          ),
    );
  };
}
