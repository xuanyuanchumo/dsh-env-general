import type * as ReactNS from "react";
import type {
  AuditData,
  DiagnosticView,
  EffectiveEntryView,
  EnvEntryView,
  OsStatusData,
  OverviewData,
  RuntimeView,
  ScopeView,
  UpdateReportView,
} from "./contracts.js";
import type { OverviewPrefs, RuntimePrefs } from "./ui-prefs.js";

export type AnyRecord = Record<string, any>;
export type AnyProps = Record<string, any>;
export type Handler = (...args: any[]) => any;
export type Locale = "zh" | "en";

export type ModalKind =
  | "edit"
  | "plan"
  | "import"
  | "export"
  | "lock"
  | "confirm"
  | "versions"
  | "install"
  | "use"
  | "runtime-add"
  | "runtime-root"
  | "version-sources"
  | "runtime-import"
  | "runtime-lockfile"
  | "runtime-select"
  | "project"
  | "project-activate"
  | "sources"
  | "feedback";

export interface ModalState {
  kind: ModalKind;
  scope?: string;
  initial?: AnyRecord | string;
  title?: string;
  plan?: AnyRecord;
  runtimeId?: string;
  versions?: string[];
  locked?: string;
  focusVersion?: string;
  runtimes?: AnyRecord[];
  keyName?: string;
  [key: string]: any;
}

export interface PanelModel {
  data: OverviewData | null;
  /** Weakly-consistent OS scan projection for the overview card. */
  osStatus: OsStatusData | null;
  osStatusError: string;
  osStatusExhausted: boolean;
  reloadOsStatus: Handler;
  detailLoading: boolean;
  pageBusy: boolean;
  loadMoreEntries: Handler;
  loadEffective: Handler;
  loadMoreEffective: Handler;
  /** Increments after a write settles; lazy tabs use it to re-read their own data. */
  refreshToken: number;
  scopes: ScopeView[];
  entries: EnvEntryView[];
  effectiveEntries: EffectiveEntryView[];
  filtered: EnvEntryView[];
  filteredEffective: EffectiveEntryView[];
  diagnostics: DiagnosticView[];
  runtimeRows: RuntimeView[];
  selectedRuntimes: RuntimeView[];
  scopeRow?: ScopeView;
  scopeLabel: string;
  scope: string;
  scopeReadOnly: boolean;
  tab: string;
  audit: AuditData | null;
  updateReport: UpdateReportView | null;
  auditScoped: boolean;
  auditOp: string;
  auditBusy: boolean;
  updateBusy: boolean;
  filter: string;
  kindFilter: string;
  runtimeFilter: string;
  runtimeQuery: string;
  variableMode: string;
  revealed: Record<string, string>;
  visibleRuntimes: RuntimeView[];
  installedCount: number;
  errors: number;
  warnings: number;
  updateTime: string;
  updateCounts: { update: number; available: number; current: number; unavailable: number };
  overviewPrefs: OverviewPrefs;
  runtimePrefs: RuntimePrefs;
  setOverviewPrefs: (value: OverviewPrefs) => void;
  setRuntimePrefs: (value: RuntimePrefs) => void;
  resetOverviewPrefs: Handler;
  resetRuntimePrefs: Handler;
  setModal: (value: ModalState | null) => void;
  setScope: (value: string) => void;
  setTab: (value: string) => void;
  openScope: (value: string) => void;
  setFilter: (value: string) => void;
  setKindFilter: (value: string) => void;
  setRuntimeFilter: (value: string) => void;
  setVariableMode: (value: string) => void;
  setAuditScoped: (value: boolean) => void;
  setAuditOp: (value: string) => void;
  load: Handler;
  loadAudit: Handler;
  runUpdateCheck: Handler;
  openVersions: Handler;
  openProject: Handler;
  openImport: Handler;
  openExport: Handler;
  openAdd: Handler;
  openSources: Handler;
  openEdit: Handler;
  openVault: Handler;
  openDelete: Handler;
  openOverride: Handler;
  openMask: Handler;
  openFix: Handler;
  openInstall: Handler;
  openLock: Handler;
  openUse: Handler;
  openRollback: Handler;
  openPlan: Handler;
  planDone: Handler;
  reveal: Handler;
  hideRevealed: Handler;
  copyValue: Handler;
  updateBadge: Handler;
  downloadAudit: Handler;
  downloadAuditCsv: Handler;
  callTool: <T = any>(
    name: string,
    args?: AnyRecord,
    options?: { signal?: AbortSignal },
  ) => Promise<T>;
  subscribeChanges?: (listener: () => void) => () => void;
  notify: (text: string, kind?: ToastKind) => void;
}

