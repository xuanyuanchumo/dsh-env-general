import { execFile } from "node:child_process";
import { TextDecoder } from "node:util";
import { promisify } from "node:util";
import { EnvError, ErrorCode } from "dsh-env-core";
import { isExpandableWindowsKey } from "./safety.js";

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
  "[void][DshEnvBroadcast.Native]::SendMessageTimeout([IntPtr]0xffff,0x001A,[UIntPtr]::Zero,$channel,2,100,[ref]$result)",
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
      // The timeout parameter is applied per top-level window; a desktop with many
      // hung windows multiplies it several-fold. Keep the wait short (best-effort)
      // while leaving enough time for cold Add-Type compilation.
      timeout: 10_000,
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
    return new EnvError(
      ErrorCode.elevationRequired,
      "writing this scope requires elevation; use the user scope for HKCU without administrator rights",
    );
  }
  return new EnvError(ErrorCode.providerFailed, `registry operation failed: ${text.trim()}`);
}

/**
 * Decode raw `reg.exe` output independent of the console code page.
 *
 * When stdout is redirected, reg.exe writes bytes in the active console code
 * page: UTF-8 on code page 65001 systems, GBK on Chinese code page 936. Node's
 * default UTF-8 decoding turns GBK values (and localized errors such as
 * "拒绝访问") into replacement characters, which would break read-back
 * verification and elevation classification. Honour UTF-16/UTF-8 BOMs, accept
 * strictly valid UTF-8, and otherwise fall back to GBK before a lossless
 * one-byte fallback.
 */
export function decodeRegistryOutput(data: string | Uint8Array | undefined | null): string {
  if (data === undefined || data === null) return "";
  if (typeof data === "string") return data;
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return bytes.subarray(2).toString("utf16le");
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return bytes.subarray(3).toString("utf8");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Not valid UTF-8: a DBCS console code page is the likely source.
  }
  try {
    return new TextDecoder("gbk", { fatal: true }).decode(bytes);
  } catch {
    return bytes.toString("latin1");
  }
}

async function reg(args: readonly string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync("reg.exe", args, {
      windowsHide: true,
      env: cleanEnv(),
      timeout: 15_000,
      encoding: "buffer",
    });
    return decodeRegistryOutput(stdout as unknown as Buffer);
  } catch (error) {
    const attached = (error as { stderr?: string | Uint8Array }).stderr;
    const decoded = decodeRegistryOutput(attached);
    throw classifyRegistryError({
      code: (error as NodeJS.ErrnoException).code,
      stderr: decoded.trim().length > 0 ? decoded : undefined,
      message: error instanceof Error ? error.message : String(error),
    });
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
export type RegistryValueType = "REG_EXPAND_SZ" | "REG_SZ";

/**
 * Decide the registry type by variable name, not by value shape.
 *
 * R2: inferring `REG_EXPAND_SZ` from any `%` made a literal percent sign in an
 * arbitrary variable expand. Only the two variables Windows itself treats as
 * expandable (`PATH`, `PSModulePath`) get `REG_EXPAND_SZ`, and only when the
 * value actually carries a `%NAME%` reference. Everything else is `REG_SZ`.
 */
export function registryValueType(key: string, value: string): RegistryValueType {
  return isExpandableWindowsKey(key) && /%[^%]+%/.test(value) ? "REG_EXPAND_SZ" : "REG_SZ";
}

/** One parsed `reg query` row: name, registry type and stored value. */
export interface RegistryEntry {
  name: string;
  type: string;
  value: string;
}

/** Parse `reg query` output into typed rows; malformed rows are ignored. */
export function parseRegQueryEntries(stdout: string): RegistryEntry[] {
  const entries: RegistryEntry[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(/^\s{4}(.+?)\s{4}(REG_[A-Z_]+)\s{4}([\s\S]*)$/);
    if (!match) continue;
    const [, name, type, value] = match;
    if (!name || type === undefined || value === undefined) continue;
    entries.push({ name, type, value });
  }
  return entries;
}

/** Parse the output of `reg query` for one environment key. */
export function parseRegQuery(stdout: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const entry of parseRegQueryEntries(stdout)) {
    values[entry.name] = entry.value;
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
  const expectedTypes = new Map<string, RegistryValueType>();
  for (const [key, value] of Object.entries(changes.set)) {
    const type = registryValueType(key, value);
    expectedTypes.set(key.toLowerCase(), type);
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
  // Registry value names are case-insensitive; `reg add /v PATH` updates an
  // existing `Path` value and the read-back keeps its original spelling. The
  // typed read also verifies the stored value type, not only the text.
  const afterEntries = parseRegQueryEntries(await run(["query", root]));
  const afterNames = new Map(afterEntries.map((entry) => [entry.name.toLowerCase(), entry]));
  for (const [key, value] of Object.entries(changes.set)) {
    const entry = afterNames.get(key.toLowerCase());
    if (!entry || entry.value !== value) {
      throw new EnvError(ErrorCode.verifyFailed, `registry read-back mismatch for ${key}`);
    }
    const expected = expectedTypes.get(key.toLowerCase())!;
    if (entry.type !== expected) {
      throw new EnvError(
        ErrorCode.verifyFailed,
        `registry value type mismatch for ${key}: stored ${entry.type}, expected ${expected}`,
      );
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
