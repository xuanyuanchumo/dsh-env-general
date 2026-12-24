// R43: app shell modal and toast host split from app-shell.ts.
import type * as ReactNS from "react";
import type { InstallResultView } from "./contracts.js";
import type { ToastState, ClientParts, ModalState, AnyRecord, Ui } from "./types.js";

export interface AppShellModalProps {
  h: Ui["h"];
  parts: ClientParts;
  modal: ModalState | null;
  data: { version?: string; platform?: string } | null;
  error: string | null;
  scope: string;
  setModal: (value: ModalState | null) => void;
  openPlan: (plan: any, title: string) => void;
  planDone: (message: string) => void;
  notify: (text: string, kind?: "ok" | "error") => void;
  reload: () => void;
  setUpdateReport: (value: null) => void;
  toast: ToastState | null;
}

export function renderAppShellModals(props: AppShellModalProps): ReactNS.ReactNode[] {
  const {
    h,
    parts,
    modal,
    data,
    error,
    scope,
    setModal,
    openPlan,
    planDone,
    notify,
    reload,
    setUpdateReport,
    toast,
  } = props;
  const {
    EditModal,
    PlanModal,
    ImportModal,
    ExportModal,
    LockModal,
    ConfirmModal,
    VersionsModal,
    InstallModal,
    UseModal,
    RuntimeAddModal,
    RuntimeRootModal,
    RuntimeSourcesModal,
    RuntimeImportModal,
    RuntimeLockfileModal,
    RuntimeSelectModal,
    ProjectModal,
    ProjectActivateModal,
    FeedbackModal,
    SourcesModal,
    Toast,
  } = parts;
  return [
    modal?.kind === "edit"
      ? h(EditModal, {
          scope: modal.scope,
          initial: modal.initial,
          title: modal.title,
          onClose: () => setModal(null),
          onPlan: openPlan,
        })
      : null,
    modal?.kind === "plan"
      ? h(PlanModal, {
          plan: modal.plan,
          title: modal.title,
          onClose: () => setModal(null),
          onDone: planDone,
        })
      : null,
    modal?.kind === "import"
      ? h(ImportModal, {
          scope: modal.scope,
          onClose: () => setModal(null),
          onPlan: openPlan,
        })
      : null,
    modal?.kind === "export"
      ? h(ExportModal, {
          scope: modal.scope,
          onClose: () => setModal(null),
          onDone: notify,
        })
      : null,
    modal?.kind === "lock"
      ? h(LockModal, {
          runtimeId: modal.runtimeId,
          versions: modal.versions,
          locked: modal.locked,
          onClose: () => setModal(null),
          onDone: planDone,
        })
      : null,
    modal?.kind === "confirm" ? h(ConfirmModal, { ...modal, onClose: () => setModal(null) }) : null,
    modal?.kind === "versions"
      ? h(VersionsModal, {
          runtimeId: modal.runtimeId,
          locked: modal.locked,
          focusVersion: modal.focusVersion,
          onClose: () => setModal(null),
          onChanged: () => {
            setUpdateReport(null);
            reload();
          },
        })
      : null,
    modal?.kind === "install"
      ? h(InstallModal, {
          runtimeId: modal.runtimeId,
          row: modal.row,
          onClose: () => setModal(null),
          onDone: (result: InstallResultView) =>
            planDone(
              `已安装 ${result?.runtimeId || modal.runtimeId} ${result?.version || ""}${
                result?.path ? ` → ${result.path}` : ""
              }`,
            ),
        })
      : null,
    modal?.kind === "use"
      ? h(UseModal, {
          runtimeId: modal.runtimeId,
          versions: modal.versions,
          scope: modal.scope,
          scopeLabel: modal.scopeLabel,
          locked: modal.locked,
          initial: modal.initial,
          active: modal.active,
          envKey: modal.envKey,
          defaultEnvKey: modal.defaultEnvKey,
          envKeyOverride: modal.envKeyOverride,
          builtinVersions: modal.builtinVersions,
          root: modal.root,
          onClose: () => setModal(null),
          onDone: planDone,
        })
      : null,
    modal?.kind === "runtime-add"
      ? h(RuntimeAddModal, {
          initial: modal.initial,
          onClose: () => setModal(null),
          onDone: planDone,
        })
      : null,
    modal?.kind === "runtime-root"
      ? h(RuntimeRootModal, {
          initial: modal.row,
          notify,
          onClose: () => setModal(null),
          onChanged: () => reload(),
          onDone: planDone,
        })
      : null,
    modal?.kind === "version-sources"
      ? h(RuntimeSourcesModal, {
          runtimeId: modal.runtimeId,
          onClose: () => {
            setModal(null);
            reload();
          },
        })
      : null,
    modal?.kind === "runtime-import"
      ? h(RuntimeImportModal, {
          cwd: modal.cwd,
          onChanged: () => reload(),
          onClose: () => {
            setModal(null);
            reload();
          },
        })
      : null,
    modal?.kind === "runtime-lockfile"
      ? h(RuntimeLockfileModal, {
          cwd: modal.cwd,
          onChanged: () => reload(),
          onClose: () => {
            setModal(null);
            reload();
          },
        })
      : null,
    modal?.kind === "runtime-select"
      ? h(RuntimeSelectModal, {
          runtimes: modal.runtimes,
          onClose: () => setModal(null),
          onDone: planDone,
        })
      : null,
    modal?.kind === "project"
      ? h(ProjectModal, {
          onClose: () => setModal(null),
          onPreview: (preview: AnyRecord) =>
            setModal({ kind: "project-activate", preview, title: "确认激活项目" }),
          onDone: planDone,
        })
      : null,
    modal?.kind === "project-activate"
      ? h(ProjectActivateModal, {
          preview: modal.preview,
          title: modal.title,
          onClose: () => setModal(null),
          onDone: planDone,
        })
      : null,
    modal?.kind === "feedback"
      ? h(FeedbackModal, {
          version: data?.version,
          platform: data?.platform,
          scope,
          lastError: error || undefined,
          onClose: () => setModal(null),
          notify,
        })
      : null,
    modal?.kind === "sources"
      ? h(SourcesModal, {
          scope: modal.scope,
          keyName: modal.keyName,
          onClose: () => setModal(null),
        })
      : null,
    h(Toast, { toast }),
  ];
}
