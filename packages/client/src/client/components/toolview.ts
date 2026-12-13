import type { AnyProps, Handler, Ui } from "../types.js";
import { envOsCardModel, osDomainLabel } from "../os-model.js";

/** Minimal structural face of the Host slot registry used by the card. */
export interface ToolviewSlots {
  inject(name: string, callback: () => void): Handler;
  register(options: { name: string; key: string }, component: unknown): Handler;
}

/**
 * Register the `env_os` row without making the whole panel depend on the Tool
 * presentation package. A host without the keyed slot keeps its generic row.
 */
export function registerEnvOsToolview(
  slots: ToolviewSlots,
  ui: Ui,
  disposers: Handler[],
): Handler | undefined {
  try {
    return slots.inject("tool.call.toolview", () => {
      try {
        const dispose = slots.register(
          { name: "tool.call.toolview", key: "env_os" },
          createEnvOsToolView(ui),
        );
        if (typeof dispose === "function") disposers.push(dispose);
      } catch {
        // Registration runs inside the host's inject callback; a late failure
        // must still leave the sidebar and main panel usable.
      }
    });
  } catch {
    return undefined;
  }
}

/**
 * Compact read-only card for the `env_os` wire tool. It renders only counts,
 * domain availability and scan metadata: the model never extracts a value from
 * the result. A missing or malformed payload degrades to the recorded text
 * instead of inventing a status.
 */
export function createEnvOsToolView(ui: Ui) {
  const { h, icon, badge, t, formatTime, scopeLabelOf } = ui;

  return function EnvOsToolView(props: AnyProps) {
    const card = envOsCardModel(props);
    const title = t("tool.os.title");
    const stateBadge =
      card.phase === "preparing"
        ? badge(t("tool.os.preparing"), "warn")
        : card.phase === "start"
          ? badge(t("tool.os.running"), "path")
          : card.error
            ? badge(t("tool.os.failed"), "error")
            : null;
    const actionBadge = badge(
      t(card.action === "import" ? "tool.os.import" : "tool.os.read"),
      "path",
    );
    const scopeBadge = card.scope ? badge(scopeLabelOf(card.scope)) : null;

    const meta: string[] = [];
    if (card.action === "import") {
      meta.push(
        card.counts.applied > 0
          ? t("tool.os.appliedSummary", { applied: card.counts.applied })
          : card.planId
            ? t("tool.os.importSummary", { plan: card.planId, changes: card.counts.changes })
            : card.phase === "start"
              ? t("tool.os.running")
              : t("tool.os.importPending"),
      );
    } else if (card.phase === "result") {
      meta.push(
        t("tool.os.readSummary", {
          values: card.counts.values,
          differs: card.counts.differs,
          osOnly: card.counts.osOnly,
        }),
      );
    }
    if (card.counts.duplicates > 0) {
      meta.push(t("tool.os.duplicates", { count: card.counts.duplicates }));
    }
    if (card.scan) {
      const scan = card.scan;
      if (scan.state === "error") {
        meta.push(t("tool.os.scanError", { detail: scan.error || "—" }));
      } else if (scan.state === "idle" || scan.state === "scanning" || scan.refreshing) {
        meta.push(t("tool.os.scanRun"));
      } else {
        meta.push(
          t("tool.os.scan", {
            available: scan.available,
            total: scan.total,
            entries: scan.entries,
            time: scan.finishedAt ? formatTime(scan.finishedAt) : "—",
          }),
        );
      }
    }

    const domains = card.domains.length
      ? h(
          "div",
          { className: "dsh-env-toolview-domains" },
          card.domains.map((domain) =>
            h(
              "span",
              {
                key: domain.id,
                className: `dsh-env-badge ${domain.available ? "path" : "warn"}`,
                title: domain.available
                  ? `${domain.source ?? ""} · ${t(domain.writable ? "tool.os.writable" : "tool.os.readOnly")}`
                  : domain.reason,
              },
              `${osDomainLabel(domain.id)} ${domain.available ? domain.count : "—"}`,
            ),
          ),
        )
      : card.phase === "result"
        ? h("div", { className: "dsh-env-muted" }, t("tool.os.empty"))
        : null;

    return h(
      "div",
      {
        className: "dsh-env-toolview",
        "data-phase": card.phase,
        "data-tool": "env_os",
        role: "group",
        "aria-label": title,
      },
      h(
        "div",
        { className: "dsh-env-toolview-head" },
        h("span", { className: "dsh-env-toolview-title" }, icon("terminal", 15), title),
        actionBadge,
        scopeBadge,
        stateBadge,
      ),
      domains,
      meta.length > 0
        ? h(
            "div",
            { className: "dsh-env-toolview-meta" },
            meta.map((line, index) =>
              h("span", { key: `${index}:${line}`, className: "dsh-env-toolview-meta-item" }, line),
            ),
          )
        : null,
      card.error ? h("div", { className: "dsh-env-toolview-error" }, card.error) : null,
      card.malformed && card.raw
        ? h(
            "div",
            { className: "dsh-env-toolview-raw" },
            h("div", { className: "dsh-env-muted" }, t("tool.os.malformed")),
            h("pre", { className: "dsh-env-codeblock" }, card.raw.slice(0, 4000)),
          )
        : null,
    );
  };
}
