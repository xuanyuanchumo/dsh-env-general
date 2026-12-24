// R43: standalone tool definition split from env-core-tools.ts.
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { EnvError, ErrorCode, describeLaunchEnvironment } from "dsh-env-core";
import { ADAPTER_COMMAND_ENV_KEYS } from "dsh-env-runtime";
import { OUT, asJson, renderJson } from "./helpers.js";
import {
  PATH_INJECTION_BOUNDARY,
  configureShellEnvContribution,
  type RuntimeShellEnvBridge,
} from "./shell-env.js";
import {
  fallbackTerminalReport,
  shellEnvUnavailableReport,
  systemOf,
  type EnvToolOptions,
} from "./env-tool-support.js";

export function envTerminalTool(
  ctx: Context,
  options: EnvToolOptions,
  shellEnv?: RuntimeShellEnvBridge,
): ToolDefinition {
  return defineTool({
    name: "env_terminal",
    description:
      "Inspect and configure the host terminal integration. action=read (default) returns detected " +
      "local shells, startup-file metadata (never variable values), sampling state, the managed " +
      "DSH_* runtime-home contributor, why PATH cannot be injected, and read-only launch " +
      "environment provenance (source layer and file path for DSH_HOME, PATH and DSH_ENV_*_BIN; " +
      "values are never returned). action=sample runs one fixed shell sample only when sampling " +
      "is enabled and returns counts only. action=configure toggles samplingEnabled, samplingMode " +
      "or shellEnvContribution through host settings when available.",
    parameters: {
      action: {
        type: "string",
        description: "read (default), sample, or configure.",
      },
      samplingEnabled: {
        type: "boolean",
        description: "configure: enable or disable fixed-command shell sampling.",
      },
      samplingMode: {
        type: "string",
        description: "configure: clean (skip rc files) or login (run login startup files).",
      },
      shellEnvContribution: {
        type: "boolean",
        description: "configure: expose managed runtime homes to model shells as DSH_* facts.",
      },
    },
    output: { schema: OUT, render: renderJson },
    async execute(args) {
      const action = args.action ?? "read";
      if (action !== "read" && action !== "sample" && action !== "configure") {
        throw new EnvError(
          ErrorCode.valueInvalid,
          `unknown action ${JSON.stringify(String(action))}; use read, sample or configure`,
        );
      }
      const system = systemOf(ctx);
      if (action === "configure") {
        const wantsSampling =
          typeof args.samplingEnabled === "boolean" || args.samplingMode !== undefined;
        const wantsContribution = typeof args.shellEnvContribution === "boolean";
        if (!wantsSampling && !wantsContribution) {
          throw new EnvError(
            ErrorCode.valueInvalid,
            "configure needs shellEnvContribution, samplingEnabled or samplingMode",
          );
        }
        if (
          args.samplingMode !== undefined &&
          args.samplingMode !== "clean" &&
          args.samplingMode !== "login"
        ) {
          throw new EnvError(
            ErrorCode.valueInvalid,
            `unknown samplingMode ${JSON.stringify(String(args.samplingMode))}; use clean or login`,
          );
        }
        const results: Array<{
          field: string;
          updated: boolean;
          namespace?: string;
          reason?: string;
          message?: string;
          conflict?: boolean;
        }> = [];
        if (wantsSampling) {
          if (!system?.configureSampling) {
            results.push({
              field: "sampling",
              updated: false,
              reason: "host_service_unavailable",
            });
          } else {
            const row = await system.configureSampling({
              ...(typeof args.samplingEnabled === "boolean"
                ? { enabled: args.samplingEnabled }
                : {}),
              ...(args.samplingMode === "clean" || args.samplingMode === "login"
                ? { mode: args.samplingMode }
                : {}),
            });
            results.push({
              field: "sampling",
              updated: row.updated,
              ...(row.namespace !== undefined ? { namespace: row.namespace } : {}),
              ...(row.reason !== undefined ? { reason: row.reason } : {}),
              ...(row.message !== undefined ? { message: row.message } : {}),
              ...(row.conflict !== undefined ? { conflict: row.conflict } : {}),
            });
          }
        }
        if (wantsContribution) {
          if (!shellEnv) {
            results.push({
              field: "shellEnvContribution",
              updated: false,
              reason: "host_service_unavailable",
            });
          } else {
            const row = await configureShellEnvContribution(
              ctx,
              args.shellEnvContribution === true,
            );
            results.push({
              field: "shellEnvContribution",
              updated: row.updated,
              ...(row.namespace !== undefined ? { namespace: row.namespace } : {}),
              ...(row.reason !== undefined ? { reason: row.reason } : {}),
              ...(row.message !== undefined ? { message: row.message } : {}),
              ...(row.conflict !== undefined ? { conflict: row.conflict } : {}),
            });
            await shellEnv.refresh();
          }
        }
        const updated = results.some((row) => row.updated);
        const terminal = system?.terminalInfo
          ? await system.terminalInfo()
          : fallbackTerminalReport(system);
        return asJson({
          action: "configure",
          updated,
          results,
          sampling: terminal.sampling,
          shellEnv:
            shellEnv?.report() ?? shellEnvUnavailableReport(options.shellEnvContribution !== false),
        });
      }
      if (action === "sample") {
        if (!system?.sampleTerminal) {
          throw new EnvError(
            ErrorCode.providerFailed,
            "the host does not expose terminal sampling",
          );
        }
        const summary = await system.sampleTerminal();
        return asJson({
          action: "sample",
          ...summary,
          hint: summary.sampled
            ? "Raw sampled values are not returned; only counts and PATH segment metadata leave the operation."
            : "Shell sampling is disabled; enable samplingEnabled with action=configure first.",
        });
      }
      if (shellEnv) await shellEnv.refresh();
      const terminal = system?.terminalInfo
        ? await system.terminalInfo()
        : fallbackTerminalReport(system);
      return asJson({
        action: "read",
        terminal,
        hostShell: {
          shellEnv:
            shellEnv?.report() ?? shellEnvUnavailableReport(options.shellEnvContribution !== false),
          pathInjection: PATH_INJECTION_BOUNDARY,
          launchEnvironment: describeLaunchEnvironment(ctx, [
            "DSH_HOME",
            "PATH",
            ...ADAPTER_COMMAND_ENV_KEYS,
          ]),
        },
      });
    },
  });
}
