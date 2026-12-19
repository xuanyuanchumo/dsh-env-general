import type { AnyProps, Ui } from "../types.js";
import { errorText } from "../types.js";

export function createEditModal(ui: Ui) {
  const { React, h, useState, callTool, Modal, t, scopeLabelOf } = ui;

  function EditModal(props: AnyProps) {
    const { scope, initial, title, onClose, onPlan } = props;
    const maskedInitial = initial?.masked === true;
    const scopeKind = String(scope).split(":", 1)[0];
    const osScope = scopeKind === "user" || scopeKind === "sys";
    const [key, setKey] = useState(initial?.key || "");
    // A masked secret is never prefilled; blank means "not entered yet", not
    // "replace with an empty string".
    const [value, setValue] = useState(maskedInitial ? "" : initial?.value || "");
    const [secret, setSecret] = useState(initial?.kind === "secret");
    const [strategy, setStrategy] = useState(initial?.strategy || "replace");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const busyRef = React.useRef(false);
    const isPathKey = key.trim().toUpperCase() === "PATH";
    const masking = strategy === "mask";
    const submit = async () => {
      if (busyRef.current) return;
      if (!key.trim()) {
        setError("变量名不能为空");
        return;
      }
      if (maskedInitial && !masking && value === "") {
        setError(t("edit.maskedRequired"));
        return;
      }
      busyRef.current = true;
      setBusy(true);
      setError("");
      try {
        const plan = await callTool("env_set", {
          scope,
          key: key.trim(),
          value: masking ? "" : value,
          strategy,
          secret: masking ? false : secret,
          dryRun: true,
        });
        onPlan(plan, `${initial ? "更新" : "写入"} ${scope} · ${key.trim()}`);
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
        title: title || (initial ? "编辑环境变量" : "新增环境变量"),
        onClose,
        dismissible: !busy,
        footer: h(
          React.Fragment,
          null,
          h("button", { className: "dsh-env-btn", onClick: onClose, disabled: busy }, "取消"),
          h(
            "button",
            { className: "dsh-env-btn primary", onClick: submit, disabled: busy },
            busy ? h("span", { className: "dsh-env-spin" }) : null,
            "生成变更计划",
          ),
        ),
      },
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "作用域"),
        h("div", { className: "dsh-env-code" }, `${scopeLabelOf(scope)} · ${scope}`),
      ),
      initial?.inherited
        ? h(
            "div",
            { className: "dsh-env-muted", style: { margin: "-2px 0 10px" } },
            "该键来自上层作用域；保存会在当前作用域建立覆盖值，不会改动上层。",
          )
        : null,
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "变量名"),
        h("input", {
          className: "dsh-env-input",
          value: key,
          placeholder: "例如 NODE_OPTIONS",
          disabled: Boolean(initial),
          onChange: (event: any) => {
            const nextKey = String(event.target.value);
            const wasPath = key.trim().toUpperCase() === "PATH";
            const nextIsPath = nextKey.trim().toUpperCase() === "PATH";
            setKey(nextKey);
            setStrategy((current: string) => {
              if (nextIsPath) {
                // R23: a new PATH entry defaults to a merge strategy that keeps
                // existing OS entries; replace must be an explicit choice.
                if (!wasPath && !initial) return "append";
                if (osScope && current === "mask") return "append";
                return ["replace", "prepend", "append", "mask"].includes(current)
                  ? current
                  : "append";
              }
              return current === "replace" || current === "mask" ? current : "replace";
            });
          },
          autoFocus: !initial,
        }),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "策略"),
        h(
          "select",
          {
            className: "dsh-env-input",
            value: strategy,
            onChange: (event: any) => setStrategy(event.target.value),
          },
          (isPathKey
            ? [
                ...(osScope ? [] : [["mask", "mask · 屏蔽下层全部 PATH"]]),
                ["replace", t("edit.pathModeReplace")],
                ["prepend", t("edit.pathModePrepend")],
                ["append", t("edit.pathModeAppend")],
              ]
            : [
                ["replace", "replace · 覆盖上层值"],
                ["mask", "mask · 屏蔽上层值"],
              ]
          ).map(([id, text]) => h("option", { key: id, value: id }, text)),
        ),
        masking
          ? h(
              "div",
              { className: "dsh-env-muted" },
              "mask 是显式墓碑：下层同名变量不会生效；更上层仍可重新定义。",
            )
          : null,
        isPathKey && osScope
          ? h(
              "div",
              {
                className: "dsh-env-banner",
                "data-testid": "edit-path-scope-hint",
                style: { marginTop: "8px" },
              },
              t("edit.pathScopeHint", { scope: scopeLabelOf(scope) }),
            )
          : null,
        isPathKey && osScope && strategy === "replace"
          ? h(
              "div",
              {
                className: "dsh-env-banner",
                "data-testid": "edit-path-replace-warning",
                style: { marginTop: "8px" },
              },
              t("edit.pathReplaceWarning"),
            )
          : null,
      ),
      masking
        ? null
        : h(
            "div",
            { className: "dsh-env-field" },
            h("label", null, "值"),
            h("textarea", {
              className: "dsh-env-input",
              value,
              rows: 3,
              placeholder: maskedInitial
                ? t("edit.maskedPlaceholder")
                : "支持空格与多行；不会执行其中的命令",
              autoFocus: maskedInitial,
              onChange: (event: any) => setValue(event.target.value),
            }),
            maskedInitial ? h("div", { className: "dsh-env-muted" }, t("edit.maskedHint")) : null,
          ),
      masking
        ? null
        : h(
            "label",
            { className: "dsh-env-check" },
            h("input", {
              type: "checkbox",
              checked: secret,
              onChange: (event: any) => setSecret(event.target.checked),
            }),
            "标记为密钥（工具输出中始终掩码）",
          ),
      error ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error) : null,
    );
  }

  return { EditModal };
}
