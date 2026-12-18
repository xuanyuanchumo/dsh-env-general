/** Syntax used by one managed shell profile block. */
export type PosixProfileDialect = "posix" | "fish";
/** One shell profile file that receives the managed block. */
export interface PosixProfileTarget {
    file: string;
    dialect: PosixProfileDialect;
}
/** File that carries the managed block. */
export declare function posixProfilePath(): string;
/** Files and syntax this platform should keep in sync for new terminals. */
export declare function posixProfileTargets(home?: string): Promise<PosixProfileTarget[]>;
/** Read values managed in the shell profile block. */
export declare function readPosix(file?: string): Promise<Record<string, string>>;
/** Merge set/unset operations into the managed block and rewrite the profile. */
export declare function writePosix(changes: {
    set: Record<string, string>;
    unset: readonly string[];
}, file?: string): Promise<void>;
/** Read the managed blocks of every profile that exists for this home. */
export declare function readPosixProfiles(home?: string): Promise<Record<string, string>>;
/**
 * Write one consistent managed block to every existing startup file: `.profile`
 * plus the bash/zsh/fish files the user already has. A failed read-back throws
 * so the system service can restore every scope from its pre-write snapshot.
 */
export declare function writePosixProfiles(changes: {
    set: Record<string, string>;
    unset: readonly string[];
}, home?: string): Promise<void>;
