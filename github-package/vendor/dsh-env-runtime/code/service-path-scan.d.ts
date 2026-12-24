import { type PathValue } from "./pathprobe.js";
import { type PathResolution, type PathScope, type RuntimeScan, type RuntimeSpec } from "./types.js";
import type { EnvRuntimeService } from "./service.js";
type Host = Pick<EnvRuntimeService, "adapter" | "config" | "core" | "current" | "installedVersions" | "isDirectory" | "loaded" | "normalizeSources" | "pathProbe" | "pathSettingsNow" | "readOsScopeValues" | "root" | "safeReaddir" | "spec" | "systemTarget" | "versionFromEnvValues" | "versionOfSegment" | "versionPath">;
export declare function versionFromEnvValues(host: Host, spec: RuntimeSpec, values: Record<string, string>): Promise<string | undefined>;
export declare function readOsVersion(host: Host, spec: RuntimeSpec, scope: "user" | "sys"): Promise<string | undefined>;
export declare function readPathScopes(host: Host, sources: readonly PathScope[], scope?: string): Promise<{
    values: PathValue[];
    env: Record<string, string | undefined>;
    warnings: string[];
}>;
export declare function scanVersions(host: Host, id: string, options?: {
    verify?: boolean;
    sources?: readonly string[];
    includePath?: boolean;
    scope?: string;
}): Promise<RuntimeScan>;
export declare function resolveOnPath(host: Host, id: string, options?: {
    sources?: readonly string[];
    scope?: string;
    verify?: boolean;
}): Promise<PathResolution>;
export {};
