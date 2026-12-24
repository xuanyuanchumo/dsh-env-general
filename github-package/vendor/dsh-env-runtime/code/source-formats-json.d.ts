import { type IndexEntry } from "./source-index-shared.js";
export declare function nodeEntry(raw: {
    version?: string;
    lts?: unknown;
    files?: unknown;
}, platform: NodeJS.Platform, arch: string): IndexEntry | undefined;
export declare function goEntry(raw: {
    version?: string;
    files?: Array<{
        filename?: string;
        os?: string;
        arch?: string;
        kind?: string;
        sha256?: string;
        size?: number;
    }>;
}, platform: NodeJS.Platform, arch: string): IndexEntry | undefined;
export declare function adoptiumEntry(raw: Record<string, unknown>): IndexEntry | undefined;
/** Derive the python-build-standalone target triple for this platform. */
export declare function pythonTarget(platform: NodeJS.Platform, arch: string): string | undefined;
/**
 * python-build-standalone release payload. GitHub returns one release object
 * (`/releases/latest`) or an array (`/releases?per_page=N`); both are accepted.
 * Assets are named `cpython-<version>[<pre>]+<release>-<target>-install_only.tar.gz`.
 */
export declare function pythonEntries(payload: string, platform: NodeJS.Platform, arch: string): IndexEntry[];
/** Derive the repository base from a Maven metadata URL so mirrors stay mirrors. */
export declare function mavenBase(sourceUrl?: string): string;
/** Maven Central metadata; archive URLs stay on the configured mirror. */
export declare function mavenEntries(payload: string, sourceUrl?: string): IndexEntry[];
/** Gradle services index: stable final releases only, with distribution URLs. */
export declare function gradleEntries(payload: string): IndexEntry[];
/** Decode npm's SRI `sha512-<base64>` integrity into a hexadecimal digest. */
