import { type UpdateCheck, type UpdateReport, type UpdateResult } from "./types.js";
import type { EnvRuntimeService } from "./service.js";
type Host = Pick<EnvRuntimeService, "allSpecs" | "config" | "current" | "doc" | "install" | "loaded" | "spec" | "updateOf" | "use" | "versions">;
export declare function checkUpdates(host: Host, options?: {
    runtimeIds?: string[];
    prerelease?: boolean;
    concurrency?: number;
}): Promise<UpdateReport>;
export declare function update(host: Host, id: string, options: {
    scope: string;
    apply?: boolean;
    allowMajor?: boolean;
    force?: boolean;
    prerelease?: boolean;
    sourceId?: string;
    signal?: AbortSignal;
    onProgress?: (line: string) => void;
}): Promise<UpdateResult>;
export declare function updateOf(host: Host, id: string, prerelease: boolean): Promise<UpdateCheck>;
export {};
