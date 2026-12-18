/** UI-facing copies of the host payloads. Fields are intentionally narrow: only what the panel renders. */
export interface ScopeView {
  id: string;
  kind?: string;
  label?: string;
  count?: number;
  readOnly?: boolean;
  origin?: string;
  [key: string]: any;
}

export interface EnvEntryView {
  key: string;
  value?: string;
  kind?: string;
  strategy?: string;
  priority?: number;
  masked?: boolean;
  secret?: boolean;
  owned?: boolean;
  ref?: boolean;
  sources?: string[];
  [key: string]: any;
}

export interface EffectiveEntryView extends EnvEntryView {
  sources: string[];
  owned: boolean;
  [key: string]: any;
}

export interface DiagnosticView {
  severity: string;
  code: string;
  message: string;
  scope: string;
  key?: string;
  fix?: string;
  [key: string]: any;
}

export interface MachineStatusView {
  enabled: boolean;
  panel: boolean;
  elevated: boolean;
  platform: string;
  supported: boolean;
  mode?: "desktop" | "cli" | "unsupported";
  appPath?: string;
  processName?: string;
  canRelaunch?: boolean;
  command?: string;
  reason?: string;
}

export type OsScanState = "idle" | "scanning" | "ready" | "degraded" | "error";

export interface OsScanDomainView {
  id: string;
  available: boolean;
  writable: boolean;
  count: number;
  source?: string;
  reason?: string;
  unresolved?: number;
}

export interface OsScanView {
  state: OsScanState;
  trigger?: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  ageMs?: number;
  stale: boolean;
  refreshing: boolean;
  revision: number;
  cacheMs: number;
  domains: OsScanDomainView[];
  available: number;
  unavailable: number;
  total: number;
  entries: number;
  error?: string;
}

export interface OsStatusData {
  scope?: string;
  platform?: string;
  scan?: OsScanView | null;
  warnings?: string[];
  [key: string]: any;
}

export interface RuntimeView {
  id: string;
  displayName?: string;
  adapter?: string;
  envKey?: string;
  root?: string;
  /** Root used by built-in downloads and fallback installs. */
  nativeRoot?: string;
  /** Root owned by an external manager adapter. */
  adapterRoot?: string;
  /** Versions located under `nativeRoot` (fallback copies when adapter is external). */
  nativeInstalled?: string[];
  rootOverride?: string;
  extraRoots?: string[];
  installRoots?: string[];
  pathPriority?: number;
  launchers?: Array<{ name: string; script: string }>;
  env?: Array<{ key: string; value: string }>;
  installed?: string[];
  active?: string;
  scopeVersion?: string;
  locked?: string;
  selected?: boolean;
  custom?: boolean;
  [key: string]: any;
}

export interface SnapshotView {
  ref: string;
  scope: string;
  revision: number;
  keys: number;
  createdAt: string;
  [key: string]: any;
}

export interface DiffView {
  action: string;
  key?: string;
  [key: string]: any;
}

export interface JournalView {
  seq: number;
  ts: string;
  op: string;
  scope: string;
  actor?: string;
  before?: string;
  keys?: string[];
  diff?: DiffView[];
  [key: string]: any;
}

export interface JobView {
  id: string;
  kind?: "install" | "remove";
  label?: string;
  status?: string;
  progress?: string;
  result?: unknown;
  error?: { code: string; message: string };
  startedAt?: number;
  finishedAt?: number;
  [key: string]: any;
}

export interface ProjectView {
  name?: string;
  origin?: string;
  globs?: string[];
  [key: string]: any;
}

export interface UpdateCheckView {
  runtimeId: string;
  displayName?: string;
  status: "update" | "available" | "current" | "unavailable";
  current?: string;
  currentSource?: string;
  latest?: string;
  latestSameMajor?: string;
  nextMajor?: string;
  latestInstalled?: boolean;
  warning?: string;
  [key: string]: any;
}

export interface UpdateReportView {
  checkedAt: string;
  runtimes: UpdateCheckView[];
  warnings?: string[];
  [key: string]: any;
}

export interface OverviewData {
  version?: string;
  platform?: string;
  scopes?: ScopeView[];
  selectedScope?: string;
  revision?: number;
  partial?: boolean;
  entries?: EnvEntryView[];
  entriesOffset?: number;
  entriesLimit?: number;
  entriesTotal?: number;
  entriesCap?: number;
  effective?: EffectiveEntryView[];
  effectiveOffset?: number;
  effectiveLimit?: number;
  effectiveCount?: number;
  effectiveTotal?: number;
  truncated?: boolean;
  runtimes?: RuntimeView[];
  jobs?: JobView[];
  projects?: ProjectView[];
  activeProject?: {
    scope: string;
    file: string;
    cwd: string;
    activatedAt: string;
  } | null;
  projectFile?: {
    file: string;
    root: string;
    name: string;
    globs: string[];
    env: Record<string, string>;
  } | null;
  snapshots?: SnapshotView[];
  diagnostics?: DiagnosticView[];
  journal?: JournalView[];
  journalTotal?: number;
  warnings?: string[];
  [key: string]: any;
}

export interface AuditData {
  records?: JournalView[];
  total?: number;
  summary?: Record<string, unknown>;
  [key: string]: any;
}

export interface PathSegmentView {
  dir: string;
  source: string;
  index: number;
  managedBy?: string;
  duplicate: boolean;
  sharedWith?: string[];
  exists: boolean;
  isDirectory: boolean;
  hits: Array<{
    runtimeId: string;
    exe?: string;
    version?: string;
    verified?: boolean;
    shadowed?: boolean;
    error?: string;
    [key: string]: any;
  }>;
  [key: string]: any;
}

export interface PathConflictView {
  runtimeId: string;
  segments: Array<string | number>;
  versions?: string[];
  message: string;
  autoFixable: boolean;
  [key: string]: any;
}

export interface PathSummaryView {
  segments: number;
  missing?: number;
  duplicates?: number;
  runtimes?: number;
  shadowed?: number;
  [key: string]: any;
}

export interface PathSettingsView {
  sources: string[];
  roots: string[];
  verify?: boolean;
  [key: string]: any;
}

export interface PathData {
  scope?: string;
  platform?: string;
  settings?: PathSettingsView;
  segments?: PathSegmentView[];
  conflicts?: PathConflictView[];
  summary?: PathSummaryView | null;
  warnings?: string[];
  [key: string]: any;
}

export interface PlanView {
  planId?: string;
  actions?: string[];
  [key: string]: any;
}

export interface InstallResultView {
  runtimeId?: string;
  version?: string;
  [key: string]: any;
}
