/** Minimal, dependency-free locale dictionary for the panel shell. */

export type Locale = "zh" | "en";

type Vars = Record<string, string | number>;

export const MESSAGES: Record<Locale, Record<string, string>> = {
  zh: {
    "app.title": "环境与运行时",
    "app.subtitle":
      "六层作用域叠加，PATH 与运行时版本可追踪、可回滚；PATH 可分段探测，来源（系统/用户/手动目录）可勾选。",
    "app.refresh": "刷新",
    "app.loading": "正在读取环境状态…",
    "app.tab.overview": "总览",
    "app.tab.variables": "变量",
    "app.tab.runtimes": "运行时",
    "app.tab.paths": "PATH",
    "app.tab.snapshots": "快照",
    "app.tab.diagnostics": "体检",
    "app.tab.audit": "审计",
    "app.language": "EN",
    "app.languageTitle": "Switch to English",
    "app.feedback": "反馈",
    "app.feedbackTitle": "报告问题或提出建议",
    "app.github": "GitHub",
    "app.githubTitle": "在 GitHub 打开项目",
    "app.errorCopied": "已复制错误信息",
    "app.renderFailed": "环境面板渲染失败：{message}",
    "app.conflictHint": "另一个 DSH 窗口修改了相同配置，磁盘内容未被覆盖。",
    "app.conflictReload": "重新加载配置",
    "app.conflictTitle": "字段级冲突",
    "app.conflictChoose": "逐项选择保留本窗口的值，或采用磁盘上另一个窗口的值。",
    "app.conflictBase": "基线",
    "app.conflictMine": "我的值",
    "app.conflictDisk": "磁盘值",
    "app.conflictApply": "应用选择并保存",
    "app.conflictDiscard": "放弃我的修改",
    "app.conflictResolved": "冲突已解决并保存",
    "app.conflictDiscarded": "已放弃本窗口的配置修改",
    "common.copy": "复制",
    "common.retry": "重试",
    "feedback.title": "反馈与支持",
    "feedback.projectDesc":
      "DeepSeek Harness 的统一环境与运行时管理器：六层作用域、9 族运行时、43 个工具。",
    "feedback.repo": "项目仓库",
    "feedback.issues": "问题列表",
    "feedback.releases": "版本发布",
    "feedback.marketplace": "插件市场",
    "feedback.intro": "遇到问题或有功能建议？可以直接在 GitHub 提交；附上诊断信息能更快定位。",
    "feedback.bug": "报告问题",
    "feedback.feature": "功能建议",
    "feedback.diagnosticsLabel": "诊断信息（不含变量值或密钥）",
    "feedback.privacy": "反馈会公开在 GitHub Issues。请勿粘贴密钥、令牌或变量值。",
    "feedback.copy": "复制诊断信息",
    "feedback.copied": "已复制诊断信息",
    "feedback.copyFailed": "当前浏览器不允许写入剪贴板",
    "feedback.close": "关闭",
    "common.close": "关闭",
    "audit.title": "审计轨迹",
    "audit.scope": "审计范围",
    "audit.scopeAll": "全部作用域",
    "audit.scopeCurrent": "当前作用域",
    "audit.filterLabel": "操作筛选",
    "audit.op.all": "全部操作",
    "audit.op.apply": "应用",
    "audit.op.rollback": "回滚",
    "audit.op.external": "外部写入",
    "audit.op.reveal": "读取密钥",
    "audit.empty": "还没有审计记录。应用一次变更后会出现在这里。",
    "audit.emptyFiltered": "当前筛选下没有审计记录（{op}）。",
    "audit.window": "仅显示最近 {shown} 条，共 {total} 条",
    "audit.loadMoreCount": "加载更多（{count} 条）",
    "audit.cap": "已加载最近 {shown} 条，共 {total} 条；更多请导出",
    "audit.archiveError": "审计归档写入失败（{count} 条）：{error}",
    "audit.banner":
      "每条记录包含作用域、revision、操作人、触碰的键与掩码 diff；读取明文密钥只记录键名，密钥值不会写入审计文件。",
    "scope.sys": "系统",
    "scope.user": "当前用户",
    "scope.dshGlobal": "DSH 全局",
    "scope.profile": "Profile",
    "scope.session": "会话",
    "scope.project": "项目",
    "os.tab": "系统值",
    "os.title": "系统环境域",
    "os.summary": "一致 {same} · 不同 {differs} · 仅系统 {osOnly} · 仅插件 {pluginOnly}",
    "os.filter": "筛选键或域",
    "os.clearFilter": "清空筛选",
    "os.filterEmpty": "没有匹配的系统变量。",
    "os.loading": "正在读取系统环境…",
    "os.refresh": "重读",
    "os.reveal": "显示密钥值",
    "os.selectImportable": "全选可导入",
    "os.import": "导入 {count}",
    "os.importHint": "把所选系统值生成计划，确认后写入当前作用域",
    "os.importTitle": "导入 {count} 个系统变量到 {scope}",
    "os.columnKey": "键",
    "os.columnStatus": "状态",
    "os.columnPlugin": "插件值",
    "os.columnOs": "系统值",
    "os.columnDomains": "来源域",
    "os.importOne": "选择导入",
    "os.masked": "密钥已掩码",
    "os.duplicates": "系统域大小写重复：{keys}",
    "os.degraded": "部分系统域读取失败（{count} 条告警），下表可能不完整：{detail}",
    "os.scan.ready": "扫描于 {time} · {available}/{total} 域 · {entries} 项",
    "os.scan.degraded": "{available}/{total} 域可读 · {entries} 项 · 扫描于 {time}",
    "os.scan.scanning": "正在扫描系统环境…",
    "os.scan.stale": "缓存于 {time}，正在后台刷新…",
    "os.scan.error": "扫描失败：{detail}",
    "os.scan.unsupported": "当前宿主未提供扫描状态",
    "os.empty": "没有可读的系统环境域。",
    "os.emptyHint": "在管理员进程中重启 DSH 可读取机器级作用域；空结果也可能表示该平台没有对应域。",
    "os.footnote":
      "系统值只读展示；导入会走计划与差异确认，疑似密钥需要按密钥导入。会话（volatile）与 Shell 域永不由插件写入。",
    "overview.os.retry": "重试",
    "overview.os.polling": "扫描仍在后台进行，点击重试",
    "tool.os.title": "系统环境",
    "tool.os.read": "读取",
    "tool.os.import": "导入",
    "tool.os.preparing": "准备中",
    "tool.os.running": "执行中…",
    "tool.os.failed": "失败",
    "tool.os.readSummary": "各域 {values} 项 · 不一致 {differs} · 仅系统 {osOnly}",
    "tool.os.importSummary": "计划 {plan} · {changes} 项变更",
    "tool.os.appliedSummary": "已应用 {applied} 项变更",
    "tool.os.importPending": "已生成导入计划，等待应用",
    "tool.os.scan": "{available}/{total} 域 · {entries} 项 · {time}",
    "tool.os.scanRun": "系统环境扫描中…",
    "tool.os.scanError": "扫描失败：{detail}",
    "tool.os.malformed": "结果格式无法识别，已显示原始文本",
    "tool.os.empty": "没有可用的系统域",
    "tool.os.writable": "可写",
    "tool.os.readOnly": "只读",
    "tool.os.duplicates": "大小写重复 {count} 项",
    "tool.os.retry": "重试",
    "tool.os.polling": "扫描仍在后台进行，点击重试",
    "edit.maskedRequired": "请输入新的密钥值（当前值已掩码，不会沿用旧值）。",
    "edit.maskedPlaceholder": "当前密钥已掩码；请输入新值",
    "edit.maskedHint": "当前值不会回显；保存会用这里输入的新值替换旧密钥，留空不会保留旧值。",
    "variables.effectiveShown": "已加载 {shown} / {total} 条生效变量。",
    "variables.loadMore": "加载更多",
    "variables.hide": "隐藏",
    "runtime.lockfile.cwd": "项目目录",
    "variables.loadingMore": "加载中…",
    "variables.capNote":
      "该作用域共有 {total} 个变量，当前仅载入 {shown} 条（达到单次载入上限）；完整内容请使用导出或减少变量数量。",
    "path.readOnly": "当前作用域只读，不能切换运行时版本",
    "path.shadowedOnly": "已遮蔽",
    "overview.effectivePartial": "当前作用域跨层合并 · 已载入 {shown} / {total}",
    "overview.jobsCollapse": "收起任务列表",
    "overview.jobsExpand": "展开全部 {count} 条任务",
    "runtime.import.scanFailed": "扫描失败，请查看下方错误信息。",
  },
  en: {
    "app.title": "Environment & runtimes",
    "app.subtitle":
      "Six stacked scopes with traceable, reversible PATH and runtime versions; PATH can be segmented and sources (system/user/manual) selected.",
    "app.refresh": "Refresh",
    "app.loading": "Reading environment state…",
    "app.tab.overview": "Overview",
    "app.tab.variables": "Variables",
    "app.tab.runtimes": "Runtimes",
    "app.tab.paths": "PATH",
    "app.tab.snapshots": "Snapshots",
    "app.tab.diagnostics": "Diagnostics",
    "app.tab.audit": "Audit",
    "app.language": "中文",
    "app.languageTitle": "切换到中文",
    "app.feedback": "Feedback",
    "app.feedbackTitle": "Report a problem or suggest a feature",
    "app.github": "GitHub",
    "app.githubTitle": "Open the project on GitHub",
    "app.errorCopied": "Error copied",
    "app.renderFailed": "The environment panel failed to render: {message}",
    "app.conflictHint":
      "Another DSH window changed overlapping configuration; the disk copy was not overwritten.",
    "app.conflictReload": "Reload configuration",
    "app.conflictTitle": "Field-level conflicts",
    "app.conflictChoose":
      "Choose this window's value or the disk value from the other window for each field.",
    "app.conflictBase": "Base",
    "app.conflictMine": "Mine",
    "app.conflictDisk": "Disk",
    "app.conflictApply": "Apply choices and save",
    "app.conflictDiscard": "Discard my changes",
    "app.conflictResolved": "Conflicts resolved and saved",
    "app.conflictDiscarded": "Discarded this window's configuration changes",
    "common.copy": "Copy",
    "common.retry": "Retry",
    "feedback.title": "Feedback & support",
    "feedback.projectDesc":
      "Unified environment and runtime manager for DeepSeek Harness with six scopes, nine runtime families, and 43 tools.",
    "feedback.repo": "Repository",
    "feedback.issues": "Issues",
    "feedback.releases": "Releases",
    "feedback.marketplace": "Marketplace",
    "feedback.intro":
      "Found a problem or have an idea? Open a GitHub issue with diagnostics attached so it can be triaged faster.",
    "feedback.bug": "Report a problem",
    "feedback.feature": "Suggest a feature",
    "feedback.diagnosticsLabel": "Diagnostics (no variable values or secrets)",
    "feedback.privacy":
      "Feedback is public on GitHub Issues. Do not paste secrets, tokens, or variable values.",
    "feedback.copy": "Copy diagnostics",
    "feedback.copied": "Diagnostics copied",
    "feedback.copyFailed": "The browser blocked clipboard access",
    "feedback.close": "Close",
    "common.close": "Close",
    "audit.title": "Audit trail",
    "audit.scope": "Audit scope",
    "audit.scopeAll": "All scopes",
    "audit.scopeCurrent": "Current scope",
    "audit.filterLabel": "Filter by operation",
    "audit.op.all": "All operations",
    "audit.op.apply": "Apply",
    "audit.op.rollback": "Rollback",
    "audit.op.external": "External write",
    "audit.op.reveal": "Secret reveal",
    "audit.empty": "No audit records yet. Apply a change and it appears here.",
    "audit.emptyFiltered": "No audit records match this filter ({op}).",
    "audit.window": "Showing the latest {shown} of {total} entries",
    "audit.loadMoreCount": "Load more ({count} entries)",
    "audit.cap": "Loaded the latest {shown} of {total} entries; export for more",
    "audit.archiveError": "Audit archive write failed ({count}): {error}",
    "audit.banner":
      "Each row carries the scope, revision, actor, touched keys and a masked diff; a clear-text reveal records key names only, never values.",
    "scope.sys": "System",
    "scope.user": "Current user",
    "scope.dshGlobal": "DSH global",
    "scope.profile": "Profile",
    "scope.session": "Session",
    "scope.project": "Project",
    "os.tab": "System values",
    "os.title": "Environment domains",
    "os.summary": "same {same} · differ {differs} · OS-only {osOnly} · plugin-only {pluginOnly}",
    "os.filter": "Filter keys or domains",
    "os.clearFilter": "Clear filter",
    "os.filterEmpty": "No system variables match the filter.",
    "os.loading": "Reading the system environment…",
    "os.refresh": "Re-read",
    "os.reveal": "Show secret values",
    "os.selectImportable": "Select importable",
    "os.import": "Import {count}",
    "os.importHint": "Stage the selected OS values as one plan before writing",
    "os.importTitle": "Import {count} OS variables into {scope}",
    "os.columnKey": "Key",
    "os.columnStatus": "Status",
    "os.columnPlugin": "Plugin value",
    "os.columnOs": "OS value",
    "os.columnDomains": "Domains",
    "os.importOne": "Select for import",
    "os.masked": "Secret masked",
    "os.duplicates": "Case-duplicate OS keys: {keys}",
    "os.degraded":
      "Some domains could not be read ({count} warnings), so the table may be incomplete: {detail}",
    "os.scan.ready": "Scanned {time} · {available}/{total} domains · {entries} values",
    "os.scan.degraded": "{available}/{total} domains readable · {entries} values · scanned {time}",
    "os.scan.scanning": "Scanning the system environment…",
    "os.scan.stale": "Cached {time}; refreshing in the background…",
    "os.scan.error": "Scan failed: {detail}",
    "os.scan.unsupported": "This host does not expose scan status",
    "os.empty": "No readable environment domain.",
    "os.emptyHint":
      "Restart DSH in an elevated process to read the machine scope; an empty result can also mean the platform has no such domain.",
    "os.footnote":
      "OS values are read-only here; import stages a reviewed plan. Volatile and shell domains are never written by this plugin.",
    "overview.os.retry": "Retry",
    "overview.os.polling": "The scan is still running in the background; click to retry",
    "tool.os.title": "System environment",
    "tool.os.read": "Read",
    "tool.os.import": "Import",
    "tool.os.preparing": "Preparing",
    "tool.os.running": "Running…",
    "tool.os.failed": "Failed",
    "tool.os.readSummary": "{values} values across domains · {differs} differ · {osOnly} OS-only",
    "tool.os.importSummary": "Plan {plan} · {changes} changes",
    "tool.os.appliedSummary": "Applied {applied} changes",
    "tool.os.importPending": "Import plan staged; waiting for apply",
    "tool.os.scan": "{available}/{total} domains · {entries} values · {time}",
    "tool.os.scanRun": "Scanning the system environment…",
    "tool.os.scanError": "Scan failed: {detail}",
    "tool.os.malformed": "Unrecognized result shape; showing raw text",
    "tool.os.empty": "No system domain is available",
    "tool.os.writable": "writable",
    "tool.os.readOnly": "read-only",
    "tool.os.duplicates": "{count} case-duplicate keys",
    "tool.os.retry": "Retry",
    "tool.os.polling": "The scan is still running in the background; click to retry",
    "edit.maskedRequired": "Enter a new secret value; the masked value is never reused.",
    "edit.maskedPlaceholder": "Current secret is masked; enter a new value",
    "edit.maskedHint":
      "The current value is not echoed. Saving replaces the old secret with the value entered here; leaving it blank does not keep the old value.",
    "variables.effectiveShown": "Loaded {shown} of {total} effective variables.",
    "variables.loadMore": "Load more",
    "variables.hide": "Hide",
    "runtime.lockfile.cwd": "Project directory",
    "variables.loadingMore": "Loading…",
    "variables.capNote":
      "This scope has {total} variables; only {shown} are loaded (single-load cap). Use export or reduce the variable count for the complete set.",
    "path.readOnly": "This scope is read-only; runtime version cannot be switched here",
    "path.shadowedOnly": "Shadowed",
    "overview.effectivePartial": "Merged across scopes · {shown} of {total} loaded",
    "overview.jobsCollapse": "Collapse jobs",
    "overview.jobsExpand": "Show all {count} jobs",
    "runtime.import.scanFailed": "Scan failed; see the error below.",
  },
};

