/**
 * Watch the marker files that can change a project scope.
 *
 * A project can be entered by changing the working directory, but the host
 * does not expose that event to plugins. Watching every ancestor directory for
 * `.dshenv.toml` create/change events is portable and covers the common case:
 * the marker is edited or added while the panel is open.
 * @module dsh-env-core/project-watch
 */

import { watch, type FSWatcher } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";

/** Optional watcher factory; tests use it to drive callbacks without filesystem timing. */
export type WatchFactory = (
  dir: string,
  listener: (event: string, fileName: string | Buffer | null) => void,
) => FSWatcher;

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

function markerName(fileName?: string): string {
  return fileName && !isAbsolute(fileName) ? fileName : ".dshenv.toml";
}

function markerMatches(fileName: string | Buffer | null, marker: string): boolean {
  if (fileName === null) return true;
  return String(fileName) === marker;
}

/**
 * Watch `cwd` and its ancestors for marker changes. Missing directories are
 * skipped instead of failing the caller: a project may be activated from a
 * path that is about to be created.
 */
export function watchProjectDirs(cwd: string, options: ProjectWatchOptions): ProjectWatchHandle {
  const root = resolve(cwd);
  const marker = markerName(options.fileName);
  const maxDepth = Math.max(0, options.maxDepth ?? 32);
  const debounceMs = Math.max(0, options.debounceMs ?? 250);
  const watchers: FSWatcher[] = [];
  const directories: string[] = [];
  const watchFactory: WatchFactory =
    options.watchFactory ?? ((dir, listener) => watch(dir, { persistent: false }, listener));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const schedule = (): void => {
    if (closed) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (!closed) options.onChange(root);
    }, debounceMs);
    timer.unref?.();
  };

  let dir = root;
  for (let depth = 0; depth <= maxDepth; depth += 1) {
    try {
      const watcher = watchFactory(dir, (_event, fileName) => {
        if (markerMatches(fileName, marker)) schedule();
      });
      // fs.watch can emit asynchronous errors (EMFILE, deleted parent, network
      // share hiccup). Without a listener Node treats them as uncaught.
      watcher.on("error", () => {
        /* the next refresh/activation rebuilds the watcher set */
      });
      watcher.unref?.();
      watchers.push(watcher);
      directories.push(dir);
    } catch {
      // A missing or unreadable ancestor simply has no watcher.
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return {
    cwd: root,
    directories,
    close() {
      if (closed) return;
      closed = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      for (const watcher of watchers) {
        try {
          watcher.close();
        } catch {
          // Already closed by the filesystem.
        }
      }
      watchers.length = 0;
    },
  };
}
