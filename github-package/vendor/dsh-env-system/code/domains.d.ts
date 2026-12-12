/**
 * Read-only inventory of the environment domains around the plugin: the DSH
 * process, the Windows registry (user, machine and session volatile), the POSIX
 * profile block and the shell rc files a user actually sources.
 * @module dsh-env-system/domains
 */
import { type WindowsScope } from "./windows.js";
/** Every domain a read may cover. */
export declare const OS_DOMAINS: readonly ["process", "user", "sys", "volatile", "shell"];
/** One readable environment domain. */
export type OsDomain = (typeof OS_DOMAINS)[number];
/** Outcome of reading one domain. */
export interface OsDomainRead {
    id: OsDomain;
    available: boolean;
    /** Why the domain could not be read; absent when `available` is true. */
    reason?: string;
    /** True when this plugin is allowed to write the domain. */
    writable: boolean;
    values: Record<string, string>;
    /** Where the values came from (registry key or the files that were read). */
    source?: string;
    /** Shell keys whose text still contains an expansion and is not a literal. */
    unresolved?: string[];
}
/** Shell rc inventory with provenance. */
export interface ShellProfileRead {
    files: string[];
    values: Record<string, string>;
    /** Keys whose value contains `$`, `${…}` or backticks rather than a literal. */
    unresolved: string[];
}
/** Injectable readers, primarily for hermetic tests. */
export interface OsDomainDeps {
    platform?: NodeJS.Platform;
    processEnv?: NodeJS.ProcessEnv;
    readRegistry?: (scope: WindowsScope) => Promise<Record<string, string>>;
    readProfile?: () => Promise<Record<string, string>>;
    readShell?: () => Promise<ShellProfileRead>;
    /** Opt-in resolved-login-shell sample; absent means profile parsing only. */
    sampleShell?: () => Promise<ShellProfileRead>;
    /** Machine writes need both the panel opt-in and an elevated process. */
    machineWritable?: boolean;
    elevated?: boolean;
}
/** Candidate shell rc files, in the order a login shell would source them. */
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
 * Read the requested domains. A domain that cannot be read reports why instead
 * of failing the whole inventory, so a panel can still show the others.
 */
export declare function readOsDomains(ids?: readonly OsDomain[], deps?: OsDomainDeps): Promise<OsDomainRead[]>;
/** Merge precedence: machine first, process last, so the closest wins. */
export declare const OS_MERGE_ORDER: readonly OsDomain[];
/**
 * Merge domains into the view a child process would see. Domains are ordered by
 * the platform's real precedence (`sys → user → volatile → shell → process`),
 * so a caller that passes them in registry order cannot let the machine value
 * shadow the user value. Later domains win and PATH-like values are left
 * verbatim; callers that need expansion use `expandPathValue` from the runtime
 * package.
 */
export declare function mergeDomains(domains: readonly OsDomainRead[]): Record<string, string>;
