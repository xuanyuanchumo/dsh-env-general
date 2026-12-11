import type { SourceSignatureSpec } from "./types.js";
/** Hash one file with SHA-256. */
export declare function sha256File(file: string): Promise<string>;
/** Hash one file with SHA-512, used by npm registry integrity metadata. */
export declare function sha512File(file: string): Promise<string>;
/** Stable `.part` path for one URL and target, so different sources never mix bytes. */
export declare function partialPath(url: string, target: string): string;
/** Derive a safe cache filename from a URL, ignoring query and fragment. */
export declare function archiveNameFor(url: string, fallback: string): string;
/** Remove stale or oversized `.part` files in one cache directory; returns deleted count. */
export declare function sweepPartials(dir: string, options?: {
    maxAgeMs?: number;
    maxBytes?: number;
}): Promise<number>;
/** Download a URL to a file and return its size. Supports HTTP Range resume. */
export declare function download(url: string, target: string, options: {
    timeoutMs: number;
    signal?: AbortSignal;
    expectedSha256?: string;
    expectedSha512?: string;
    /** Optional detached signature over the archive's SHA-256 digest. */
    signature?: SourceSignatureSpec;
    resume?: boolean;
    /** Delete a `.part` older than this before resuming; 0 disables the age check. */
    partialMaxAgeMs?: number;
    /** Delete a `.part` larger than this before resuming; 0 disables the size check. */
    partialMaxBytes?: number;
    onProgress?: (received: number, total?: number) => void;
}): Promise<number>;
/** Reject archive member names that could escape the staging directory. */
export declare function assertSafeEntryName(name: string): void;
/** Extract an archive into `target` and strip a single top-level directory. */
export declare function extractArchive(archive: string, target: string): Promise<void>;
