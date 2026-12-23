import { describe, expect, it } from "vitest";
import { FEEDBACK_REPO, feedbackDiagnostics, feedbackIssueUrl } from "../src/client/feedback.js";

const context = {
  version: "0.9.4",
  platform: "win32",
  scope: "project",
  locale: "zh" as const,
  userAgent: "test-agent",
  now: new Date("2026-12-10T12:00:00.000Z"),
};

describe("feedback diagnostics", () => {
  it("includes environment fields without variable data", () => {
    const text = feedbackDiagnostics(context);
    expect(text).toContain("- Version: 0.9.4");
    expect(text).toContain("- Platform: win32");
    expect(text).toContain("- Scope: project");
    expect(text).toContain("- Locale: zh");
    expect(text).toContain("- User agent: test-agent");
    expect(text).not.toContain("FOO=");
  });

  it("builds a prefilled bug report URL with a localized body", () => {
    const url = new URL(feedbackIssueUrl("bug", context));
    expect(`${url.origin}${url.pathname}`).toBe(`${FEEDBACK_REPO}/issues/new`);
    expect(url.searchParams.get("title")).toBe("[Bug] ");
    expect(url.searchParams.get("body")).toContain("### 问题描述");
    expect(url.searchParams.get("body")).toContain("- Version: 0.9.4");
  });

  it("builds a feature request URL in English", () => {
    const url = new URL(feedbackIssueUrl("feature", { ...context, locale: "en" }));
    expect(url.searchParams.get("title")).toBe("[Feature] ");
    expect(url.searchParams.get("body")).toContain("### Problem to solve");
    expect(url.searchParams.get("body")).toContain("- Locale: en");
  });

  it("adds a values-free health summary and only the code/trace id of the last error", () => {
    const text = feedbackDiagnostics({
      ...context,
      health: {
        status: "degraded",
        state: "locked",
        warnings: 2,
        failures: 3,
        runtimeStatus: "degraded",
        lastErrorCode: "E_STATE_LOCKED",
        lastErrorTraceId: "9f3c2a1b",
      },
      lastError: "protected key refused [E_UNSAFE_WRITE, trace 9f3c2a1b]",
    });
    expect(text).toContain(
      "- Health: status=degraded, state=locked, warnings=2, recentFailures=3, runtime=degraded",
    );
    expect(text).toContain("- Last error: E_UNSAFE_WRITE, trace 9f3c2a1b");
    expect(text).not.toContain("protected key refused");
  });

  it("falls back to the health last-failure fields when no UI error is present", () => {
    const text = feedbackDiagnostics({
      ...context,
      health: {
        status: "degraded",
        lastErrorCode: "E_FS_WRITE_FAILED",
        lastErrorTraceId: "abc123",
      },
      lastError: "unformatted error text should not be copied",
    });
    expect(text).toContain("- Health: status=degraded");
    expect(text).toContain("- Last error: E_FS_WRITE_FAILED, trace abc123");
    expect(text).not.toContain("unformatted error text");
  });
});
