// R43: standalone runtime action modal split from runtime-actions.ts.
import type { AnyProps, Ui } from "../types.js";
import { errorText } from "../types.js";

export function createLockModal(ui: Ui) {
  const { React, h, useState, callTool, Modal } = ui;
  function LockModal(props: AnyProps) {
    const { runtimeId, versions, locked, onClose, onDone } = props;
    const [version, setVersion] = useState(locked || versions[0] || "");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const run = async (next: any) => {
      setBusy(true);
      setError("");
      try {
        await callTool("runtime_lock", { runtimeId, version: next });
        onDone(next ? `已锁定 ${runtimeId} ${next}` : `已解除 ${runtimeId} 的锁定`);
      } catch (reason) {
        setError(errorText(reason));
        setBusy(false);
      }
    };
    return h(
      Modal,
      {
        title: `版本锁定 · ${runtimeId}`,
        onClose,
        dismissible: !busy,
        footer: h(
          React.Fragment,
          null,
          locked
            ? h(
                "button",
                { className: "dsh-env-btn danger", onClick: () => run(null), disabled: busy },
                busy ? h("span", { className: "dsh-env-spin" }) : null,
                "解除锁定",
              )
            : null,
          h("button", { className: "dsh-env-btn", onClick: onClose, disabled: busy }, "取消"),
          h(
            "button",
            {
              className: "dsh-env-btn primary",
              onClick: () => run(version),
              disabled: busy || !version,
            },
            busy ? h("span", { className: "dsh-env-spin" }) : null,
            locked ? "更新锁定" : "锁定版本",
          ),
        ),
      },
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "锁定到已安装版本"),
        h(
          "select",
          {
            className: "dsh-env-input",
            value: version,
            onChange: (event: any) => setVersion(event.target.value),
          },
          versions.map((item: string) => h("option", { key: item, value: item }, item)),
        ),
      ),
      h(
        "div",
        { className: "dsh-env-muted" },
        "锁定后 runtime_use 切到其他版本会被拒绝，删除锁定版本也会被拒绝；需要 force 或先解锁。",
      ),
      error ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error) : null,
    );
  }
  return LockModal;
}
