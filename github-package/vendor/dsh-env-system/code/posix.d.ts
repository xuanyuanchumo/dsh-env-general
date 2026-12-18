/** Syntax used by one managed shell profile block. */
export type PosixProfileDialect = "posix" | "fish";
/** One shell profile file that receives the managed block. */
export interface PosixProfileTarget {
    file: string;
    dialect: PosixProfileDialect;
}
/**
 * Startup files a user's terminal may read. `~/.profile` is always written
 * (the historical target); the other files are updated only when they already
 * exist, so the plugin never creates a zsh/bash/fish configuration a user does
 * not have.
 */
export declare const POSIX_PROFILE_CANDIDATES: readonly {
    name: string;
    dialect: PosixProfileDialect;
}[];
/** File that carries the managed block. */
export declare function posixProfilePath(): string;
/** Files and syntax this platform should keep in sync for new terminals. */
export declare function posixProfileTargets(home?: string): Promise<PosixProfileTarget[]>;
/** Read values managed in the shell profile block. */
export declare function readPosix(file?: string): Promise<Record<string, string>>;
/** Injectable filesystem hooks for hermetic failure tests. */
export interface PosixWriteOptions {
    /** Replace the final rename; tests can make one target fail mid-commit. */
    rename?: (from: string, to: string) => Promise<void>;
    /** Resolve the real target of a symlinked profile; defaults to `realpath`. */
    realpath?: (file: string) => Promise<string>;
}
/** Merge set/unset operations into the managed block and rewrite the profile. */
export declare function writePosix(changes: {
    set: Record<string, string>;
    unset: readonly string[];
}, file?: string, options?: PosixWriteOptions): Promise<void>;
/** Read the managed blocks of every profile that exists for this home. */
export declare function readPosixProfiles(home?: string): Promise<Record<string, string>>;
/**
 * Write one consistent managed block to every existing startup file: `.profile`
 * plus the bash/zsh/fish files the user already has. The commit is two-phase
 * (all temp files, then all renames, restore on failure), and a failed
 * read-back throws so the system service can restore the scope as well.
 */
export declare function writePosixProfiles(changes: {
    set: Record<string, string>;
    unset: readonly string[];
}, home?: string, options?: PosixWriteOptions): Promise<void>;
