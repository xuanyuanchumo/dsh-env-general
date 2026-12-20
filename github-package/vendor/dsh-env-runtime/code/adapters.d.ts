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
export declare const MAX_VERSION_CHARS = 128;
/** Reject ids that could escape a version directory or look like a flag. */
export declare function isSafeVersion(version: string): boolean;
/** Whether one version manager answers its version command. */
export declare function adapterAvailable(kind: AdapterId, run: RunCommand): Promise<boolean>;
/** Parse `nvm list` or `fnm list` output into plain versions. */
export declare function parseNvmList(text: string): string[];
/** FNM uses the same `vX` row shape as nvm, optionally with a default marker. */
export declare function parseFnmList(text: string): string[];
/** Parse `volta list node` output into plain versions. */
export declare function parseVoltaList(text: string): string[];
/** Parse `nvm root` output into an absolute directory. */
export declare function parseNvmRoot(text: string): string | undefined;
/** Parse `nvm ls-remote` output into plain versions. */
export declare function parseNvmRemote(text: string): string[];
/** Parse `pyenv versions --bare --skip-aliases`. */
export declare function parsePyenvVersions(text: string): string[];
/** Parse `pyenv install -l`, dropping the heading and helper aliases. */
export declare function parsePyenvRemote(text: string): string[];
/** Parse `rustup toolchain list` into toolchain names. */
export declare function parseRustupToolchains(text: string): string[];
/** Pick the concrete toolchain name for a requested version. */
export declare function resolveToolchain(installed: string[], version: string): string;
/** Strip ANSI color from manager output before parsing tables. */
export declare function stripAnsi(text: string): string;
/** Parse `sdk list java` rows into SDKMAN candidate ids. */
export declare function parseSdkmanRemote(text: string): string[];
/** Normalize installed SDKMAN candidate directory names. */
export declare function parseSdkmanInstalled(names: string[]): string[];
/** Parse `gvm listall` / `gvm list` rows into plain Go versions. */
export declare function parseGvmRemote(text: string): string[];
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
