import type { MachineStatusView } from "../contracts.js";
import type { AnyProps, Ui } from "../types.js";
import { errorText } from "../types.js";

/** Human-only opt-in for machine-wide environment writes. */
export function createMachineModeBar(ui: Ui) {
  const { React, h, useCallback, useEffect, useState, request, icon, Modal, ConfirmModal } = ui;

  const CONFIRM = "ENABLE_MACHINE_WRITE";

  function MachineModeBar(props: AnyProps) {
    const { notify, onChanged, onOpenUserScope } = props;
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

    const copy = async (text: string | undefined) => {
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        notify("已复制到剪贴板");
        setError("");
      } catch {
        setError("复制失败，请手动选择命令");
      }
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
              ? "开启后 sys 作用域可写；重启 DSH 自动恢复关闭。仅面板可开启，Agent 工具无此入口。无需管理员权限时，可使用「用户」作用域写入当前用户环境（HKCU）。"
              : status?.canRelaunch
                ? "默认关闭，仅由人手动开启；当前未提权，可在提示中复制管理员重启命令。无需管理员权限时，可使用「用户」作用域写入当前用户环境（HKCU）与用户 PATH。"
                : "默认关闭，仅由人手动开启；需要管理员权限，请手动以管理员身份重启 DSH。无需管理员权限时，可使用「用户」作用域写入当前用户环境（HKCU）与用户 PATH。",
          ),
          error ? h("div", { className: "dsh-env-machine-error" }, error) : null,
        ),
        h(
          "div",
          { className: "dsh-env-machine-actions" },
          !status
            ? h("span", { className: "dsh-env-spin" })
            : !status.supported
              ? h("button", { className: "dsh-env-btn ghost", disabled: true }, "机器级写入不可用")
              : status.panel
                ? h(
                    "button",
                    { className: "dsh-env-btn ghost", onClick: () => setNotice("disable") },
                    "关闭机器级写入",
                  )
                : h("button", { className: "dsh-env-btn", onClick: openEnable }, "手动开启"),
          onOpenUserScope
            ? h(
                "button",
                {
                  className: "dsh-env-btn ghost",
                  type: "button",
                  "data-testid": "machine-user-scope",
                  title: "无需管理员权限：切换到用户作用域，写入当前用户环境（HKCU）与用户 PATH",
                  onClick: () => onOpenUserScope(),
                },
                "改用用户作用域（无需管理员）",
              )
            : null,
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
                status?.canRelaunch
                  ? h(
                      "button",
                      {
                        className: "dsh-env-btn",
                        onClick: () => copy(status.command),
                      },
                      "复制命令",
                    )
                  : null,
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
              status?.mode === "desktop"
                ? status?.canRelaunch
                  ? "当前 DSH 桌面不是管理员权限。Windows 不能原地提升进程令牌，DSH 的单实例锁也会让第二个实例直接退出。请先完全退出 DSH，然后在 PowerShell 中运行下面复制的命令（会弹出标准 UAC），或右键 DSH 程序选择“以管理员身份运行”。重新打开后再回到本面板点击“手动开启”。"
                  : [
                      "当前 DSH 桌面不是管理员权限，且无法生成精确的重启命令（",
                      status?.reason === "missing-executable"
                        ? "找不到桌面程序路径"
                        : status?.reason === "generic-process"
                          ? "宿主使用通用运行时进程"
                          : "当前环境不支持",
                      "）。请关闭 DSH，右键 DSH 程序选择“以管理员身份运行”。",
                    ]
                : status?.mode === "cli"
                  ? "当前 DSH 以命令行方式运行。请关闭 DSH，在“以管理员身份运行”的终端中重新执行 dsh，再回到本面板点击“手动开启”。"
                  : "当前宿主不是 Windows 桌面端，无法切换管理员权限。机器级写入仅在 Windows 上可用。",
            ),
            h(
              "div",
              {
                className: "dsh-env-banner info",
                style: { marginTop: "10px" },
                "data-testid": "machine-user-scope-hint",
              },
              "无需管理员权限：关闭本提示后点击「改用用户作用域（无需管理员）」，即可在当前用户环境（HKCU）新增、修改或切换变量，并在 user 作用域切换运行时（项目 / 会话 / Profile / DSH 全局作用域也无需管理员）。",
            ),
            status?.appPath
              ? h(
                  "div",
                  {
                    className: "dsh-env-machine-path",
                    style: {
                      marginTop: "10px",
                      padding: "8px 10px",
                      border: "1px solid var(--dsh-env-border, #d0d5dd)",
                      borderRadius: "6px",
                      wordBreak: "break-all",
                      userSelect: "all",
                      fontSize: "12px",
                    },
                  },
                  status.appPath,
                )
              : null,
            status?.command
              ? h(
                  "div",
                  {
                    style: {
                      marginTop: "8px",
                      padding: "8px 10px",
                      border: "1px solid var(--dsh-env-border, #d0d5dd)",
                      borderRadius: "6px",
                      wordBreak: "break-all",
                      userSelect: "all",
                      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                      fontSize: "12px",
                    },
                  },
                  status.command,
                )
              : null,
            error
              ? h("div", { className: "dsh-env-banner", style: { marginTop: "10px" } }, error)
              : null,
          )
        : null,
    );
  }

  return { MachineModeBar };
}
