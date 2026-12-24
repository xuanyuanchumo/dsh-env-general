import { type TerminalProfileDeps, type TerminalProfileInfo } from "./terminal-shared.js";
/** Count managed assignments without returning their values. */
export declare function inspectManagedBlock(text: string): {
    managed: boolean;
    managedKeys: number;
};
/**
 * Inspect startup files. Missing optional files are omitted; `.profile` on
 * POSIX is kept as a not-yet-created row because it is the default write
 * target. Values are never returned, only managed-block metadata.
 */
export declare function inspectTerminalProfiles(options?: TerminalProfileDeps): Promise<TerminalProfileInfo[]>;
