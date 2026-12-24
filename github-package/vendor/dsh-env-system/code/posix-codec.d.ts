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
export interface Block {
    /** Lines that remain after every complete managed block is removed. */
    lines: string[];
    /** Index in `lines` where the next canonical block should be inserted. */
    insertAt: number;
    values: Record<string, string>;
    found: boolean;
}
export declare function splitBlock(text: string): Block;
export declare function dialectOf(file: string): PosixProfileDialect;
export declare function renderBlockLines(values: Record<string, string>, dialect: PosixProfileDialect): string[];
/** Read values managed in the shell profile block. */
export declare function readPosix(file?: string): Promise<Record<string, string>>;
