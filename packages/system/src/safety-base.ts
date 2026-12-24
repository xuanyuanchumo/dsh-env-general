// R43: shared OS safety policy constants, protected keys and byte/key helpers.
import { EnvError, ErrorCode, keyId } from "dsh-env-core";

/** Windows keys that may legitimately store a REG_EXPAND_SZ reference. */
export const WINDOWS_EXPANDABLE_KEYS = ["PATH", "PSModulePath"] as const;

/** True when a Windows variable is allowed to expand `%NAME%` references. */
export function isExpandableWindowsKey(key: string): boolean {
  const upper = key.toUpperCase();
  return WINDOWS_EXPANDABLE_KEYS.some((name) => name.toUpperCase() === upper);
}

/** Largest single environment value the Windows environment block accepts. */
export const MAX_OS_VALUE_BYTES = 32_767;

/** PATH shares the environment-block limit; the warning line protects legacy tools. */
export const MAX_PATH_BYTES = 32_767;

/** Legacy tooling truncates PATH near 8 KiB; crossing it is worth a warning. */
export const WARN_PATH_BYTES = 8_191;

/** Limits a caller may lower for tests; production uses the defaults. */
export interface SafetyLimits {
  maxValueBytes: number;
  maxPathBytes: number;
  warnPathBytes: number;
}

/** Default limits shared by the guard and the report. */
export const DEFAULT_SAFETY_LIMITS: SafetyLimits = {
  maxValueBytes: MAX_OS_VALUE_BYTES,
  maxPathBytes: MAX_PATH_BYTES,
  warnPathBytes: WARN_PATH_BYTES,
};

/** Variable names this plugin must never modify or remove. */
const WINDOWS_PROTECTED = [
  "SystemRoot",
  "windir",
  "SystemDrive",
  "ComSpec",
  "PATHEXT",
  "OS",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "ProgramData",
  "ALLUSERSPROFILE",
] as const;

const POSIX_PROTECTED = ["HOME", "USER", "LOGNAME", "SHELL", "PWD", "OLDPWD"] as const;

/** Directory segments that must survive any PATH rewrite when already present. */
export const WINDOWS_CRITICAL_SEGMENTS = [
  "%SystemRoot%",
  "%SystemRoot%\\system32",
  "%SystemRoot%\\System32\\Wbem",
  "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0",
  "C:\\Windows\\System32",
  "C:\\Windows",
] as const;

export const POSIX_CRITICAL_SEGMENTS = [
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
  "/usr/local/bin",
] as const;

/** Directories that accept files from other users; putting them on PATH is risky. */
export const STAGING_SEGMENTS = [
  "%TEMP%",
  "%TMP%",
  "C:\\Windows\\Temp",
  "C:\\Temp",
  "/tmp",
  "/var/tmp",
  "/dev/shm",
] as const;

export const WINDOWS = "win32";

export function windowsOf(platform: NodeJS.Platform): boolean {
  return platform === WINDOWS;
}

/** Keys protected on this platform, in declaration order. */
export function protectedKeys(platform: NodeJS.Platform): readonly string[] {
  return windowsOf(platform) ? WINDOWS_PROTECTED : POSIX_PROTECTED;
}

/** True when this plugin refuses to change `key`. */
export function isProtectedKey(platform: NodeJS.Platform, key: string): boolean {
  const id = keyId(key, windowsOf(platform));
  return protectedKeys(platform).some((name) => keyId(name, windowsOf(platform)) === id);
}

/** Portable name pattern accepted by the environment model. */
const SAFE_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function assertSafeKey(key: string): void {
  if (!SAFE_KEY.test(key)) {
    throw new EnvError(
      ErrorCode.valueInvalid,
      `refusing to write ${JSON.stringify(key)}: names must match [A-Za-z_][A-Za-z0-9_]*`,
      { details: { key, reason: "invalid-name" } },
    );
  }
}

export function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** Byte length in the encoding the OS stores. */
export function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

/** One write request; structurally identical to the system service contract. */

export function lookup(
  values: Readonly<Record<string, string>>,
  key: string,
  windows: boolean,
): string | undefined {
  if (key in values) return values[key];
  if (!windows) return undefined;
  const id = keyId(key, true);
  const found = Object.keys(values).find((name) => keyId(name, true) === id);
  return found === undefined ? undefined : values[found];
}
