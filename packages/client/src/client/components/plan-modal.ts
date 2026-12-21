import type { AnyProps, AnyRecord, Ui } from "../types.js";
import { errorText } from "../types.js";

export function createPlanModal(ui: Ui) {
  const { React, h, useState, callTool, Modal, t } = ui;

  function PlanModal(props: AnyProps) {
    const { plan, title, onClose, onDone } = props;
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const busyRef = React.useRef(false);
    const rows = Array.isArray(plan?.diff) ? plan.diff : [];
    const apply = async () => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      setError("");
      try {
        const result = (await callTool("env_apply", { planId: plan.planId })) as AnyRecord;
        const system = (result?.system || {}) as AnyRecord;
        const notes: string[] = [];
        if (system.livePath && (system.livePath as AnyRecord).updated === true) {
          notes.push(t("plan.livePathSynced"));
        }
        const warnings = Array.isArray(system.warnings)
          ? system.warnings.filter(Boolean).map(String)
          : [];
        if (warnings.length > 0) {
          const shown = warnings.slice(0, 2).join("；");
          notes.push(warnings.length > 2 ? `${shown}…` : shown);
        }
        onDone(
          notes.length > 0 ? `${t("plan.committed")}；${notes.join("；")}` : t("plan.committed"),
        );
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    };
    return h(
      Modal,
      {
        title: title || "确认变更",
        onClose,
        dismissible: !busy,
        footer: h(
          React.Fragment,
          null,
          h("button", { className: "dsh-env-btn", onClick: onClose, disabled: busy }, "取消"),
          h(
            "button",
            { className: "dsh-env-btn primary", onClick: apply, disabled: busy || !plan?.planId },
            busy ? h("span", { className: "dsh-env-spin" }) : null,
            "应用变更",
          ),
        ),
      },
      h(
        "div",
        { className: "dsh-env-muted", style: { marginBottom: "9px" } },
        "计划 ",
        h("span", { className: "dsh-env-kbd" }, plan?.planId || "—"),
        " 会在应用前校验 revision，过期计划不会静默覆盖。",
      ),
      rows.length
        ? h(
            "table",
            { className: "dsh-env-diff" },
            h(
              "tbody",
              null,
              rows.map((row: AnyRecord, index: number) =>
                h(
                  "tr",
                  { key: index },
                  h("td", null, row.key),
                  h(
                    "td",
                    {
                      className:
                        row.action === "add" ? "add" : row.action === "remove" ? "remove" : "",
                    },
                    row.action === "remove" ? "删除" : row.action === "add" ? "新增" : "更新",
                  ),
                  h(
                    "td",
                    { className: "dsh-env-value", style: { maxWidth: "300px" } },
                    row.after === undefined ? "—" : String(row.after),
                  ),
                ),
              ),
            ),
          )
        : h("div", { className: "dsh-env-empty" }, "没有实际差异。"),
      error ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error) : null,
    );
  }

  return { PlanModal };
}
