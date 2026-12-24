import { execFileAsync } from "./platform.js";
/**
 * Reject archive member names that could escape the staging directory or, on
 * Windows, resolve to a device/alternate-data-stream path. The `windows` flag
 * is injectable so POSIX tests can exercise the Windows rules deterministically.
 */
export declare function assertSafeEntryName(name: string, windows?: boolean): void;
/** Whether a link at `linkPath` whose raw target is `link` leaves `root`. */
export declare function symlinkEscapes(root: string, linkPath: string, link: string): boolean;
/** Reject symlinks whose resolved target lies outside the staging directory. */
export declare function assertContainedSymlinks(root: string): Promise<void>;
/** Extract an archive into `target` and strip a single top-level directory. */
export declare function extractArchive(archive: string, target: string, options?: {
    run?: typeof execFileAsync;
    remove?: (path: string) => Promise<void>;
}): Promise<void>;
