// R43: detected shells and startup profiles cards split from terminal.ts.
const PROFILE_GROUPS: Record<string, string> = {
  bash: "terminal.group.bash",
  zsh: "terminal.group.zsh",
  fish: "terminal.group.fish",
  sh: "terminal.group.sh",
  pwsh: "terminal.group.pwsh",
  powershell: "terminal.group.powershell",
  profile: "terminal.group.profile",
};

function sourceLabelKey(source: unknown): string {
  if (source === "path") return "terminal.shells.sourcePath";
  if (source === "env-shell") return "terminal.shells.sourceEnv";
  return "terminal.shells.sourceKnown";
}

export interface TerminalShellsProfilesProps {
  ui: {
    h: any;
    badge: any;
    t: any;
  };
  shells: any;
  terminal: any;
  profiles: any;
}

export function renderTerminalShellsProfiles(props: TerminalShellsProfilesProps) {
  const { h, badge, t } = props.ui;
  const { shells, terminal, profiles } = props;
  return [
    h(
      "section",
      { className: "dsh-env-terminal-card", "aria-labelledby": "dsh-env-terminal-shells" },
      h(
        "div",
        { className: "dsh-env-terminal-card-head" },
        h("h3", { id: "dsh-env-terminal-shells" }, t("terminal.shells.title")),
        badge(t("terminal.shells.count", { count: shells.length }), "path"),
      ),
      shells.length === 0
        ? h(
            "div",
            { className: "dsh-env-empty" },
            terminal.error === "terminal_service_unavailable"
              ? t("terminal.serviceUnavailable")
              : t("terminal.shells.empty"),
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
                  h("th", null, t("terminal.shells.colShell")),
                  h("th", null, t("terminal.shells.colPath")),
                  h("th", null, t("terminal.shells.colCapability")),
                ),
              ),
              h(
                "tbody",
                null,
                shells.map((shell: any) =>
                  h(
                    "tr",
                    { key: shell.id || shell.path },
                    h(
                      "td",
                      null,
                      h(
                        "div",
                        { className: "dsh-env-terminal-shell-name" },
                        h("strong", null, shell.label || shell.kind || "—"),
                        h("span", { className: "dsh-env-badge" }, t(sourceLabelKey(shell.source))),
                      ),
                    ),
                    h(
                      "td",
                      { className: "dsh-env-terminal-path" },
                      h("code", { className: "dsh-env-code" }, shell.path || "—"),
                    ),
                    h(
                      "td",
                      null,
                      shell.sampleCapable === true
                        ? badge(t("terminal.shells.sampleCapable"), "success")
                        : badge(t("terminal.shells.sampleUnsupported"), ""),
                    ),
                  ),
                ),
              ),
            ),
          ),
    ),
    h(
      "section",
      {
        className: "dsh-env-terminal-card",
        "aria-labelledby": "dsh-env-terminal-profiles",
      },
      h(
        "div",
        { className: "dsh-env-terminal-card-head" },
        h("h3", { id: "dsh-env-terminal-profiles" }, t("terminal.profiles.title")),
        badge(
          terminal.profileWritable === true
            ? t("terminal.profiles.writable")
            : t("terminal.profiles.readonly"),
          terminal.profileWritable === true ? "path" : "",
        ),
      ),
      h("div", { className: "dsh-env-terminal-note" }, t("terminal.profiles.note")),
      profiles.length === 0
        ? h("div", { className: "dsh-env-empty" }, t("terminal.profiles.empty"))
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
                  h("th", null, t("terminal.profiles.colGroup")),
                  h("th", null, t("terminal.profiles.colPath")),
                  h("th", null, t("terminal.profiles.colState")),
                  h("th", null, t("terminal.profiles.colManaged")),
                ),
              ),
              h(
                "tbody",
                null,
                profiles.map((profile: any) =>
                  h(
                    "tr",
                    { key: profile.path },
                    h(
                      "td",
                      null,
                      t(PROFILE_GROUPS[String(profile.group)] || "terminal.group.profile"),
                    ),
                    h(
                      "td",
                      { className: "dsh-env-terminal-path" },
                      h("code", { className: "dsh-env-code" }, profile.path || "—"),
                      profile.reason
                        ? h(
                            "div",
                            { className: "dsh-env-terminal-note warn" },
                            t("terminal.profiles.unreadable"),
                          )
                        : null,
                    ),
                    h(
                      "td",
                      null,
                      profile.exists === false
                        ? badge(t("terminal.profiles.missing"), "warn")
                        : profile.readable === false
                          ? badge(t("terminal.profiles.unreadableBadge"), "error")
                          : badge(t("terminal.profiles.present"), "success"),
                    ),
                    h(
                      "td",
                      null,
                      profile.managed === true
                        ? h(
                            "span",
                            { className: "dsh-env-terminal-managed" },
                            badge(t("terminal.profiles.managed"), "success"),
                            h(
                              "span",
                              { className: "dsh-env-muted" },
                              t("terminal.profiles.keys", {
                                count: Number(profile.managedKeys || 0),
                              }),
                            ),
                          )
                        : badge(
                            profile.exists === false
                              ? t("terminal.profiles.notManagedYet")
                              : t("terminal.profiles.unmanaged"),
                            "",
                          ),
                    ),
                  ),
                ),
              ),
            ),
          ),
    ),
  ];
}
