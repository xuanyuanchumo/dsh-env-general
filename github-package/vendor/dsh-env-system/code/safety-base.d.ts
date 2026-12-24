/** Windows keys that may legitimately store a REG_EXPAND_SZ reference. */
export declare const WINDOWS_EXPANDABLE_KEYS: readonly ["PATH", "PSModulePath"];
/** True when a Windows variable is allowed to expand `%NAME%` references. */
export declare function isExpandableWindowsKey(key: string): boolean;
/** Largest single environment value the Windows environment block accepts. */
export declare const MAX_OS_VALUE_BYTES = 32767;
/** PATH shares the environment-block limit; the warning line protects legacy tools. */
export declare const MAX_PATH_BYTES = 32767;
/** Legacy tooling truncates PATH near 8 KiB; crossing it is worth a warning. */
export declare const WARN_PATH_BYTES = 8191;
/** Limits a caller may lower for tests; production uses the defaults. */
export interface SafetyLimits {
    maxValueBytes: number;
    maxPathBytes: number;
    warnPathBytes: number;
}
/** Default limits shared by the guard and the report. */
export declare const DEFAULT_SAFETY_LIMITS: SafetyLimits;
/** Directory segments that must survive any PATH rewrite when already present. */
export declare const WINDOWS_CRITICAL_SEGMENTS: readonly ["%SystemRoot%", "%SystemRoot%\\system32", "%SystemRoot%\\System32\\Wbem", "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0", "C:\\Windows\\System32", "C:\\Windows"];
export declare const POSIX_CRITICAL_SEGMENTS: readonly ["/usr/bin", "/bin", "/usr/sbin", "/sbin", "/usr/local/bin"];
/** Directories that accept files from other users; putting them on PATH is risky. */
export declare const STAGING_SEGMENTS: readonly ["%TEMP%", "%TMP%", "C:\\Windows\\Temp", "C:\\Temp", "/tmp", "/var/tmp", "/dev/shm"];
export declare const WINDOWS = "win32";
export declare function windowsOf(platform: NodeJS.Platform): boolean;
/** Keys protected on this platform, in declaration order. */
export declare function protectedKeys(platform: NodeJS.Platform): readonly string[];
/** True when this plugin refuses to change `key`. */
export declare function isProtectedKey(platform: NodeJS.Platform, key: string): boolean;
export declare function assertSafeKey(key: string): void;
export declare function hasControlChars(value: string): boolean;
/** Byte length in the encoding the OS stores. */
export declare function byteLength(value: string): number;
/** One write request; structurally identical to the system service contract. */
export declare function lookup(values: Readonly<Record<string, string>>, key: string, windows: boolean): string | undefined;
