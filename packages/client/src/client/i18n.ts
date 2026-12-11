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
    "common.copy": "复制",
    "common.retry": "重试",
    "feedback.title": "反馈与支持",
    "feedback.projectDesc":
      "DeepSeek Harness 的统一环境与运行时管理器：六层作用域、9 族运行时、41 个工具。",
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
    "scope.sys": "系统",
    "scope.user": "当前用户",
    "scope.dshGlobal": "DSH 全局",
    "scope.profile": "Profile",
    "scope.session": "会话",
    "scope.project": "项目",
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
    "common.copy": "Copy",
    "common.retry": "Retry",
    "feedback.title": "Feedback & support",
    "feedback.projectDesc":
      "Unified environment and runtime manager for DeepSeek Harness with six scopes, nine runtime families, and 41 tools.",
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
    "scope.sys": "System",
    "scope.user": "Current user",
    "scope.dshGlobal": "DSH global",
    "scope.profile": "Profile",
    "scope.session": "Session",
    "scope.project": "Project",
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
