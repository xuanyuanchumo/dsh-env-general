/** File that carries the managed block. */
export declare function posixProfilePath(): string;
/** Read values managed in the shell profile block. */
export declare function readPosix(file?: string): Promise<Record<string, string>>;
/** Merge set/unset operations into the managed block and rewrite the profile. */
export declare function writePosix(changes: {
    set: Record<string, string>;
    unset: readonly string[];
}, file?: string): Promise<void>;
