// R43: panel action factories split from app.ts.
import type { AuditData, EnvEntryView, PlanView, RuntimeView, SnapshotView } from "./contracts.js";
import type { AnyRecord, ModalState, Ui } from "./types.js";
import { errorText } from "./types.js";
import { fetchAuditTrail } from "./hooks.js";
import { buildAuditCsv } from "./audit-csv.js";

export interface AppActionDeps {
  scope: string;
  tab: string;
  variableMode: string;
  scopeLabel: string;
  auditScoped: boolean;
  revealed: Record<string, string>;
  runtimeRows: RuntimeView[];
  data: any;
  setScope: (value: string) => void;
  setTab: (value: string) => void;
  setVariableMode: (value: string) => void;
  setFilter: (value: string) => void;
  setKindFilter: (value: string) => void;
  setError: (value: string) => void;
  setRevealed: (updater: any) => void;
  setModal: (value: ModalState | null) => void;
  callTool: Ui["callTool"];
  downloadText: Ui["downloadText"];
  notify: (text: string, kind?: "ok" | "error") => void;
  planDone: (message: string) => void;
}

export function createAppActions(deps: AppActionDeps) {
  const {
    scope,
    tab,
    variableMode,
    scopeLabel,
    auditScoped,
    revealed,
    runtimeRows,
    data,
    setScope,
    setTab,
    setVariableMode,
    setFilter,
    setKindFilter,
    setError,
    setRevealed,
    setModal,
    callTool,
    downloadText,
    notify,
    planDone,
  } = deps;
  const openPlan = (plan: PlanView, title: string) =>
    setModal({ kind: "plan", plan, title, scope });
  const openScope = (value: string) => {
    setScope(value);
    setTab("variables");
    // The overview action means "show this scope's own variables", not
    // whichever sub-view (effective/system) was open before.
    setVariableMode("owned");
    setFilter("");
    setError("");
    setRevealed({});
    setKindFilter("all");
  };
  /** No-admin path: stay on the current tab and target the current-user scope. */
  const switchToUserScope = () => {
    setScope("user");
    if (tab === "variables" && variableMode === "system") {
      setVariableMode("owned");
      setFilter("");
      setKindFilter("all");
    }
    setError("");
  };
  const openAdd = () => setModal({ kind: "edit", scope });
  const openEdit = (entry: EnvEntryView) => setModal({ kind: "edit", scope, initial: entry });
  const openImport = () => setModal({ kind: "import", scope });
  const openExport = () => setModal({ kind: "export", scope });
  const openOverride = (entry: EnvEntryView) =>
    setModal({
      kind: "edit",
      scope,
      title: `覆盖 ${entry.key}`,
      initial: {
        key: entry.key,
        value: entry.masked ? "" : entry.value,
        kind: entry.kind,
        masked: entry.masked === true,
        inherited: true,
      },
    });
  const openMask = (entry: EnvEntryView) =>
    setModal({
      kind: "confirm",
      title: `屏蔽 ${entry.key}`,
      message: `将在 ${scope} 写入 mask(${entry.key})，使下层同名变量（来自 ${(entry.sources || []).join("、") || "较低作用域"}）不再生效。更上层仍可重新定义。`,
      confirmLabel: "生成屏蔽计划",
      onConfirm: async () => {
        const plan = await callTool("env_set", {
          scope,
          key: entry.key,
          value: "",
          strategy: "mask",
          dryRun: true,
        });
        setModal({ kind: "plan", plan, title: `屏蔽 ${entry.key}`, scope });
      },
    });
  const copyValue = async (entry: EnvEntryView) => {
    const value =
      revealed[entry.key] !== undefined
        ? revealed[entry.key]
        : entry.masked || entry.secret || entry.kind === "ref"
          ? ""
          : String(entry.value ?? "");
    if (!value) {
      notify(
        entry.masked || entry.secret || entry.kind === "ref"
          ? "密钥或 Vault 引用需要先点击「显示」才能复制"
          : "该变量的值为空",
        "error",
      );
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      notify(`已复制 ${entry.key}`);
    } catch {
      notify("当前浏览器不允许写入剪贴板", "error");
    }
  };
  const openDelete = (entry: EnvEntryView) =>
    setModal({
      kind: "confirm",
      title: `删除 ${entry.key}`,
      message: `将从 ${scope} 删除 ${entry.key}，先生成计划再确认应用。`,
      confirmLabel: "生成删除计划",
      danger: true,
      onConfirm: async () => {
        const plan = await callTool("env_unset", {
          scope,
          keys: [entry.key],
          dryRun: true,
        });
        setModal({ kind: "plan", plan, title: `删除 ${entry.key}`, scope });
      },
    });
  const openVault = (entry: EnvEntryView) =>
    setModal({
      kind: "confirm",
      title: `转入 Vault · ${entry.key}`,
      message: `将 ${entry.key} 的明文存入宿主凭据库，并在 ${scope} 原位替换为引用。插件状态、审计与快照之后只保留 refId。`,
      confirmLabel: "存入并替换",
      onConfirm: async () => {
        const result = await callTool("env_vault_import", { scope, key: entry.key });
        planDone(`已存入 Vault：${result.ref || entry.key}`);
      },
    });
  const openSources = (keyName: string) => setModal({ kind: "sources", scope, keyName });
  const runtimeRow = (runtimeId: string) =>
    (data?.runtimes || []).find((row: RuntimeView) => row.id === runtimeId);
  const openVersions = (runtimeId: string, focusVersion?: string) =>
    setModal({
      kind: "versions",
      runtimeId,
      locked: runtimeRow(runtimeId)?.locked,
      focusVersion,
    });
  const openProject = () => setModal({ kind: "project" });
  const openInstall = (runtimeId: string) =>
    setModal({
      kind: "install",
      runtimeId,
      scope,
      row: runtimeRows.find((row) => row.id === runtimeId),
    });
  const openUse = (row: RuntimeView, initial?: string) =>
    setModal({
      kind: "use",
      runtimeId: row.id,
      versions: row.installed || [],
      locked: row.locked,
      scope,
      scopeLabel,
      initial,
      active: row.scopeVersion || row.active,
      envKey: row.envKey,
      defaultEnvKey: row.defaultEnvKey,
      envKeyOverride: row.envKeyOverride,
      builtinVersions: row.adapter !== "native" ? row.nativeInstalled || [] : [],
      root: row.root,
    });
  const openLock = (row: RuntimeView) =>
    setModal({
      kind: "lock",
      runtimeId: row.id,
      versions: row.installed || [],
      locked: row.locked,
    });
  const openRollback = (snapshot: SnapshotView) =>
    setModal({
      kind: "confirm",
      title: "回滚快照",
      message: `将 ${snapshot.scope} 回滚到 revision ${snapshot.revision}（${snapshot.keys} 个键）。该操作会生成新的 revision。`,
      confirmLabel: "回滚",
      danger: true,
      onConfirm: async () => {
        await callTool("env_rollback", { snapshotRef: snapshot.ref });
        planDone("已回滚到快照");
      },
    });
  const openFix = async () => {
    try {
      const result = await callTool("env_diagnose", { scope, fix: true });
      if (result.plan?.planId) {
        setModal({ kind: "plan", plan: result.plan, title: "一键修复", scope });
      } else {
        notify((result.plan?.actions || []).join("；") || "当前作用域没有可自动修复的问题");
      }
    } catch (reason) {
      setError(errorText(reason));
    }
  };
  const fetchAllAudit = (op = "all") =>
    fetchAuditTrail((name, args) => callTool<AuditData>(name, args), {
      ...(auditScoped ? { scope } : {}),
      ...(op && op !== "all" ? { op } : {}),
    });
  const auditSuffix = (op: string) =>
    `${auditScoped ? scope.replace(/[^a-z0-9_-]/gi, "_") : "all"}${
      op && op !== "all" ? `-${op}` : ""
    }`;
  const downloadAudit = async (op = "all") => {
    try {
      const full = await fetchAllAudit(op);
      const payload = {
        exportedAt: new Date().toISOString(),
        scope: auditScoped ? scope : "all",
        op: op || "all",
        summary: full.summary,
        records: full.records ?? [],
      };
      downloadText(
        `dsh-env-audit-${auditSuffix(op)}-${Date.now()}.json`,
        JSON.stringify(payload, null, 2),
      );
      notify(`已下载 ${payload.records.length} 条审计记录`);
    } catch (reason) {
      setError(errorText(reason));
    }
  };
  const downloadAuditCsv = async (op = "all") => {
    try {
      const full = await fetchAllAudit(op);
      const rows = full.records ?? [];
      downloadText(
        `dsh-env-audit-${auditSuffix(op)}-${Date.now()}.csv`,
        buildAuditCsv(rows as unknown as AnyRecord[]),
      );
      notify(`已下载 ${rows.length} 条审计记录（CSV）`);
    } catch (reason) {
      setError(errorText(reason));
    }
  };
  const reveal = (entry: EnvEntryView) =>
    setModal({
      kind: "confirm",
      title: "显示密钥",
      message: `将在本次会话中显示 ${entry.key} 的明文。请确认当前屏幕环境可信。`,
      confirmLabel: "显示",
      onConfirm: async () => {
        const value = await callTool("env_get", {
          scope,
          key: entry.key,
          reveal: true,
          confirmReveal: true,
        });
        setRevealed((previous: Record<string, string>) => ({
          ...previous,
          [entry.key]: value.value,
        }));
        setModal(null);
      },
    });
  const hideRevealed = (key: string) =>
    setRevealed((previous: Record<string, string>) => {
      const next = { ...previous };
      delete next[key];
      return next;
    });
  return {
    openPlan,
    openScope,
    switchToUserScope,
    openAdd,
    openEdit,
    openImport,
    openExport,
    openOverride,
    openMask,
    copyValue,
    openDelete,
    openVault,
    openSources,
    runtimeRow,
    openVersions,
    openProject,
    openInstall,
    openUse,
    openLock,
    openRollback,
    openFix,
    fetchAllAudit,
    auditSuffix,
    downloadAudit,
    downloadAuditCsv,
    reveal,
    hideRevealed,
  };
}
