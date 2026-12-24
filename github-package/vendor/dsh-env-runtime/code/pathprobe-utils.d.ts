import type { RuntimeSpec } from "./types.js";
/** Run one version command and return the combined output. */
export declare function runVersionCommand(binary: string, args: readonly string[], timeoutMs: number, options?: {
    hidden?: boolean;
}): Promise<string>;
/** Expand `%VAR%` on Windows and `$VAR` / `${VAR}` elsewhere. */
export declare function expandPathValue(value: string, env?: Record<string, string | undefined>, windows?: boolean): string;
/**
 * Drop the quote pair some legacy PATH writers wrap around one segment.
 * `"C:\Program Files\x"` and `'~/bin'` both reach the prober as raw text.
 */
export declare function cleanPathSegment(segment: string): string;
/** Version carried by a directory name, or by its parent for `bin` folders. */
export declare function folderVersion(dir: string): string | undefined;
/** Executable names a directory may contain for one runtime family. */
export declare function exeNames(spec: RuntimeSpec, windows: boolean): string[];
/** Directory that a runtime's executables live in below one version root. */
export declare function exeDirOf(versionPath: string, binSubdir: string): string;
/** Executable subdirectory inferred from the spec when none is configured. */
export declare function exeSubdirOf(spec: Pick<RuntimeSpec, "binSubdir" | "exe">, kindSubdir?: string): string;
/**
 * Render the PATH segment for one runtime. The default keeps the variable
 * reference instead of the absolute install path, so PATH reads as
 * `%JAVA_HOME%\bin` (Windows) or `$JAVA_HOME/bin` (POSIX) and the install
 * location stays in one place: the home variable.
 *
 * Custom templates accept `{env}` / `{home}` (variable reference), `{bin}`
 * (executable subdirectory), `{env:NAME}` (reference to another variable) and
 * literal separators.
 */
export declare function renderPathSegment(envKey: string, binSubdir: string, windows: boolean, template?: string): string;