export type OverviewPageProps = Pick<
  PanelModel,
  | "data"
  | "detailLoading"
  | "scopes"
  | "selectedRuntimes"
  | "installedCount"
  | "effectiveEntries"
  | "errors"
  | "warnings"
  | "diagnostics"
  | "runtimeRows"
  | "overviewPrefs"
  | "setOverviewPrefs"
  | "resetOverviewPrefs"
  | "setModal"
  | "setTab"
  | "setVariableMode"
  | "setFilter"
  | "setKindFilter"
  | "openVersions"
  | "openInstall"
  | "openProject"
  | "openScope"
  | "callTool"
  | "notify"
  | "load"
  | "osStatus"
  | "osStatusError"
  | "osStatusExhausted"
  | "reloadOsStatus"
>;

export type VariablesPageProps = Pick<
  PanelModel,
  | "data"
  | "detailLoading"
  | "pageBusy"
  | "loadMoreEntries"
  | "loadEffective"
  | "loadMoreEffective"
  | "refreshToken"
  | "scope"
  | "setScope"
  | "scopeLabel"
  | "variableMode"
  | "setVariableMode"
  | "setFilter"
  | "entries"
  | "setKindFilter"
  | "effectiveEntries"
  | "filter"
  | "kindFilter"
  | "openImport"
  | "scopeReadOnly"
  | "openExport"
  | "openAdd"
  | "filtered"
  | "revealed"
  | "openSources"
  | "reveal"
  | "hideRevealed"
  | "copyValue"
  | "openEdit"
  | "openVault"
  | "openDelete"
  | "openOverride"
  | "openMask"
  | "filteredEffective"
  | "callTool"
  | "openPlan"
>;

export type RuntimePageProps = Pick<
  PanelModel,
  | "data"
  | "runtimeQuery"
  | "visibleRuntimes"
  | "runtimeFilter"
  | "setRuntimeFilter"
  | "runUpdateCheck"
  | "updateBusy"
  | "setModal"
  | "updateReport"
  | "updateTime"
  | "updateCounts"
  | "updateBadge"
  | "runtimePrefs"
  | "setRuntimePrefs"
  | "resetRuntimePrefs"
  | "openVersions"
  | "openInstall"
  | "openLock"
  | "planDone"
  | "scope"
  | "setScope"
  | "callTool"
  | "openUse"
  | "notify"
>;

export type SnapshotsPageProps = Pick<PanelModel, "data" | "scope" | "openRollback">;

export type DiagnosticsPageProps = Pick<
  PanelModel,
  "diagnostics" | "errors" | "warnings" | "scopeReadOnly" | "openFix" | "openExport"
>;

export type AuditPageProps = Pick<
  PanelModel,
  | "audit"
  | "data"
  | "auditScoped"
  | "setAuditScoped"
  | "auditOp"
  | "setAuditOp"
  | "loadAudit"
  | "auditBusy"
  | "downloadAudit"
  | "downloadAuditCsv"
>;

export type TerminalPageProps = Pick<PanelModel, "refreshToken" | "notify" | "callTool"> & {
  /** Jump to the system-values view inside the variables tab. */
  onOpenSystemValues?: () => void;
};

export interface ClientParts {
  EditModal: ReactNS.ComponentType<AnyProps>;
  PlanModal: ReactNS.ComponentType<AnyProps>;
  ConfirmModal: ReactNS.ComponentType<AnyProps>;
  Toast: ReactNS.ComponentType<AnyProps>;
  SourcesModal: ReactNS.ComponentType<AnyProps>;
  ImportModal: ReactNS.ComponentType<AnyProps>;
  ExportModal: ReactNS.ComponentType<AnyProps>;
  VersionsModal: ReactNS.ComponentType<AnyProps>;
  RuntimeSelectModal: ReactNS.ComponentType<AnyProps>;
  RuntimeAddModal: ReactNS.ComponentType<AnyProps>;
  RuntimeRootModal: ReactNS.ComponentType<AnyProps>;
  RuntimeSourcesModal: ReactNS.ComponentType<AnyProps>;
  RuntimeImportModal: ReactNS.ComponentType<AnyProps>;
  RuntimeLockfileModal: ReactNS.ComponentType<AnyProps>;
  ProjectModal: ReactNS.ComponentType<AnyProps>;
  ProjectActivateModal: ReactNS.ComponentType<AnyProps>;
  FeedbackModal: ReactNS.ComponentType<AnyProps>;
  PathPanel: ReactNS.ComponentType<AnyProps>;
  InstallModal: ReactNS.ComponentType<AnyProps>;
  UseModal: ReactNS.ComponentType<AnyProps>;
  LockModal: ReactNS.ComponentType<AnyProps>;
  MachineModeBar: ReactNS.ComponentType<AnyProps>;
  OverviewPage: ReactNS.ComponentType<OverviewPageProps>;
  VariablesPage: ReactNS.ComponentType<VariablesPageProps>;
  RuntimePage: ReactNS.ComponentType<RuntimePageProps>;
  SnapshotsPage: ReactNS.ComponentType<SnapshotsPageProps>;
  DiagnosticsPage: ReactNS.ComponentType<DiagnosticsPageProps>;
  AuditPage: ReactNS.ComponentType<AuditPageProps>;
  TerminalPage: ReactNS.ComponentType<TerminalPageProps>;
}

