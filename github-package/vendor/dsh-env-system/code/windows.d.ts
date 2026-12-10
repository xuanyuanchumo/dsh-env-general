import { EnvError } from "dsh-env-core";
/** Registry roots per scope. */
export declare const REGISTRY_PATHS: {
    readonly user: "HKCU\\Environment";
    readonly sys: "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment";
};
export type WindowsScope = keyof typeof REGISTRY_PATHS;
/** Injectable `reg.exe` runner used by tests and the real provider. */
export type RegistryRunner = (args: readonly string[]) => Promise<string>;
/** Map `reg.exe` failures to stable plugin error codes. */
export declare function classifyRegistryError(error: unknown): EnvError;
/** Registry value type used when writing one environment value. */
export declare function registryValueType(value: string): "REG_EXPAND_SZ" | "REG_SZ";
/** Parse the output of `reg query` for one environment key. */
export declare function parseRegQuery(stdout: string): Record<string, string>;
/** Read one registry scope as a plain map. */
export declare function readWindows(scope: WindowsScope, run?: RegistryRunner): Promise<Record<string, string>>;
/** Apply set/unset operations to one registry scope and verify the result. */
export declare function writeWindows(scope: WindowsScope, changes: {
    set: Record<string, string>;
    unset: readonly string[];
}, run?: RegistryRunner): Promise<void>;
