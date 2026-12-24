// R43: machine-write status and document stamp split from views.ts.
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import { coreOf, systemOf, type ElevationView } from "./faces.js";

/**
 * Metadata stamp of the durable documents plus core's change marker. It
 * deliberately uses size and mtime, never content: the overview cache only
 * needs to notice that *some* writer changed a file, not what it holds.
 */
export async function documentStamp(dataDir: string | undefined): Promise<string> {
  if (!dataDir) return "";
  const names = ["state.json", "runtime.json", ".dsh-env-change.json"];
  const parts = await Promise.all(
    names.map(async (name) => {
      try {
        const info = await stat(join(dataDir, name));
        return `${name}:${info.mtimeMs}:${info.size}`;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        return `${name}:${code === "ENOENT" ? "-" : "error"}`;
      }
    }),
  );
  return parts.join("|");
}

/** Human-only machine-write status. The opt-in lives in the current process. */
export async function buildMachineStatus(ctx: Context): Promise<Record<string, unknown>> {
  const core = coreOf(ctx);
  const system = systemOf(ctx);
  const panel = core?.machineWriteEnabled?.() === true;
  let elevation: ElevationView | undefined;
  try {
    elevation = await system?.elevation?.();
  } catch {
    elevation = undefined;
  }
  let elevated = elevation?.elevated === true;
  if (elevation?.elevated === undefined) {
    try {
      elevated = (await system?.isElevated?.()) === true;
    } catch {
      elevated = false;
    }
  }
  const platform = system?.capabilities?.()?.platform ?? process.platform;
  const supported =
    platform === "win32" &&
    typeof core?.setMachineWriteEnabled === "function" &&
    typeof system?.isElevated === "function";
  return {
    enabled: panel,
    panel,
    elevated,
    platform,
    supported,
    ...(elevation
      ? {
          mode: elevation.mode,
          appPath: elevation.appPath,
          processName: elevation.processName,
          canRelaunch: elevation.canRelaunch === true,
          command: elevation.command,
          reason: elevation.reason,
        }
      : {}),
  };
}
