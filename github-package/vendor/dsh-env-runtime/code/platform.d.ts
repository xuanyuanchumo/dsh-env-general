import { execFile } from "node:child_process";
export declare const execFileAsync: typeof execFile.__promisify__;
export declare const WINDOWS: boolean;
export declare const EXE: string;
/** Upper bound on manual probe directories kept in `runtime.json`. */
export declare const MAX_MANUAL_ROOTS = 64;
/** Numeric major component of a semantic version, if one can be parsed. */
export declare function majorOf(version: string | undefined): number | undefined;
