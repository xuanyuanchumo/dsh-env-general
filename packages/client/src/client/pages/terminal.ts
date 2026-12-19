import type {
  LaunchEnvironmentKeyView,
  LaunchEnvironmentView,
  PathInjectionBoundaryView,
  ShellEnvReportView,
  TerminalConfigureData,
  TerminalHostReportView,
  TerminalProfileView,
  TerminalReadData,
  TerminalSampleData,
  TerminalSamplingView,
  TerminalShellView,
} from "../contracts.js";
import type { TerminalPageProps, Ui } from "../types.js";
import { errorText } from "../types.js";

const PROFILE_GROUPS: Record<string, string> = {
  "powershell-7": "terminal.group.powershell7",
  "windows-powershell": "terminal.group.windowsPowershell",
  bash: "terminal.group.bash",
  zsh: "terminal.group.zsh",
  fish: "terminal.group.fish",
  profile: "terminal.group.profile",
};

function configureFailureReason(result: TerminalConfigureData | null | undefined): string {
  const rows = Array.isArray(result?.results) ? result.results : [];
  const failed = rows.find((row) => row && row.updated !== true);
  return String(failed?.reason ?? "host_settings_unavailable");
}

/**
 * Host terminal management page: detected shells, startup-file metadata,
 * opt-in shell sampling and the managed DSH_* model-shell contributor.
 * Reinforces why PATH is intentionally outside the injectable namespace.
 */
