import type { AnyProps, AnyRecord, Ui } from "../types.js";
import { errorText } from "../types.js";

/**
 * Shows what activating a `.dshenv.toml` would change before anything is
 * written. The preview comes from `env_project preview`, which never mutates
 * state; only the confirm button calls `activate`.
 */
export function createProjectActivateModal(ui: Ui) {
  const { React, h, useState, callTool, Modal } = ui;

  function ProjectActivateModal(props: AnyProps) {
    const { preview, title, onClose, onDone } = props;
    const [busy, setBusy] = useState(false);
    const busyRef = React.useRef(false);
    const [error, setError] = useState("");
    const rows: AnyRecord[] = [
      ...(Array.isArray(preview?.set) ? preview.set : []).map((row: AnyRecord) => ({
        key: row.key,
        action: row.action,
        value: row.value,
      })),
      ...(Array.isArray(preview?.unset) ? preview.unset : []).map((key: string) => ({
        key,
        action: "remove",
      })),
    ];
    const conflict = typeof preview?.conflict === "string" ? preview.conflict : "";
    const activate = async () => {
      if (busyRef.current || conflict) return;
      busyRef.current = true;
      setBusy(true);
      setError("");
      try {
        const result = await callTool("env_project", {
          action: "activate",
          cwd: preview?.cwd,
          apply: true,
        });
        onDone(
          `已激活 ${result?.project?.id || preview?.scope || "项目"}（${
            result?.file?.file || preview?.file || ".dshenv.toml"
          }）`,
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
        title: title || "确认激活项目",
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
              onClick: activate,
              disabled: busy || Boolean(conflict),
            },
            busy ? h("span", { className: "dsh-env-spin" }) : null,
            "确认激活",
          ),
        ),
      },
      h(
        "div",
        { className: "dsh-env-muted", style: { marginBottom: "9px" } },
        "标记 ",
        h("span", { className: "dsh-env-kbd" }, preview?.file || "—"),
        " 将写入作用域 ",
        h("span", { className: "dsh-env-kbd" }, preview?.scope || "—"),
        "，只修改插件内的项目变量，不改系统环境。",
      ),
      conflict ? h("div", { className: "dsh-env-banner" }, conflict) : null,
      rows.length
        ? h(
            "table",
            { className: "dsh-env-diff" },
            h(
              "tbody",
              null,
              rows.map((row, index) =>
                h(
                  "tr",
                  { key: `${row.key}-${row.action}-${index}` },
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
                    row.action === "remove" ? "—" : String(row.value ?? ""),
                  ),
                ),
              ),
            ),
          )
        : h("div", { className: "dsh-env-empty" }, "标记没有 [env] 变化，激活只切换当前项目。"),
      preview?.manual
        ? h(
            "div",
            { className: "dsh-env-muted", style: { marginTop: "8px" } },
            `另有 ${preview.manual} 个手动添加的项目变量保持不变。`,
          )
        : null,
      error ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error) : null,
    );
  }

  return { ProjectActivateModal };
}
