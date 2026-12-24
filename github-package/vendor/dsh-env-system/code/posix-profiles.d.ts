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
