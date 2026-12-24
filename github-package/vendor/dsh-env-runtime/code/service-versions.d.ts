import { type RuntimeSpec, type RuntimeVersionsResult } from "./types.js";
import { type VersionFileApplyResult, type VersionFilePreview } from "./config.js";
import type { EnvRuntimeService } from "./service.js";
type Host = Pick<EnvRuntimeService, "active" | "adapter" | "allSpecs" | "config" | "core" | "current" | "installedVersions" | "loaded" | "nativeLocations" | "previewVersionFiles" | "readOsVersion" | "root" | "runCommand" | "sourceIndex" | "sourcesFor" | "spec" | "use" | "versionFromEnvValues" | "versionOfSegment" | "versionPath">;
export declare function active(host: Host, spec: RuntimeSpec, preloaded?: {
    sys?: Record<string, string>;
    user?: Record<string, string>;
}): Promise<string | undefined>;
export declare function versions(host: Host, id: string, options?: {
    prerelease?: boolean;
    force?: boolean;
}): Promise<RuntimeVersionsResult>;
export declare function previewVersionFiles(host: Host, cwd: string, scope?: string): Promise<VersionFilePreview>;
export declare function applyVersionFiles(host: Host, cwd: string, scope: string, options?: {
    apply?: boolean;
    runtimes?: string[];
    force?: boolean;
}): Promise<VersionFileApplyResult>;
export {};
