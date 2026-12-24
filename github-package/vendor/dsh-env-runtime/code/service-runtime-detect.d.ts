import type { EnvRuntimeService } from "./service.js";
type Host = Pick<EnvRuntimeService, "binaryPath" | "config" | "core" | "currentWithOs" | "exists" | "installedVersions" | "loaded" | "readOsScopeValues" | "resolveOnPath" | "spec" | "versionFromEnvValues" | "versionOfSegment">;
export declare function safeReaddir(host: Host, dir: string): Promise<string[]>;
export declare function isDirectory(host: Host, path: string): Promise<boolean>;
export declare function detect(host: Host, id: string): Promise<{
    version: string;
    path: string;
    raw: string;
} | undefined>;
export declare function currentWithOs(host: Host, id: string, scope: string, preloaded?: Record<string, string>): Promise<string | undefined>;
export declare function current(host: Host, id: string, scope: string): Promise<string | undefined>;
export declare function currentMany(host: Host, ids: readonly string[], scope: string): Promise<Record<string, string | undefined>>;
export {};
