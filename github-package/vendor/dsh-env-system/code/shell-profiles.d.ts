/**
 * Static inventory of shell startup files. POSIX rc files are parsed for
 * `export`/bare/fish assignments; Windows additionally reads the PowerShell 7
 * and Windows PowerShell 5.1 profiles so the shell domain covers the host's
 * native terminal as well as Git Bash.
 * @module dsh-env-system/shell-profiles
 */
import { join } from "node:path";
/** Shell rc inventory with provenance. */
export interface ShellProfileRead {
    files: string[];
    values: Record<string, string>;
    /** Keys whose value contains `$`, `${…}` or backticks rather than a literal. */
    unresolved: string[];
}
/** Candidate POSIX shell rc files, in the order a login shell would source them. */
export declare function shellProfileFiles(home?: string): string[];
/**
 * Parse `export KEY=VALUE`, bare `KEY=VALUE` and fish `set -gx KEY VALUE` lines
 * at column zero. Lines inside `if`/function bodies are indented and therefore
 * skipped: the reader reports what a shell would export, not what it might
 * conditionally export.
 */
export declare function parseShellProfile(text: string): {
    values: Record<string, string>;
    unresolved: string[];
};
/** Read every existing rc file; later files win, matching shell sourcing order. */
export declare function readShellProfiles(files?: string[]): Promise<ShellProfileRead>;
/**
 * PowerShell profile candidates for the current user, in load order. Windows
 * PowerShell 5.1 comes before PowerShell 7 so the newer host profile wins when
 * both define the same key.
 */
export declare function powershellProfileFiles(home?: string, env?: NodeJS.ProcessEnv, joinPath?: typeof join): string[];
/**
 * Parse unconditional column-zero PowerShell environment assignments:
 * `$env:NAME = 'literal'` and `Set-Item -Path Env:NAME -Value 'literal'`.
 * Double-quoted values with `$` expansion stay verbatim and are marked
 * unresolved, matching the POSIX reader's contract.
 */
export declare function parsePowerShellProfile(text: string): {
    values: Record<string, string>;
    unresolved: string[];
};
/**
 * Read the Windows terminal environment statically: Git Bash rc files first,
 * then Windows PowerShell 5.1 and PowerShell 7 profiles (PowerShell 7 last).
 */
export declare function readWindowsShellProfiles(home?: string, env?: NodeJS.ProcessEnv): Promise<ShellProfileRead>;
