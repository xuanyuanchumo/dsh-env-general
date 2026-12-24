// R43: standalone runtime action modal split from runtime-actions.ts.
import type { AnyProps, Ui } from "../types.js";
import { errorText } from "../types.js";
import { runtimeUseArgs } from "../runtime-use.js";

export function createUseModal(ui: Ui) {
  const { React, h, useEffect, useState, callTool, Modal, scopeLabelOf, t } = ui;
  function UseModal(props: AnyProps) {
    const {
      runtimeId,
      versions,
      scope,
      scopeLabel: scopeLabelProp,
      locked,
      initial,
      active,
      envKey,
      defaultEnvKey,
      envKeyOverride,
      builtinVersions,
      root,
      onClose,
      onDone,
    } = props;
    const list: string[] = Array.isArray(versions) ? versions : [];
    const builtin: string[] = Array.isArray(builtinVersions) ? builtinVersions : [];
    const [version, setVersion] = useState(list.includes(initial) ? initial : list[0] || "");
    const [query, setQuery] = useState("");
    const [confirm, setConfirm] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const needsForce = Boolean(locked) && version !== locked;
    const scopeKind = String(scope || "").split(":", 1)[0];
    const scopeLabel = scopeLabelProp || scopeLabelOf(scope);
    const needle = query.trim().toLowerCase();
    const shown = needle ? list.filter((item) => item.toLowerCase().includes(needle)) : list;
    const targetText = version
      ? scopeKind === "sys"
        ? t("runtimes.confirm.sys", { envKey: envKey || "HOME", version })
        : scopeKind === "user"
          ? t("runtimes.confirm.user", { envKey: envKey || "HOME", version })
          : t("runtimes.confirm.scope", { scope, envKey: envKey || "HOME", version })
      : "";
    useEffect(() => {
      setConfirm(false);
    }, [version]);
    const submit = async () => {
      if (needsForce && !confirm) {
        setError("该运行时已锁定，请勾选覆盖确认");
        return;
      }
      setBusy(true);
      setError("");
      try {
        await callTool("runtime_use", runtimeUseArgs(runtimeId, version, scope, needsForce));
        onDone(`已将 ${scope} 切换到 ${runtimeId} ${version}`);
      } catch (reason) {
        setError(errorText(reason));
        setBusy(false);
      }
    };
    return h(
      Modal,
      {
        title: `使用 ${runtimeId}`,
        onClose,
        dismissible: !busy,
        footer: h(
          React.Fragment,
          null,
          h("button", { className: "dsh-env-btn", onClick: onClose, disabled: busy }, "取消"),
          h(
            "button",
            {
              className: "dsh-env-btn primary",
              onClick: submit,
              disabled: busy || !version || (needsForce && !confirm),
            },
            busy ? h("span", { className: "dsh-env-spin" }) : null,
            "应用",
          ),
        ),
      },
      h(
        "div",
        { className: "dsh-env-use-summary" },
        h(
          "div",
          { className: "dsh-env-use-summary-row" },
          h("span", { className: "dsh-env-use-summary-label" }, "目标作用域"),
          h(
            "span",
            { className: "dsh-env-use-summary-value" },
            scopeLabel,
            scopeLabel !== scope ? ` · ${scope}` : "",
          ),
        ),
        h(
          "div",
          { className: "dsh-env-use-summary-row" },
          h("span", { className: "dsh-env-use-summary-label" }, "Home 变量"),
          h(
            "span",
            { className: "dsh-env-use-summary-value" },
            h("code", { className: "dsh-env-code" }, envKey || "—"),
            envKeyOverride && defaultEnvKey
              ? t("runtimes.envOverrideDefault", { envKey: defaultEnvKey })
              : "",
          ),
        ),
        active || locked
          ? h(
              "div",
              { className: "dsh-env-use-summary-row" },
              h("span", { className: "dsh-env-use-summary-label" }, "当前状态"),
              h(
                "span",
                { className: "dsh-env-use-summary-value" },
                active ? t("runtimes.activeVersionValue", { version: active }) : "尚未激活",
                locked ? t("runtimes.lockedStatus", { version: locked }) : "",
              ),
            )
          : null,
        root
          ? h(
              "div",
              { className: "dsh-env-use-summary-row" },
              h("span", { className: "dsh-env-use-summary-label" }, "安装根"),
              h("code", { className: "dsh-env-code dsh-env-use-summary-path", title: root }, root),
            )
          : null,
      ),
      list.length > 6
        ? h(
            "div",
            { className: "dsh-env-field", style: { marginTop: "10px" } },
            h("label", null, "筛选版本"),
            h("input", {
              className: "dsh-env-input",
              value: query,
              placeholder: t("runtimes.filterInstalled", { count: list.length }),
              "aria-label": "筛选已安装版本",
              onChange: (event: any) => setQuery(event.target.value),
            }),
          )
        : null,
      h(
        "div",
        { className: "dsh-env-field", style: { marginTop: "10px" } },
        h("label", null, t("runtimes.chooseInstalled", { count: list.length })),
        list.length
          ? h(
              "div",
              { className: "dsh-env-use-options", role: "radiogroup", "aria-label": "已安装版本" },
              shown.length
                ? shown.map((item: string) =>
                    h(
                      "button",
                      {
                        key: item,
                        type: "button",
                        role: "radio",
                        "aria-checked": item === version,
                        className: "dsh-env-use-option" + (item === version ? " selected" : ""),
                        onClick: () => setVersion(item),
                      },
                      h("span", { className: "dsh-env-radio-dot", "aria-hidden": true }),
                      h("span", { className: "dsh-env-use-option-version" }, item),
                      active === item
                        ? h("span", { className: "dsh-env-chip-tag active" }, "当前")
                        : null,
                      builtin.includes(item)
                        ? h("span", { className: "dsh-env-chip-tag" }, "内置")
                        : null,
                      locked === item ? h("span", { className: "dsh-env-chip-tag" }, "锁定") : null,
                    ),
                  )
                : h("div", { className: "dsh-env-muted" }, "没有匹配的版本。"),
            )
          : h("div", { className: "dsh-env-muted" }, "尚未安装任何版本，请先安装。"),
      ),
      targetText
        ? h("div", { className: "dsh-env-banner info", style: { marginTop: "10px" } }, targetText)
        : null,
      locked
        ? h(
            "div",
            { className: "dsh-env-banner", style: { marginTop: "8px" } },
            `该运行时已锁定到 ${locked}；切换到其他版本需要显式覆盖。`,
          )
        : null,
      needsForce
        ? h(
            "label",
            { className: "dsh-env-check", style: { marginTop: "8px" } },
            h("input", {
              type: "checkbox",
              checked: confirm,
              onChange: (event: any) => setConfirm(event.target.checked),
            }),
            "我已确认覆盖版本锁定",
          )
        : null,
      h(
        "div",
        { className: "dsh-env-muted", style: { marginTop: "8px" } },
        "只修改目标作用域的 PATH 与运行时 home，不改管理器默认值。",
      ),
      error ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error) : null,
    );
  }
  return UseModal;
}
