import type { MachineStatusView } from "../contracts.js";
import type { AnyProps, Ui } from "../types.js";
import { errorText } from "../types.js";

/** Human-only opt-in for machine-wide environment writes. */
export function createMachineModeBar(ui: Ui) {
  const { React, h, useCallback, useEffect, useState, request, icon, Modal, ConfirmModal } = ui;

  const CONFIRM = "ENABLE_MACHINE_WRITE";

  function MachineModeBar(props: AnyProps) {
    const { notify, onChanged } = props;
    const [status, setStatus] = useState<MachineStatusView | null>(null);
    const [notice, setNotice] = useState<"enable" | "disable" | "elevation" | null>(null);
    const [error, setError] = useState("");

    const loadStatus = useCallback(async () => {
      try {
        const next = await request<MachineStatusView>("api/dsh-env/machine");
        setStatus(next);
        return next;
      } catch (reason) {
        setError(errorText(reason));
        return null;
      }
    }, []);

    useEffect(() => {
      loadStatus();
    }, [loadStatus]);

    const toggle = async (enabled: boolean) => {
      setError("");
      await request("api/dsh-env/machine", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(enabled ? { enabled: true, confirm: CONFIRM } : { enabled: false }),
      });
      const next = await loadStatus();
      setNotice(null);
      notify(enabled ? "机器级写入已开启（本次会话）" : "机器级写入已关闭");
      onChanged?.();
      return next;
    };

    const openEnable = () => {
      setError("");
      setNotice(status?.elevated ? "enable" : "elevation");
    };

    const stateLabel = status?.enabled ? "已开启（本次会话）" : "默认关闭";
    const stateClass = status?.enabled ? "success" : "warn";
    return h(
      React.Fragment,
      null,
      h(
        "div",
        { className: "dsh-env-machine dsh-env-banner info" },
        h("span", { className: "dsh-env-machine-icon" }, icon("lock", 15)),
        h(
          "div",
          { className: "dsh-env-machine-copy" },
          h(
            "div",
            { className: "dsh-env-machine-title" },
            "机器级写入",
            h("span", { className: "dsh-env-badge " + stateClass }, stateLabel),
            status && !status.supported
              ? h("span", { className: "dsh-env-badge error" }, "当前平台不可用")
              : null,
            status?.enabled && !status.elevated
              ? h("span", { className: "dsh-env-badge error" }, "当前未提权")
              : null,
          ),
          h(
            "div",
            { className: "dsh-env-machine-note" },
            status?.enabled
              ? "开启后 sys 作用域可写；重启 DSH 自动恢复关闭。仅面板可开启，Agent 工具无此入口。"
              : "默认关闭，仅由人手动开启；需要管理员权限（不会自动弹 UAC）。",
          ),
          error ? h("div", { className: "dsh-env-machine-error" }, error) : null,
        ),
        h(
          "div",
          { className: "dsh-env-machine-actions" },
          !status
            ? h("span", { className: "dsh-env-spin" })
            : !status.supported
              ? h("button", { className: "dsh-env-btn ghost", disabled: true }, "不可用")
              : status.panel
                ? h(
                    "button",
                    { className: "dsh-env-btn ghost", onClick: () => setNotice("disable") },
                    "关闭机器级写入",
                  )
                : h("button", { className: "dsh-env-btn", onClick: openEnable }, "手动开启"),
        ),
      ),
      notice === "enable"
        ? h(ConfirmModal, {
            title: "开启机器级写入",
            message:
              "这会允许本会话写入 HKLM 系统环境变量（当前仅 Windows），使 sys 作用域的切换真正作用于机器级环境。写入后仍做读回校验；失败会回滚。默认关闭，重启 DSH 后需要重新手动开启。是否继续？",
            confirmLabel: "确认开启",
            danger: true,
            onClose: () => setNotice(null),
            onConfirm: async () => {
              await toggle(true);
            },
          })
        : null,
      notice === "disable"
        ? h(ConfirmModal, {
            title: "关闭机器级写入",
            message:
              "关闭后 sys 作用域立即恢复只读，已写入 HKLM 的值不会自动回退。需要回退时请先在 sys 作用域执行回滚，再关闭。是否继续？",
            confirmLabel: "确认关闭",
            danger: true,
            onClose: () => setNotice(null),
            onConfirm: async () => {
              await toggle(false);
            },
          })
        : null,
      notice === "elevation"
        ? h(
            Modal,
            {
              title: "需要管理员权限",
              onClose: () => setNotice(null),
              footer: h(
                React.Fragment,
                null,
                h("button", { className: "dsh-env-btn", onClick: () => setNotice(null) }, "取消"),
                h(
                  "button",
                  {
                    className: "dsh-env-btn primary",
                    onClick: async () => {
                      const next = await loadStatus();
                      if (next?.elevated) setNotice("enable");
                    },
                  },
                  "重新检测",
                ),
              ),
            },
            h(
              "div",
              { style: { lineHeight: 1.7 } },
              "当前 DSH 不是管理员权限，不能开启机器级写入。请关闭 DSH，右键选择“以管理员身份运行”后重新打开本面板，再点击“手动开启”。本插件不会自动弹 UAC，也不会自行提权。",
            ),
            error
              ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error)
              : null,
          )
        : null,
    );
  }

  return { MachineModeBar };
}
