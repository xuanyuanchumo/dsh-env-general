import type { Locale } from "./types.js";

export const FEEDBACK_REPO = "https://github.com/xuanyuanchumo/dsh-env-general";
export const REPO_URL = FEEDBACK_REPO;
export const ISSUES_URL = `${REPO_URL}/issues`;
export const RELEASES_URL = `${REPO_URL}/releases`;
export const MARKETPLACE_URL = "https://github.com/awesome-dsh-plugin/awesome-dsh-plugin";

export type FeedbackKind = "bug" | "feature";

/** Values-free health/failure summary safe to attach to a public issue. */
export interface FeedbackHealthSummary {
  status?: string;
  state?: string;
  warnings?: number;
  failures?: number;
  runtimeStatus?: string;
  lastErrorCode?: string;
  lastErrorTraceId?: string;
}

export interface FeedbackContext {
  version?: string;
  platform?: string;
  scope?: string;
  locale: Locale;
  userAgent?: string;
  now?: Date;
  /** Values-free engine health summary; never include values or file contents. */
  health?: FeedbackHealthSummary;
  /** Last formatted UI error; only its stable code/trace id are extracted. */
  lastError?: string;
}

/** Environment-only diagnostics. Never pass variable values or credentials here. */
export function feedbackDiagnostics(context: FeedbackContext): string {
  const now = context.now ?? new Date();
  const time = Number.isNaN(now.getTime()) ? "unknown" : now.toISOString();
  const lines = [
    "### Environment",
    `- Version: ${context.version || "unknown"}`,
    `- Platform: ${context.platform || "unknown"}`,
    `- Scope: ${context.scope || "unknown"}`,
    `- Locale: ${context.locale}`,
    `- Time: ${time}`,
  ];
  if (context.userAgent) lines.push(`- User agent: ${context.userAgent}`);
  if (context.health) {
    const parts = [
      context.health.status ? `status=${context.health.status}` : undefined,
      context.health.state ? `state=${context.health.state}` : undefined,
      typeof context.health.warnings === "number"
        ? `warnings=${context.health.warnings}`
        : undefined,
      typeof context.health.failures === "number"
        ? `recentFailures=${context.health.failures}`
        : undefined,
      context.health.runtimeStatus ? `runtime=${context.health.runtimeStatus}` : undefined,
    ].filter(Boolean);
    if (parts.length > 0) lines.push(`- Health: ${parts.join(", ")}`);
  }
  const match =
    typeof context.lastError === "string"
      ? /\[(E_[A-Z0-9_]+)(?:, trace ([A-Za-z0-9._:-]+))?\]/u.exec(context.lastError)
      : null;
  const code = match?.[1] ?? context.health?.lastErrorCode;
  const traceId = match?.[2] ?? context.health?.lastErrorTraceId;
  if (code || traceId) {
    lines.push(
      `- Last error: ${[code, traceId ? `trace ${traceId}` : undefined].filter(Boolean).join(", ")}`,
    );
  }
  return lines.join("\n");
}

function bodyFor(kind: FeedbackKind, context: FeedbackContext): string {
  const prompts =
    context.locale === "zh"
      ? kind === "bug"
        ? ["### 问题描述", "", "### 复现步骤", "", "### 期望结果"]
        : ["### 想解决的问题", "", "### 期望的体验"]
      : kind === "bug"
        ? ["### What happened", "", "### Steps to reproduce", "", "### Expected result"]
        : ["### Problem to solve", "", "### Proposed experience"];
  return [feedbackDiagnostics(context), "", ...prompts].join("\n");
}

/** Build a prefilled GitHub issue link; diagnostics are included for triage. */
export function feedbackIssueUrl(kind: FeedbackKind, context: FeedbackContext): string {
  const title = kind === "bug" ? "[Bug] " : "[Feature] ";
  const params = new URLSearchParams({ title, body: bodyFor(kind, context) });
  return `${ISSUES_URL}/new?${params.toString()}`;
}
