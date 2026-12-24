import type { ProjectActivation, ScopeId } from "./types.js";
import type { ProjectWatch } from "./service-contract.js";
import type { CoreServiceHost } from "./core-service-host.js";
/** Active named scopes configured for this mount. */
export declare function activeScopes(host: CoreServiceHost): {
    profile?: string;
    session?: string;
};
/**
 * Remember a DSH session object by its durable id. A resumed session can
 * replace an older object with the same id; move the project pointer when
 * the replacement has none, so the panel and the host keep one answer.
 */
export declare function rememberSession(host: CoreServiceHost, session: object): void;
export declare function sessionFor(host: CoreServiceHost, id: string): object;
/**
 * Run a stateless panel request under the session named by its URL. The
 * id is only a lookup key: an unknown or stale id gets an empty session,
 * never the global last activation.
 */
export declare function runInSession<T>(host: CoreServiceHost, id: string | undefined, run: () => T | Promise<T>): Promise<T>;
/** Live owners of one watcher, pruning collected and duplicate references. */
export declare function liveWatchOwners(host: CoreServiceHost, watch: ProjectWatch): object[];
export declare function addWatchOwner(host: CoreServiceHost, watch: ProjectWatch, session: object | null): void;
/**
 * Release one session's (or the panel's) interest in a root. The watcher
 * closes only when no session and no panel interest remain, so a panel
 * deactivation can never stop a watcher another session still uses.
 */
export declare function releaseWatchOwner(host: CoreServiceHost, root: string, session: object | null): boolean;
/** Close a watcher whose last session/panel owner is gone. */
export declare function closeWatchIfUnowned(host: CoreServiceHost, root: string, watch: ProjectWatch): boolean;
/** Active project for the current session, or the panel-wide last activation. */
export declare function activeProject(host: CoreServiceHost): ProjectActivation | undefined;
/** True when a live session or the panel hint still points at one scope. */
export declare function scopeInUse(host: CoreServiceHost, scope: ScopeId): boolean;
/** True when `candidate` is strictly below `root`. */
export declare function isDescendantPath(host: CoreServiceHost, root: string, candidate: string): boolean;
/**
 * Map a caller directory to the watcher key. Watchers are keyed by the
 * canonical project root, while callers may still hold the subdirectory they
 * activated from.
 */
export declare function watchRootForRelease(host: CoreServiceHost, cwd: string, fileName: string): Promise<string>;
/**
 * Release the activating session's (or panel's) watchers that sit under a
 * newly activated root and no longer have a marker of their own. They were
 * installed before the root marker existed and observe the same ancestors, so
 * keeping them would let a later marker edit reactivate the parent after the
 * session moved elsewhere. A nested directory with its own marker is a
 * separate project and is kept.
 */
export declare function releaseSubsumedWatches(host: CoreServiceHost, root: string, session: object | null | undefined, fileName?: string): Promise<void>;
export declare function sameProjectRoot(host: CoreServiceHost, left: string, right: string): boolean;
/** Rebind a marker change; `null` means the marker disappeared. */
export declare function refreshProject(host: CoreServiceHost, cwd: string, options: {
    fileName?: string;
    apply?: boolean;
}): Promise<ProjectActivation | null | undefined>;
