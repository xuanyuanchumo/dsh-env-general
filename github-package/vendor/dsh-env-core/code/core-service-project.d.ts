import { type ProjectFileInfo } from "./project-file.js";
import type { ProjectActivation, ProjectActivationPreview, ScopeId, ScopeNode } from "./types.js";
import type { CoreServiceHost } from "./core-service-host.js";
/**
 * Register or update a project scope with a directory root and optional
 * relative globs. The deepest matching root wins during resolution.
 */
export declare function bindProject(host: CoreServiceHost, name: string, origin: string, globs?: readonly string[]): Promise<ScopeNode>;
/** Project scopes with a registered directory root. */
export declare function projects(host: CoreServiceHost): Promise<ScopeNode[]>;
/**
 * Delete one project scope and its owned data. The active project and every
 * live session pointer must be released first; otherwise a later marker
 * event could resurrect a half-deleted scope. Existing entries require
 * `force` so an accidental click cannot erase a project's variables.
 */
export declare function removeProject(host: CoreServiceHost, name: string, options?: {
    force?: boolean;
}): Promise<{
    removed: true;
    scope: ScopeId;
    entries: number;
    snapshots: number;
    warnings?: string[];
}>;
export declare function removeProjectEntries(host: CoreServiceHost, name: string, options: {
    force?: boolean;
}): Promise<{
    removed: true;
    scope: ScopeId;
    entries: number;
    snapshots: number;
    warnings?: string[];
}>;
/** Deepest project scope matching one working directory. */
export declare function projectFor(host: CoreServiceHost, cwd: string): Promise<ScopeNode | undefined>;
/** Read the nearest `.dshenv.toml` without changing state. */
export declare function discoverProject(host: CoreServiceHost, cwd: string, fileName?: string): Promise<ProjectFileInfo | undefined>;
/**
 * Describe what activating the nearest marker would change, without binding
 * the project, writing entries, starting a watcher or touching
 * `activeProject`. The panel uses this to show a diff before committing.
 */
export declare function previewProjectActivation(host: CoreServiceHost, cwd: string, options?: {
    fileName?: string;
}): Promise<ProjectActivationPreview>;
/** Last project activated from a marker file. */
export declare function currentProject(host: CoreServiceHost): Promise<{
    active?: ProjectActivation;
    project?: ScopeNode;
    file?: ProjectFileInfo;
}>;
