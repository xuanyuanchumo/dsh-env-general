import { type IndexEntry } from "./source-index-shared.js";
/** Match a separator-delimited token without letting `darwin` match `win`. */
export declare function hasToken(name: string, tokens: readonly string[]): boolean;
/** Pick the GitHub asset for this platform without accepting another OS build. */
export declare function githubAsset(assets: Record<string, unknown>[], platform: NodeJS.Platform, arch: string): Record<string, unknown> | undefined;
/** Parse the GitHub Releases API array into the common index shape. */
export declare function githubEntries(payload: string, platform: NodeJS.Platform, arch: string): IndexEntry[];
export declare function decodeHtml(value: string): string;
/**
 * Extract a version from an archive path or link text. A full semver parser
 * would swallow filename suffixes such as `-linux-x64`, so only the numeric
 * core plus a recognised pre-release marker is kept.
 */
export declare function versionFromLink(value: string): string | undefined;
/** Extract archive links and their versions from an official HTML index page. */
export declare function htmlEntries(payload: string, sourceUrl?: string): IndexEntry[];
/** Pick the archive that matches this platform. */
export declare function integrityToSha512(value: unknown): string | undefined;
/** Parse an npm registry packument for one package. */
export declare function npmEntries(payload: string): IndexEntry[];
/** Normalize npm's string-or-object `bin` field into command -> script. */
export declare function npmBin(value: unknown, packageName: string): Record<string, string> | undefined;
export declare function genericEntry(raw: Record<string, unknown>): IndexEntry | undefined;
