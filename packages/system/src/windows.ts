import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { EnvError, ErrorCode } from "dsh-env-core";

const execFileAsync = promisify(execFile);

/** Registry roots per scope. */
export const REGISTRY_PATHS = {
  user: "HKCU\\Environment",
  sys: "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
  /**
   * Session-scoped values Windows writes at logon (USERDOMAIN, LOGONSERVER,
   * APPDATA…). Read-only: changing them is the logon session's business.
   */
  volatile: "HKCU\\Volatile Environment",
} as const;

export type WindowsScope = keyof typeof REGISTRY_PATHS;

/** Scopes this plugin may write; the volatile session store stays read-only. */
export type WindowsWriteScope = Exclude<WindowsScope, "volatile">;

/** Channel name Windows uses to announce environment changes. */
export const ENVIRONMENT_BROADCAST_CHANNEL = "Environment";

/** Best-effort notifier for Explorer and already-running shells. */
export type BroadcastRunner = (channel: string) => Promise<void>;

const BROADCAST_SCRIPT = [
  "$sig='[DllImport(\"user32.dll\", SetLastError=true, CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);'",
  "Add-Type -Namespace DshEnvBroadcast -Name Native -MemberDefinition $sig",
  "$channel=$env:DSH_ENV_BROADCAST_CHANNEL; if(-not $channel){$channel='Environment'}",
  "$result=[UIntPtr]::Zero",
  "[void][DshEnvBroadcast.Native]::SendMessageTimeout([IntPtr]0xffff,0x001A,[UIntPtr]::Zero,$channel,2,5000,[ref]$result)",
].join("; ");

/**
 * Broadcast `WM_SETTINGCHANGE` with the `Environment` channel. Without it,
 * Explorer and terminals started before the write keep the old environment
 * until the user logs out; the registry itself is already correct. Runs
 * PowerShell because Node has no Win32 message API; callers treat failures as
 * best-effort.
 */
export async function broadcastWindowsEnvironment(
  channel = ENVIRONMENT_BROADCAST_CHANNEL,
): Promise<void> {
  if (process.platform !== "win32") return;
  await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", BROADCAST_SCRIPT],
    {
      env: { ...cleanEnv(), DSH_ENV_BROADCAST_CHANNEL: channel },
      timeout: 8_000,
      windowsHide: true,
    },
  );
}

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/(key|secret|token|password)/i.test(key)) delete env[key];
  }
  return env;
}

/** Injectable `reg.exe` runner used by tests and the real provider. */
export type RegistryRunner = (args: readonly string[]) => Promise<string>;

/** Map `reg.exe` failures to stable plugin error codes. */
export function classifyRegistryError(error: unknown): EnvError {
  const err = error as { code?: number; stderr?: string; message?: string };
  const text = `${err.stderr ?? ""} ${err.message ?? ""}`;
  if (/拒绝访问|Access is denied|access denied|0x5\b/i.test(text)) {
    return new EnvError(ErrorCode.elevationRequired, "writing this scope requires elevation");
  }
  return new EnvError(ErrorCode.providerFailed, `registry operation failed: ${text.trim()}`);
}

async function reg(args: readonly string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync("reg.exe", args, {
      windowsHide: true,
      env: cleanEnv(),
      timeout: 15_000,
    });
    return stdout;
  } catch (error) {
    throw classifyRegistryError(error);
  }
}

/** Run the Windows elevation probe; injectable for tests. */
export type ElevationProbe = () => Promise<{ stdout: string }>;

async function probeWindowsElevation(): Promise<{ stdout: string }> {
  const powershell = process.env.SystemRoot
    ? `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
    : "powershell.exe";
  const { stdout } = await execFileAsync(
    powershell,
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
    ],
    { windowsHide: true, env: cleanEnv(), timeout: 15_000 },
  );
  return { stdout };
}

/** Detect whether the current Windows token is elevated (UAC high integrity). */
export async function isElevatedWindows(
  probe: ElevationProbe = probeWindowsElevation,
): Promise<boolean> {
  try {
    const { stdout } = await probe();
    return stdout.trim().toLowerCase() === "true";
  } catch {
    return false;
  }
}

/** Registry value type used when writing one environment value. */
export function registryValueType(value: string): "REG_EXPAND_SZ" | "REG_SZ" {
  return value.includes("%") ? "REG_EXPAND_SZ" : "REG_SZ";
}

/** Parse the output of `reg query` for one environment key. */
export function parseRegQuery(stdout: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(/^\s{4}(.+?)\s{4}(REG_[A-Z_]+)\s{4}([\s\S]*)$/);
    if (!match) continue;
    const [, name, , value] = match;
    if (!name || value === undefined) continue;
    values[name] = value;
  }
  return values;
}

/** Read one registry scope as a plain map. */
export async function readWindows(
  scope: WindowsScope,
  run: RegistryRunner = reg,
): Promise<Record<string, string>> {
  return parseRegQuery(await run(["query", REGISTRY_PATHS[scope]]));
}

/** Apply set/unset operations to one registry scope and verify the result. */
export async function writeWindows(
  scope: WindowsWriteScope,
  changes: { set: Record<string, string>; unset: readonly string[] },
  run: RegistryRunner = reg,
  broadcast?: BroadcastRunner,
): Promise<void> {
  const root = REGISTRY_PATHS[scope];
  for (const [key, value] of Object.entries(changes.set)) {
    const type = registryValueType(value);
    await run(["add", root, "/v", key, "/t", type, "/d", value, "/f"]);
  }
  for (const key of changes.unset) {
    try {
      await run(["delete", root, "/v", key, "/f"]);
    } catch (error) {
      if (
        error instanceof EnvError &&
        error.code === ErrorCode.providerFailed &&
        /找不到|unable to find|not find/i.test(error.message)
      ) {
        continue;
      }
      throw error;
    }
  }
  const after = await readWindows(scope, run);
  // Registry value names are case-insensitive; `reg add /v PATH` updates an
  // existing `Path` value and the read-back keeps its original spelling.
  const afterNames = new Map(Object.keys(after).map((name) => [name.toLowerCase(), name]));
  for (const [key, value] of Object.entries(changes.set)) {
    const actual = afterNames.get(key.toLowerCase()) ?? key;
    if ((after[actual] ?? "") !== value) {
      throw new EnvError(ErrorCode.verifyFailed, `registry read-back mismatch for ${key}`);
    }
  }
  for (const key of changes.unset) {
    if (afterNames.has(key.toLowerCase())) {
      throw new EnvError(ErrorCode.verifyFailed, `registry still contains ${key} after removal`);
    }
  }
  // The registry is authoritative; the broadcast only nudges already-running
  // processes, so a missing PowerShell must not turn a verified write into an
  // error the user would retry.
  if (broadcast && (Object.keys(changes.set).length > 0 || changes.unset.length > 0)) {
    try {
      await broadcast(ENVIRONMENT_BROADCAST_CHANNEL);
    } catch {
      // best-effort
    }
  }
}
