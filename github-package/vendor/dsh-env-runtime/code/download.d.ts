/** Hash one file with SHA-256. */
export declare function sha256File(file: string): Promise<string>;
/** Download a URL to a file and return its size. */
export declare function download(url: string, target: string, options: {
    timeoutMs: number;
    signal?: AbortSignal;
    expectedSha256?: string;
    onProgress?: (received: number, total?: number) => void;
}): Promise<number>;
/** Extract an archive into `target` and strip a single top-level directory. */
export declare function extractArchive(archive: string, target: string): Promise<void>;
