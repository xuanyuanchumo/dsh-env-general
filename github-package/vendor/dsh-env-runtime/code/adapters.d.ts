import type { AdapterId } from "./types.js";
/** Command runner injected by the service so tests can substitute it. */
export type RunCommand = (command: string, args: string[], options: {
    timeoutMs: number;
    signal?: AbortSignal;
}) => Promise<{
    stdout: string;
    stderr: string;
}>;
/** Environment keys that can override version-manager commands, in adapter order. */
export declare const ADAPTER_COMMAND_ENV_KEYS: readonly string[];
/** Upper bound for one version directory name accepted from managers or callers. */
/** Whether one version manager answers its version command. */
export declare function adapterAvailable(kind: AdapterId, run: RunCommand): Promise<boolean>;
/** Root directory that contains versions managed by one adapter. */
export declare function adapterRoot(kind: AdapterId, run: RunCommand): Promise<string>;
/** Installed versions reported by one manager. */
export declare function adapterInstalled(kind: AdapterId, run: RunCommand): Promise<string[]>;
/** Remote versions advertised by one manager. */
export declare function adapterRemote(kind: AdapterId, run: RunCommand, timeoutMs: number): Promise<string[]>;
/** Directory that holds one concrete version. */
export declare function adapterVersionPath(kind: AdapterId, version: string, run: RunCommand): Promise<string>;
/** Install one version through the manager. */
export declare function adapterInstall(kind: AdapterId, version: string, run: RunCommand, options: {
    timeoutMs: number;
    signal?: AbortSignal;
}): Promise<{
    path: string;
    source: string;
}>;
/** Remove one version through the manager. */
export declare function adapterRemove(kind: AdapterId, version: string, run: RunCommand, timeoutMs: number): Promise<void>;
/** Extra variables a manager needs in addition to PATH and its home variable. */
export declare function adapterEnvPatch(kind: AdapterId, version: string): Record<string, string>;
/** Executable subdirectory relative to the version directory. */
export declare function adapterBinSubdir(kind: AdapterId, platform?: NodeJS.Platform): string;
export { parseNvmList, parseFnmList, parseVoltaList, parseNvmRoot, parseNvmRemote, parsePyenvVersions, parsePyenvRemote, parseRustupToolchains, resolveToolchain, stripAnsi, parseSdkmanRemote, parseSdkmanInstalled, parseGvmRemote, } from "./adapter-parsers.js";
export { isSafeVersion, MAX_VERSION_CHARS } from "./adapter-shared.js";
