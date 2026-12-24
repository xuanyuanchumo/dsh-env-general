// R43: runtime update status view split from app.ts.
import type { RuntimeView, UpdateCheckView } from "./contracts.js";
import type { Ui } from "./types.js";

export interface RuntimeUpdateDeps {
  updateReport: any;
  scope: string;
  callTool: Ui["callTool"];
  planDone: (message: string) => void;
  setModal: (value: any) => void;
  openUse: (row: RuntimeView, initial?: string) => void;
  openVersions: (runtimeId: string, focusVersion?: string) => void;
}

export function createRuntimeUpdateView(ui: Ui, deps: RuntimeUpdateDeps) {
  const { h } = ui;
  const { updateReport, scope, callTool, planDone, setModal, openUse, openVersions } = deps;
  const updateRows = updateReport?.runtimes || [];
  const updateCounts = {
    update: updateRows.filter((row: UpdateCheckView) => row.status === "update").length,
    available: updateRows.filter((row: UpdateCheckView) => row.status === "available").length,
    current: updateRows.filter((row: UpdateCheckView) => row.status === "current").length,
    unavailable: updateRows.filter((row: UpdateCheckView) => row.status === "unavailable").length,
  };
  const updateFor = (id: string) => updateRows.find((row: UpdateCheckView) => row.runtimeId === id);
  const openUpdate = (row: RuntimeView, update: UpdateCheckView, target: string) =>
    setModal({
      kind: "confirm",
      title: `更新 ${row.displayName || row.id}`,
      message: `将安装 ${target}（已安装则直接切换），并把 ${scope} 切换到该版本。当前 ${update.current || "-"} 会保留，可随时切回；写入后仍按版本探测校验，失败自动回滚。`,
      confirmLabel: "更新并切换",
      onConfirm: async () => {
        const result = (await callTool("runtime_update", {
          runtimeId: row.id,
          scope,
          dryRun: false,
        })) as { status?: string; target?: string };
        planDone(
          result.status === "updated"
            ? `已更新 ${row.id} 到 ${result.target || target}`
            : `未更新 ${row.id}：${result.status || "unknown"}`,
        );
      },
    });
  const updateBadge = (row: RuntimeView) => {
    const update = updateFor(row.id);
    if (!update) return null;
    const style = { border: "0", cursor: "pointer" };
    if (update.status === "update") {
      const sameMajor =
        update.latestSameMajor && update.latestSameMajor !== update.current
          ? update.latestSameMajor
          : undefined;
      return h(
        "button",
        {
          className: "dsh-env-badge warn",
          style,
          title: sameMajor
            ? `${update.current || "未安装"} → ${sameMajor}（同主版本；点击更新并切换）`
            : `${update.current || "未安装"} → ${update.nextMajor || update.latest || "?"}（跨主版本；点击查看）`,
          onClick: () =>
            sameMajor
              ? openUpdate(row, update, sameMajor)
              : update.latestInstalled
                ? openUse(row, update.latest)
                : openVersions(row.id, update.latest),
        },
        sameMajor ? `可更新 ${sameMajor}` : `可升级 ${update.nextMajor || update.latest || ""}`,
      );
    }
    if (update.status === "available") {
      return h(
        "button",
        {
          className: "dsh-env-badge path",
          style,
          title: "尚未安装任何版本，点击查看可安装版本",
          onClick: () => openVersions(row.id, update.latest),
        },
        `可安装 ${update.latest || ""}`,
      );
    }
    if (update.status === "unavailable") {
      return h(
        "button",
        {
          className: "dsh-env-badge error",
          style,
          title: `${update.warning || "版本索引不可用"}（点击检查版本源）`,
          onClick: () => setModal({ kind: "version-sources", runtimeId: row.id }),
        },
        "检查失败",
      );
    }
    return null;
  };
  const updateTime = updateReport?.checkedAt
    ? new Date(updateReport.checkedAt).toLocaleTimeString("zh-CN", { hour12: false })
    : "";
  return { updateCounts, updateTime, updateBadge };
}
