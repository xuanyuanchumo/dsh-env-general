/**
 * Minimal `.dshenv.toml` parser and nearest-marker discovery.
 *
 * Supported subset: `[project]` (`name`, `globs`) and `[env]` string entries.
 * Arrays must stay on one line. Unknown tables or keys are rejected instead of
 * being ignored, so a typo cannot silently change the effective environment.
 * @module dsh-env-core/project-file
 */
/** Parsed project marker. */
export interface ProjectFileInfo {
    /** Absolute marker path. */
    file: string;
    /** Directory that owns the project scope. */
    root: string;
    name: string;
    globs: string[];
    env: Record<string, string>;
}
/** Parse one marker payload. `file` is used for diagnostics and root calculation. */
export declare function parseProjectFile(text: string, file?: string): ProjectFileInfo;
/** Find the nearest marker from `cwd` up to the filesystem root. */
export declare function discoverProjectFile(cwd: string, fileName?: string, maxDepth?: number): ProjectFileInfo | undefined;