/** Accept a browser language tag or a saved preference. */
export function normalizeLocale(value: unknown): Locale {
  return String(value ?? "")
    .toLowerCase()
    .startsWith("en")
    ? "en"
    : "zh";
}

/** Translate one key, substituting `{name}` placeholders. */
export function translate(locale: Locale, key: string, vars: Vars = {}): string {
  const text = MESSAGES[locale][key] ?? MESSAGES.zh[key] ?? key;
  return text.replace(/\{([A-Za-z0-9_]+)\}/gu, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}

export interface I18n {
  getLocale(): Locale;
  setLocale(next: Locale): Locale;
  toggle(): Locale;
  t(key: string, vars?: Vars): string;
}

/** Build a locale store that persists the choice when storage is available. */
export function createI18n(
  options: { language?: string; storage?: Pick<Storage, "getItem" | "setItem"> } = {},
): I18n {
  let current: Locale;
  try {
    current = normalizeLocale(
      options.storage?.getItem("dsh-env.locale") ?? options.language ?? "zh",
    );
  } catch {
    current = normalizeLocale(options.language);
  }
  const save = (next: Locale): Locale => {
    current = next;
    try {
      options.storage?.setItem("dsh-env.locale", next);
    } catch {
      // Private mode may reject storage writes; the in-memory choice still works.
    }
    return current;
  };
  return {
    getLocale: () => current,
    setLocale: save,
    toggle: () => save(current === "zh" ? "en" : "zh"),
    t: (key, vars) => translate(current, key, vars),
  };
}
