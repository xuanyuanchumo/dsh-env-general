import type { ProjectFileInfo } from "./project-file.js";
import type { ApplyResult, ChangePlan, ProjectActivation, ScopeNode } from "./types.js";
import type { ProjectWatchView } from "./service-contract.js";
import type { CoreServiceHost } from "./core-service-host.js";
/**
 * Bind the scope described by the nearest marker and copy its `[env]` entries
 * into the project scope. Only project configuration is written; the OS is
 * not touched. `apply:false` returns the plan without committing it.
 */
export declare function activateProject(host: CoreServiceHost, cwd: string, options?: {
    fileName?: string;
    apply?: boolean;
    watch?: boolean;
}): Promise<{
    project: ScopeNode;
    file: ProjectFileInfo;
    plan?: ChangePlan;
    applied?: ApplyResult;
    active: ProjectActivation;
}>;
/**
 * Watch the activated marker and its ancestors. The callback re-reads the
 * nearest marker, rebinds the project and applies its `[env]` entries. This
 * is the portable substitute for a host cwd event: a marker edit is visible
 * while the panel stays open, and a newly created marker is picked up from
 * any watched parent.
 */
export declare function watchProject(host: CoreServiceHost, cwd: string, options?: {
    fileName?: string;
    apply?: boolean;
    debounceMs?: number;
}): Promise<ProjectWatchView>;
/**
 * Release this session's watch interest. A no-session call releases only
 * the panel slot, so it cannot stop a watcher a host session still uses.
 */
export declare function unwatchProject(host: CoreServiceHost, cwd: string): Promise<{
    cwd: string;
    watching: boolean;
    removed: boolean;
}>;
/** Clear the active project without deleting its scope or entries. */
export declare function deactivateProject(host: CoreServiceHost): Promise<boolean>;
/**
 * Align the active project with one host working directory. A marker found
 * from `cwd` activates the project; leaving every marker clears the active
 * project while keeping the project scope for later reuse. This method never
 * throws for a missing marker, so a host pre-step hook can call it directly.
 */
export declare function syncProjectDirectory(host: CoreServiceHost, cwd: string, options?: {
    fileName?: string;
    apply?: boolean;
    watch?: boolean;
}): Promise<{
    action: "activated" | "deactivated" | "unchanged" | "none";
    cwd: string;
    active?: ProjectActivation;
    file?: ProjectFileInfo;
    previous?: ProjectActivation;
}>;
