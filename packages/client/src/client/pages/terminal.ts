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
import { renderTerminalBoundaryLaunch } from "./terminal-boundary-view.js";
import { renderTerminalSamplingGrid } from "./terminal-sampling-view.js";
import { renderTerminalShellsProfiles } from "./terminal-shells-view.js";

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
            ...renderTerminalBoundaryLaunch({
              ui: { h, badge, t },
              boundary,
              launch,
              launchRows,
            }),
            renderTerminalSamplingGrid({
              ui: { h, badge, t },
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
            }),
            ...renderTerminalShellsProfiles({
              ui: { h, badge, t },
              shells,
              terminal,
              profiles,
            }),
            h("div", { className: "dsh-env-terminal-note" }, t("terminal.footerNote")),
          )
        : null,
    );
  };
}
