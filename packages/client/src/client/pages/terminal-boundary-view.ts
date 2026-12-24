// R43: terminal PATH boundary and launch environment cards split from terminal.ts.
function launchSourceKey(source: unknown): string {
  if (source === "project-env") return "terminal.launch.sourceProject";
  if (source === "user-env") return "terminal.launch.sourceUser";
  return "terminal.launch.sourceProcess";
}

export interface TerminalBoundaryLaunchProps {
  ui: {
    h: any;
    badge: any;
    t: any;
  };
  boundary: any;
  launch: any;
  launchRows: any;
}

export function renderTerminalBoundaryLaunch(props: TerminalBoundaryLaunchProps) {
  const { h, badge, t } = props.ui;
  const { boundary, launch, launchRows } = props;
  return [
    h(
      "div",
      { className: "dsh-env-terminal-boundary", "data-testid": "terminal-path-boundary" },
      h(
        "div",
        { className: "dsh-env-terminal-boundary-head" },
        h("strong", null, t("terminal.path.title")),
        badge(
          boundary.allowed === true ? t("terminal.path.allowed") : t("terminal.path.boundary"),
          boundary.allowed === true ? "success" : "info",
        ),
      ),
      h(
        "p",
        { className: "dsh-env-terminal-copy" },
        boundary.reasonCode ? t("terminal.path.reason") : t("terminal.path.reasonUnavailable"),
      ),
      h("div", { className: "dsh-env-terminal-sub" }, t("terminal.path.optionsTitle")),
      h(
        "ul",
        { className: "dsh-env-terminal-list" },
        h("li", null, t("terminal.path.opt1")),
        h("li", null, t("terminal.path.opt2")),
        h("li", null, t("terminal.path.opt3")),
      ),
    ),
    h(
      "section",
      {
        className: "dsh-env-terminal-card",
        "data-testid": "terminal-launch-environment",
        "aria-labelledby": "dsh-env-terminal-launch",
      },
      h(
        "div",
        { className: "dsh-env-terminal-card-head" },
        h("h3", { id: "dsh-env-terminal-launch" }, t("terminal.launch.title")),
        launch === undefined
          ? null
          : launch.available
            ? badge(
                launch.ssh === true ? t("terminal.launch.ssh") : t("terminal.launch.local"),
                launch.ssh === true ? "path" : "info",
              )
            : badge(t("terminal.launch.unavailableShort"), "warn"),
      ),
      h("div", { className: "dsh-env-terminal-note" }, t("terminal.launch.hint")),
      launch === undefined
        ? h("div", { className: "dsh-env-terminal-note" }, t("terminal.launch.absent"))
        : launch.available !== true
          ? h(
              "div",
              { className: "dsh-env-terminal-note warn" },
              t("terminal.launch.unavailableDetail", {
                reason: launch.reason || "host_unavailable",
              }),
            )
          : h(
              "div",
              { className: "dsh-env-terminal-table-wrap" },
              h(
                "table",
                { className: "dsh-env-table dsh-env-terminal-table" },
                h(
                  "thead",
                  null,
                  h(
                    "tr",
                    null,
                    h("th", null, t("terminal.launch.colKey")),
                    h("th", null, t("terminal.launch.colSource")),
                    h("th", null, t("terminal.launch.colFile")),
                  ),
                ),
                h(
                  "tbody",
                  null,
                  launchRows.map((row: any) =>
                    h(
                      "tr",
                      { key: row.key },
                      h("td", null, h("code", { className: "dsh-env-code" }, row.key || "—")),
                      h(
                        "td",
                        null,
                        row.found === true
                          ? badge(
                              t(launchSourceKey(row.source)),
                              row.source === "process" ? "info" : "path",
                            )
                          : badge(t("terminal.launch.missing"), ""),
                      ),
                      h(
                        "td",
                        { className: "dsh-env-terminal-path" },
                        row.path
                          ? h("code", { className: "dsh-env-code" }, row.path)
                          : h("span", { className: "dsh-env-muted" }, "—"),
                      ),
                    ),
                  ),
                ),
              ),
            ),
    ),
  ];
}
