/**
 * Watch the marker files that can change a project scope.
 *
 * A project can be entered by changing the working directory, but the host
 * does not expose that event to plugins. Watching every ancestor directory for
 * `.dshenv.toml` create/change events is portable and covers the common case:
 * the marker is edited or added while the panel is open.
 * @module dsh-env-core/project-watch
 */
import { type FSWatcher } from "node:fs";
/** Optional watcher factory; tests use it to drive callbacks without filesystem timing. */
export type WatchFactory = (dir: string, listener: (event: string, fileName: string | Buffer | null) => void) => FSWatcher;
/** Options accepted by {@link watchProjectDirs}. */
export interface ProjectWatchOptions {
    /** Marker name, default `.dshenv.toml`. */
    fileName?: string;
    /** Coalesce editor save bursts; default 250 ms. */
    debounceMs?: number;
    /** Maximum ancestor directories to watch; default 32. */
    maxDepth?: number;
    /** Testing seam; production uses `node:fs.watch`. */
    watchFactory?: WatchFactory;
    /** Called after a marker event settles. */
    onChange: (cwd: string) => void;
}
/** Handle returned by {@link watchProjectDirs}. */
export interface ProjectWatchHandle {
    /** Absolute working directory that was watched. */
    cwd: string;
    /** Directories that acquired a filesystem watcher. */
    directories: string[];
    close(): void;
}
/**
 * Watch `cwd` and its ancestors for marker changes. Missing directories are
 * skipped instead of failing the caller: a project may be activated from a
 * path that is about to be created.
 */
export declare function watchProjectDirs(cwd: string, options: ProjectWatchOptions): ProjectWatchHandle;
