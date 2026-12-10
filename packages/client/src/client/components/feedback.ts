import type { AnyProps, Ui } from "../types.js";
import {
  ISSUES_URL,
  MARKETPLACE_URL,
  RELEASES_URL,
  REPO_URL,
  feedbackDiagnostics,
  feedbackIssueUrl,
} from "../feedback.js";

export function createFeedbackModal(ui: Ui) {
  const { React, h, Modal, icon, badge, t, getLocale } = ui;

  function FeedbackModal({ version, platform, scope, onClose, notify }: AnyProps) {
    const context = {
      version,
      platform,
      scope,
      locale: getLocale(),
      userAgent: typeof navigator === "undefined" ? undefined : navigator.userAgent,
    };
    const diagnostics = feedbackDiagnostics(context);
    const projectLinks = [
      [REPO_URL, t("feedback.repo")],
      [ISSUES_URL, t("feedback.issues")],
      [RELEASES_URL, t("feedback.releases")],
      [MARKETPLACE_URL, t("feedback.marketplace")],
    ];

    return h(
      Modal,
      {
        title: t("feedback.title"),
        onClose,
        footer: h(
          React.Fragment,
          null,
          h("button", { className: "dsh-env-btn", onClick: onClose }, t("feedback.close")),
          h(
            "button",
            {
              className: "dsh-env-btn primary",
              onClick: async () => {
                try {
                  await navigator.clipboard.writeText(diagnostics);
                  notify(t("feedback.copied"));
                } catch {
                  notify(t("feedback.copyFailed"), "error");
                }
              },
            },
            icon("copy", 13),
            t("feedback.copy"),
          ),
        ),
      },
      h(
        "div",
        { className: "dsh-env-repo-card" },
        h(
          "div",
          { className: "dsh-env-repo-head" },
          h("strong", null, "dsh-env-general"),
          badge(`v${version || "—"}`, "path"),
          h("span", { className: "dsh-env-muted" }, "MIT"),
        ),
        h("div", { className: "dsh-env-muted" }, t("feedback.projectDesc")),
        h(
          "div",
          { className: "dsh-env-feedback-links" },
          projectLinks.map(([href, label]) =>
            h(
              "a",
              { key: label, href, target: "_blank", rel: "noopener noreferrer" },
              icon("external", 12),
              label,
            ),
          ),
        ),
      ),
      h("div", { className: "dsh-env-feedback-intro" }, t("feedback.intro")),
      h(
        "div",
        { className: "dsh-env-feedback-actions" },
        h(
          "a",
          {
            className: "dsh-env-btn primary",
            href: feedbackIssueUrl("bug", context),
            target: "_blank",
            rel: "noopener noreferrer",
          },
          icon("alert", 14),
          t("feedback.bug"),
        ),
        h(
          "a",
          {
            className: "dsh-env-btn",
            href: feedbackIssueUrl("feature", context),
            target: "_blank",
            rel: "noopener noreferrer",
          },
          icon("plus", 14),
          t("feedback.feature"),
        ),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, t("feedback.diagnosticsLabel")),
        h("pre", { className: "dsh-env-codeblock dsh-env-feedback-diagnostics" }, diagnostics),
      ),
      h("div", { className: "dsh-env-muted" }, t("feedback.privacy")),
    );
  }

  return { FeedbackModal };
}
