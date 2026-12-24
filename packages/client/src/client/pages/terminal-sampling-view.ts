// R43: host shell environment and sampling cards split from terminal.ts.

export interface TerminalSamplingGridProps {
  ui: {
    h: any;
    badge: any;
    t: any;
  };
  shellEnvTone: any;
  shellEnvStatus: any;
  shellEnv: any;
  declared: any;
  injectedCount: any;
  busy: any;
  loading: any;
  toggleContribution: any;
  copy: any;
  sampling: any;
  toggleSampling: any;
  setSamplingMode: any;
  runSample: any;
  sampleError: any;
  sample: any;
}

export function renderTerminalSamplingGrid(props: TerminalSamplingGridProps) {
  const { h, badge, t } = props.ui;
  const {
    shellEnvTone,
    shellEnvStatus,
    shellEnv,
    declared,
    injectedCount,
    busy,
    loading,
    toggleContribution,
    copy,
    sampling,
    toggleSampling,
    setSamplingMode,
    runSample,
    sampleError,
    sample,
  } = props;
  return h(
    "div",
    { className: "dsh-env-terminal-grid" },
    h(
      "section",
      { className: "dsh-env-terminal-card", "aria-labelledby": "dsh-env-terminal-host" },
      h(
        "div",
        { className: "dsh-env-terminal-card-head" },
        h("h3", { id: "dsh-env-terminal-host" }, t("terminal.shellEnv.title")),
        badge(shellEnvStatus, shellEnvTone),
      ),
      h(
        "div",
        { className: "dsh-env-terminal-meta" },
        h(
          "span",
          null,
          t("terminal.shellEnv.contributor"),
          ": ",
          h("code", { className: "dsh-env-code" }, shellEnv.contributor || "—"),
        ),
        h(
          "span",
          null,
          t("terminal.shellEnv.namespace"),
          ": ",
          h("code", { className: "dsh-env-code" }, shellEnv.namespace || "DSH_*"),
        ),
        h("span", null, t("terminal.shellEnv.injectedCount", { count: injectedCount })),
      ),
      shellEnv.lastError
        ? h(
            "div",
            { className: "dsh-env-terminal-note warn" },
            t("terminal.shellEnv.hostError", { message: shellEnv.lastError }),
          )
        : null,
      !shellEnv.available && shellEnv.reason
        ? h("div", { className: "dsh-env-terminal-note" }, t("terminal.shellEnv.unavailableHint"))
        : null,
      h(
        "div",
        { className: "dsh-env-terminal-actions" },
        h(
          "button",
          {
            type: "button",
            className: "dsh-env-btn",
            onClick: () => void toggleContribution(),
            disabled: !shellEnv.available || busy !== "" || loading,
            "aria-pressed": shellEnv.enabled !== false,
          },
          shellEnv.enabled !== false
            ? t("terminal.shellEnv.turnOff")
            : t("terminal.shellEnv.turnOn"),
        ),
      ),
      h(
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
              h("th", null, t("terminal.shellEnv.colKey")),
              h("th", null, t("terminal.shellEnv.colValue")),
            ),
          ),
          h(
            "tbody",
            null,
            declared.map((row: any) =>
              h(
                "tr",
                { key: row.key },
                h(
                  "td",
                  null,
                  h(
                    "button",
                    {
                      type: "button",
                      className: "dsh-env-code dsh-env-terminal-key",
                      title: t("terminal.copyKey"),
                      onClick: () => void copy(String(row.key || ""), "terminal.keyCopied"),
                    },
                    row.key,
                  ),
                ),
                h(
                  "td",
                  { className: "dsh-env-terminal-path" },
                  row.value
                    ? h("code", { className: "dsh-env-code" }, row.value)
                    : h("span", { className: "dsh-env-muted" }, t("terminal.shellEnv.emptyValue")),
                ),
              ),
            ),
          ),
        ),
      ),
      h("div", { className: "dsh-env-terminal-note" }, t("terminal.shellEnv.hint")),
    ),
    h(
      "section",
      {
        className: "dsh-env-terminal-card",
        "aria-labelledby": "dsh-env-terminal-sampling",
      },
      h(
        "div",
        { className: "dsh-env-terminal-card-head" },
        h("h3", { id: "dsh-env-terminal-sampling" }, t("terminal.sampling.title")),
        badge(
          sampling.enabled === true
            ? t("terminal.sampling.enabled")
            : t("terminal.sampling.disabled"),
          sampling.enabled === true ? "success" : "",
        ),
      ),
      h(
        "div",
        { className: "dsh-env-terminal-meta" },
        h(
          "span",
          null,
          t("terminal.sampling.target"),
          ": ",
          sampling.shell
            ? h("code", { className: "dsh-env-code" }, sampling.shell)
            : h("span", { className: "dsh-env-muted" }, t("terminal.sampling.noTarget")),
        ),
      ),
      h(
        "div",
        { className: "dsh-env-terminal-actions" },
        h(
          "button",
          {
            type: "button",
            className: "dsh-env-btn",
            onClick: () => void toggleSampling(),
            disabled: busy !== "" || loading,
            "aria-pressed": sampling.enabled === true,
          },
          sampling.enabled === true
            ? t("terminal.sampling.turnOff")
            : t("terminal.sampling.turnOn"),
        ),
        h(
          "div",
          {
            className: "dsh-env-segment",
            role: "group",
            "aria-label": t("terminal.sampling.modeLabel"),
          },
          h(
            "button",
            {
              type: "button",
              className: sampling.mode !== "login" ? "active" : "",
              "aria-pressed": sampling.mode !== "login",
              disabled: busy !== "" || loading,
              onClick: () => void setSamplingMode("clean"),
            },
            t("terminal.sampling.modeClean"),
          ),
          h(
            "button",
            {
              type: "button",
              className: sampling.mode === "login" ? "active" : "",
              "aria-pressed": sampling.mode === "login",
              disabled: busy !== "" || loading,
              onClick: () => void setSamplingMode("login"),
            },
            t("terminal.sampling.modeLogin"),
          ),
        ),
        h(
          "button",
          {
            type: "button",
            className: "dsh-env-btn primary",
            onClick: () => void runSample(),
            disabled:
              sampling.enabled !== true || sampling.capable !== true || busy !== "" || loading,
          },
          busy === "sample" ? h("span", { className: "dsh-env-spin" }) : null,
          t("terminal.sampling.run"),
        ),
      ),
      h(
        "div",
        { className: "dsh-env-terminal-note" },
        sampling.mode === "login"
          ? t("terminal.sampling.loginHint")
          : t("terminal.sampling.cleanHint"),
      ),
      sampling.enabled !== true
        ? h("div", { className: "dsh-env-terminal-note" }, t("terminal.sampling.disabledHint"))
        : sampling.capable !== true
          ? h(
              "div",
              { className: "dsh-env-terminal-note warn" },
              t("terminal.sampling.unsupportedHint"),
            )
          : null,
      sampleError
        ? h("div", { className: "dsh-env-terminal-note warn", role: "alert" }, sampleError)
        : null,
      sample
        ? h(
            "div",
            {
              className: "dsh-env-terminal-result",
              role: "status",
              "aria-live": "polite",
            },
            sample.sampled === true
              ? t("terminal.sampling.result", {
                  count: Number(sample.count || 0),
                  segments: Number(sample.pathSegments || 0),
                }) +
                  (sample.truncated ? ` · ${t("terminal.sampling.truncated")}` : "") +
                  (sample.shell ? ` · ${sample.shell}` : "")
              : t("terminal.sampling.notRun"),
          )
        : null,
    ),
  );
}
