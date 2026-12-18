import type { DiagnosticsPageProps, Ui } from "../types.js";

export function createDiagnosticsPage(ui: Ui) {
  const { React, h, icon, badge, useState, scopeLabelOf } = ui;
  return function DiagnosticsPage(props: DiagnosticsPageProps) {
    const { diagnostics, errors, warnings, scopeReadOnly, openFix, openExport } = props;
    const [severity, setSeverity] = useState<"all" | "error" | "warning">("all");
    const [query, setQuery] = useState("");
    const keyword = query.trim().toLowerCase();
    const filtering = severity !== "all" || Boolean(keyword);
    const shown = diagnostics.filter((row) => {
      if (severity !== "all" && row.severity !== severity) return false;
      if (!keyword) return true;
      return [row.message, row.code, row.key, row.fix, row.scope]
        .filter((value) => value !== undefined && value !== null)
        .some((value) => String(value).toLowerCase().includes(keyword));
    });
    const severityButton = (id: "all" | "error" | "warning", label: string, count: number) =>
      h(
        "button",
        {
          type: "button",
          className: severity === id ? "active" : "",
          "aria-pressed": severity === id,
          onClick: () => setSeverity(id),
        },
        label,
        h("span", { className: "dsh-env-count" }, String(count)),
      );
    return h(
      React.Fragment,
      null,
      h(
        "div",
        { className: "dsh-env-section" },
        h(
          "div",
          { className: "dsh-env-section-title" },
          "环境体检",
          errors ? badge(`${errors} 错误`, "error") : null,
          warnings ? badge(`${warnings} 警告`, "warn") : null,
        ),
        h("span", { style: { flex: 1 } }),
        h("input", {
          className: "dsh-env-input",
          style: { maxWidth: "210px" },
          value: query,
          placeholder: "搜索诊断信息 / 代码 / 键",
          "aria-label": "搜索诊断信息",
          onChange: (event: any) => setQuery(event.target.value),
          onKeyDown: (event: any) => {
            if (event.key === "Escape" && query) {
              event.preventDefault();
              setQuery("");
            }
          },
        }),
        h(
          "div",
          { className: "dsh-env-segment", role: "group", "aria-label": "按严重级别筛选诊断" },
          severityButton("all", "全部", diagnostics.length),
          severityButton(
            "error",
            "错误",
            diagnostics.filter((row) => row.severity === "error").length,
          ),
          severityButton(
            "warning",
            "警告",
            diagnostics.filter((row) => row.severity === "warning").length,
          ),
        ),
        filtering
          ? h(
              "button",
              {
                className: "dsh-env-btn ghost",
                type: "button",
                title: "清空筛选",
                onClick: () => {
                  setSeverity("all");
                  setQuery("");
                },
              },
              "清空筛选",
            )
          : null,
        h(
          "button",
          {
            className: "dsh-env-btn",
            onClick: openFix,
            disabled: scopeReadOnly || diagnostics.length === 0,
          },
          icon("wrench", 12),
          "一键修复",
        ),
      ),
      diagnosisList(shown, diagnostics.length, scopeLabelOf),
      h(
        "div",
        { className: "dsh-env-section" },
        h("div", { className: "dsh-env-section-title" }, "导出当前作用域"),
        h(
          "button",
          { className: "dsh-env-btn", onClick: openExport },
          icon("download", 12),
          "导出",
        ),
      ),
      h(
        "div",
        { className: "dsh-env-empty" },
        "支持 .env / JSON / YAML；默认掩码密钥，导出明文需要二次确认。",
      ),
    );
  };

  function diagnosisList(shown: any[], total: number, scopeLabelOf: (id: string) => string) {
    if (shown.length) {
      return shown.map((row, index: number) =>
        h(
          "div",
          {
            className: "dsh-env-diag",
            key: (row.code || "") + ":" + (row.key || "") + ":" + index,
          },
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
            row.fix ? h("div", { className: "dsh-env-diag-meta" }, "建议：", row.fix) : null,
          ),
        ),
      );
    }
    return h(
      "div",
      { className: "dsh-env-empty" },
      total ? "没有匹配的诊断项。" : "当前作用域没有诊断项。",
    );
  }
}
