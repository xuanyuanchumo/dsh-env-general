import { EnvError } from "dsh-env-core";
/** Registry roots per scope. */
export declare const REGISTRY_PATHS: {
    readonly user: "HKCU\\Environment";
    readonly sys: "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment";
    /**
     * Session-scoped values Windows writes at logon (USERDOMAIN, LOGONSERVER,
     * APPDATA…). Read-only: changing them is the logon session's business.
     */
    readonly volatile: "HKCU\\Volatile Environment";
};
export type WindowsScope = keyof typeof REGISTRY_PATHS;
/** Scopes this plugin may write; the volatile session store stays read-only. */
export type WindowsWriteScope = Exclude<WindowsScope, "volatile">;
/** Channel name Windows uses to announce environment changes. */
export declare const ENVIRONMENT_BROADCAST_CHANNEL = "Environment";
/** Best-effort notifier for Explorer and already-running shells. */
export type BroadcastRunner = (channel: string) => Promise<void>;
/**
 * Broadcast `WM_SETTINGCHANGE` with the `Environment` channel. Without it,
 * Explorer and terminals started before the write keep the old environment
 * until the user logs out; the registry itself is already correct. Runs
 * PowerShell because Node has no Win32 message API; callers treat failures as
 * best-effort.
 */
export declare function broadcastWindowsEnvironment(channel?: string): Promise<void>;
/** Injectable `reg.exe` runner used by tests and the real provider. */
export type RegistryRunner = (args: readonly string[]) => Promise<string>;
/** Map `reg.exe` failures to stable plugin error codes. */
export declare function classifyRegistryError(error: unknown): EnvError;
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
export declare function decodeRegistryOutput(data: string | Uint8Array | undefined | null): string;
/** Run the Windows elevation probe; injectable for tests. */
export type ElevationProbe = () => Promise<{
    stdout: string;
}>;
/** Detect whether the current Windows token is elevated (UAC high integrity). */
export declare function isElevatedWindows(probe?: ElevationProbe): Promise<boolean>;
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
export declare function registryValueType(key: string, value: string): RegistryValueType;
/** One parsed `reg query` row: name, registry type and stored value. */
export interface RegistryEntry {
    name: string;
    type: string;
    value: string;
}
/** Parse `reg query` output into typed rows; malformed rows are ignored. */
export declare function parseRegQueryEntries(stdout: string): RegistryEntry[];
/** Parse the output of `reg query` for one environment key. */
export declare function parseRegQuery(stdout: string): Record<string, string>;
/** Read one registry scope as a plain map. */
export declare function readWindows(scope: WindowsScope, run?: RegistryRunner): Promise<Record<string, string>>;
/** Apply set/unset operations to one registry scope and verify the result. */
export declare function writeWindows(scope: WindowsWriteScope, changes: {
    set: Record<string, string>;
    unset: readonly string[];
}, run?: RegistryRunner, broadcast?: BroadcastRunner): Promise<void>;
