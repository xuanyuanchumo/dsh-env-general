import type { DiagnosticsPageProps, Ui } from "../types.js";

export function createDiagnosticsPage(ui: Ui) {
  const { React, h, icon, badge } = ui;
  return function DiagnosticsPage(props: DiagnosticsPageProps) {
    const { diagnostics, errors, warnings, scopeReadOnly, openFix, openExport } = props;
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
        h(
          "button",
          { className: "dsh-env-btn", onClick: openFix, disabled: scopeReadOnly },
          icon("wrench", 12),
          "一键修复",
        ),
      ),
      diagnostics.length
        ? diagnostics.map((row, index: number) =>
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
                row.fix ? h("div", { className: "dsh-env-diag-meta" }, "建议：" + row.fix) : null,
              ),
            ),
          )
        : h("div", { className: "dsh-env-empty" }, "当前作用域没有诊断项。"),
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
}