export function createTerminalPage(ui: Ui) {
  const { React, h, useCallback, useEffect, useState, icon, badge, t } = ui;

  return function TerminalPage(props: TerminalPageProps) {
    const { refreshToken, notify: showToast, callTool: call, onOpenSystemValues } = props;
    const [data, setData] = useState<TerminalReadData | null>(null);
    const [loading, setLoading] = useState(false);
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const [sample, setSample] = useState<TerminalSampleData | null>(null);
    const [sampleError, setSampleError] = useState("");
    const sequence = React.useRef(0);
    const active = React.useRef<AbortController | null>(null);

    const load = useCallback(async () => {
      const id = ++sequence.current;
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      setLoading(true);
      setError("");
      try {
        const next = await call<TerminalReadData>(
          "env_terminal",
          { action: "read" },
          { signal: controller.signal },
        );
        if (id !== sequence.current || controller.signal.aborted) return;
        setData(next);
      } catch (reason) {
        if (controller.signal.aborted || id !== sequence.current) return;
        setError(t("terminal.error.load", { message: errorText(reason) }));
      } finally {
        if (active.current === controller) active.current = null;
        if (id === sequence.current) setLoading(false);
      }
    }, [call, t]);

    useEffect(() => {
      void load();
      return () => {
        sequence.current += 1;
        active.current?.abort();
        active.current = null;
      };
    }, [load, refreshToken]);

    const terminal: TerminalHostReportView = data?.terminal || {};
    const shellEnv: ShellEnvReportView = data?.hostShell?.shellEnv || {};
    const boundary: PathInjectionBoundaryView = data?.hostShell?.pathInjection || {};
    const launch: LaunchEnvironmentView | undefined = data?.hostShell?.launchEnvironment;
    const launchRows: LaunchEnvironmentKeyView[] = Array.isArray(launch?.keys) ? launch.keys : [];
    const sampling: TerminalSamplingView = terminal.sampling || {};
    const shells: TerminalShellView[] = Array.isArray(terminal.shells) ? terminal.shells : [];
    const profiles: TerminalProfileView[] = Array.isArray(terminal.profiles)
      ? terminal.profiles
      : [];
    const declared = Array.isArray(shellEnv.declared) ? shellEnv.declared : [];
    const injectedCount = Object.keys(shellEnv.values || {}).length;

    const configure = async (
      patch: Record<string, unknown>,
      busyKey: string,
      messageKey: string,
    ) => {
      setBusy(busyKey);
      setError("");
      try {
        const result = await call<TerminalConfigureData>("env_terminal", {
          action: "configure",
          ...patch,
        });
        if (!result?.updated) {
          const reason = configureFailureReason(result);
          showToast(t("terminal.configureFailed", { reason }), "error");
          setError(t("terminal.configureFailed", { reason }));
          return false;
        }
        // A previous sample belongs to the old switch/mode; drop it so the
        // card never shows results under a setting that has since changed.
        setSample(null);
        setSampleError("");
        showToast(t(messageKey), "ok");
        await load();
        return true;
      } catch (reason) {
        const message = t("terminal.configureFailedError", { message: errorText(reason) });
        showToast(message, "error");
        setError(message);
        return false;
      } finally {
        setBusy("");
      }
    };

    const runSample = async () => {
      setBusy("sample");
      setError("");
      setSampleError("");
      try {
        const result = await call<TerminalSampleData>("env_terminal", { action: "sample" });
        setSample(result);
      } catch (reason) {
        setSample(null);
        setSampleError(t("terminal.samplingFailed", { message: errorText(reason) }));
      } finally {
        setBusy("");
      }
    };

    const toggleContribution = async () => {
      const enabled = shellEnv.enabled !== false;
      await configure(
        { shellEnvContribution: !enabled },
        "contribution",
        !enabled ? "terminal.shellEnv.enabledNotice" : "terminal.shellEnv.disabledNotice",
      );
    };

    const toggleSampling = async () => {
      await configure(
        { samplingEnabled: sampling.enabled !== true },
        "sampling",
        sampling.enabled === true
          ? "terminal.sampling.disabledNotice"
          : "terminal.sampling.enabledNotice",
      );
    };

    const setSamplingMode = async (mode: "clean" | "login") => {
      if (sampling.mode === mode) return;
      await configure({ samplingMode: mode }, "sampling-mode", "terminal.sampling.modeNotice");
    };

    const copy = async (text: string, messageKey: string) => {
      try {
        await navigator.clipboard.writeText(text);
        showToast(t(messageKey));
      } catch {
        setError(t("terminal.copyFailed"));
      }
    };

    const shellEnvTone = !shellEnv.available
      ? "warn"
      : shellEnv.registered && shellEnv.enabled !== false
        ? "success"
        : shellEnv.registered
          ? "info"
          : "warn";
    const shellEnvStatus = !shellEnv.available
      ? t("terminal.shellEnv.unavailable")
      : shellEnv.registered
        ? shellEnv.enabled !== false
          ? t("terminal.shellEnv.active")
          : t("terminal.shellEnv.inactive")
        : t("terminal.shellEnv.unregistered");

    return h(
      React.Fragment,
      null,
      h(
        "div",
        { className: "dsh-env-section" },
        h(
          "div",
          { className: "dsh-env-section-title" },
          icon("terminal", 14),
          t("terminal.title"),
          loading ? h("span", { className: "dsh-env-spin" }) : null,
        ),
        h("span", { className: "dsh-env-muted" }, t("terminal.subtitle")),
        h("span", { style: { flex: 1 } }),
        onOpenSystemValues
          ? h(
              "button",
              {
                type: "button",
                className: "dsh-env-btn ghost",
                onClick: onOpenSystemValues,
              },
              icon("layers", 12),
              t("terminal.openSystemValues"),
            )
          : null,
        h(
          "button",
          {
            type: "button",
            className: "dsh-env-btn",
            onClick: () => void load(),
            disabled: loading || Boolean(busy),
          },
          icon("refresh", 12),
          t("terminal.refresh"),
        ),
      ),
      error
        ? h("div", { className: "dsh-env-banner dsh-env-banner-row", role: "alert" }, error)
        : null,
      terminal.error && terminal.error !== "terminal_service_unavailable"
        ? h(
            "div",
            { className: "dsh-env-banner dsh-env-banner-row", role: "alert" },
            t("terminal.error.probe", { message: terminal.error }),
          )
        : null,
      !data && loading ? h("div", { className: "dsh-env-empty" }, t("terminal.loading")) : null,
      data
        ? h(
            React.Fragment,
            null,
            h(
              "div",
              { className: "dsh-env-terminal-boundary", "data-testid": "terminal-path-boundary" },
              h(
                "div",
                { className: "dsh-env-terminal-boundary-head" },
                h("strong", null, t("terminal.path.title")),
                badge(
                  boundary.allowed === true
                    ? t("terminal.path.allowed")
                    : t("terminal.path.boundary"),
                  boundary.allowed === true ? "success" : "info",
                ),
              ),
              h(
                "p",
                { className: "dsh-env-terminal-copy" },
                boundary.reasonCode
                  ? t("terminal.path.reason")
                  : t("terminal.path.reasonUnavailable"),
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
                          launchRows.map((row) =>
                            h(
                              "tr",
                              { key: row.key },
                              h(
                                "td",
                                null,
                                h("code", { className: "dsh-env-code" }, row.key || "—"),
                              ),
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
            h(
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
                  ? h(
                      "div",
                      { className: "dsh-env-terminal-note" },
                      t("terminal.shellEnv.unavailableHint"),
                    )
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
                      declared.map((row) =>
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
                                onClick: () =>
                                  void copy(String(row.key || ""), "terminal.keyCopied"),
                              },
                              row.key,
                            ),
                          ),
                          h(
                            "td",
                            { className: "dsh-env-terminal-path" },
                            row.value
                              ? h("code", { className: "dsh-env-code" }, row.value)
                              : h(
                                  "span",
                                  { className: "dsh-env-muted" },
                                  t("terminal.shellEnv.emptyValue"),
                                ),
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
                        sampling.enabled !== true ||
                        sampling.capable !== true ||
                        busy !== "" ||
                        loading,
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
                  ? h(
                      "div",
                      { className: "dsh-env-terminal-note" },
                      t("terminal.sampling.disabledHint"),
                    )
                  : sampling.capable !== true
                    ? h(
                        "div",
                        { className: "dsh-env-terminal-note warn" },
                        t("terminal.sampling.unsupportedHint"),
                      )
                    : null,
                sampleError
                  ? h(
                      "div",
                      { className: "dsh-env-terminal-note warn", role: "alert" },
                      sampleError,
                    )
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
            ),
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
                        shells.map((shell) =>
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
                                h(
                                  "span",
                                  { className: "dsh-env-badge" },
                                  t(sourceLabelKey(shell.source)),
                                ),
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
                        profiles.map((profile) =>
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
            h("div", { className: "dsh-env-terminal-note" }, t("terminal.footerNote")),
          )
        : null,
    );
  };
}

function sourceLabelKey(source: unknown): string {
  if (source === "path") return "terminal.shells.sourcePath";
  if (source === "env-shell") return "terminal.shells.sourceEnv";
  return "terminal.shells.sourceKnown";
}

function launchSourceKey(source: unknown): string {
  if (source === "project-env") return "terminal.launch.sourceProject";
  if (source === "user-env") return "terminal.launch.sourceUser";
  return "terminal.launch.sourceProcess";
}