export type H = typeof ReactNS.createElement;

export type ToastKind = "ok" | "error";

export interface ToastState {
  text: string;
  kind: ToastKind;
}

export interface Ui {
  React: typeof ReactNS;
  h: H;
  useState: typeof ReactNS.useState;
  useEffect: typeof ReactNS.useEffect;
  useMemo: typeof ReactNS.useMemo;
  useCallback: typeof ReactNS.useCallback;
  request: <T = any>(path: string, init?: RequestInit) => Promise<T>;
  callTool: <T = any>(
    name: string,
    args?: AnyRecord,
    options?: { signal?: AbortSignal },
  ) => Promise<T>;
  subscribeChanges?: (listener: () => void) => () => void;
  /** Observe field-level configuration conflicts from any component's tool call. */
  subscribeConfigConflict?: (
    listener: (fields: ConfigConflictFieldView[], reason: unknown) => void,
  ) => () => void;
  ensureStyles: () => () => void;
  icon: (name: string, size?: number) => ReactNS.ReactNode;
  badge: (text: string, className?: string) => ReactNS.ReactNode;
  scopeLabelOf: (id: string) => string;
  t: (key: string, vars?: Record<string, string | number>) => string;
  getLocale: () => Locale;
  setLocale: (locale: Locale) => Locale;
  toggleLocale: () => Locale;
  subscribeLocale?: (fn: () => void) => () => void;
  Modal: ReactNS.ComponentType<AnyProps>;
  ConfirmModal: ReactNS.ComponentType<AnyProps>;
  Toast: ReactNS.ComponentType<AnyProps>;
  formatTime: (value: unknown) => string;
  downloadText: (filename: string, text: string) => void;
  PANEL_ID: string;
  ACCENT: string;
}

/**
 * Human-readable error line that keeps the stable code and trace id visible.
 * Plain errors keep their original message; already-decorated messages are
 * left untouched so repeated formatting cannot stack suffixes.
 */
export function errorText(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : String(reason);
  const value = reason as { code?: unknown; traceId?: unknown; details?: unknown } | null;
  const details =
    value?.details && typeof value.details === "object" && !Array.isArray(value.details)
      ? (value.details as { traceId?: unknown })
      : undefined;
  const code = typeof value?.code === "string" && value.code.length > 0 ? value.code : undefined;
  const traceId =
    typeof value?.traceId === "string" && value.traceId.length > 0
      ? value.traceId
      : typeof details?.traceId === "string" && details.traceId.length > 0
        ? details.traceId
        : undefined;
  if (!code && !traceId) return message;
  const suffix = [code, traceId ? `trace ${traceId}` : undefined].filter(Boolean).join(", ");
  if (message.includes(suffix)) return message;
  if (code && traceId && message.includes(code) && message.includes(traceId)) return message;
  return `${message} [${suffix}]`;
}

export interface ConfigConflictFieldView {
  path: string;
  base: string;
  mine: string;
  disk: string;
}

/** True when the server rejected a save because another window changed the same fields. */
export function isConfigConflict(message: string): boolean {
  return /configuration changed by another DSH window/u.test(message);
}

/** Extract field-level conflict details from an API error without trusting its shape. */
export function conflictFields(reason: unknown): ConfigConflictFieldView[] {
  const details = (reason as { details?: { conflicts?: unknown } } | null)?.details;
  if (!details || !Array.isArray(details.conflicts)) return [];
  const fields: ConfigConflictFieldView[] = [];
  for (const value of details.conflicts) {
    if (!value || typeof value !== "object") continue;
    const row = value as Record<string, unknown>;
    if (
      typeof row.path !== "string" ||
      typeof row.mine !== "string" ||
      typeof row.disk !== "string"
    ) {
      continue;
    }
    fields.push({
      path: row.path,
      base: typeof row.base === "string" ? row.base : "",
      mine: row.mine,
      disk: row.disk,
    });
  }
  return fields;
}
