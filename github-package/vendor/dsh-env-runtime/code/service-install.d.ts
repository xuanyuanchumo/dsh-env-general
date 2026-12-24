import { type InstallResult } from "./types.js";
import type { EnvRuntimeService } from "./service.js";
type Host = Pick<EnvRuntimeService, "adapter" | "binaryPath" | "canonicalVersion" | "config" | "emit" | "exists" | "installedVersions" | "invalidateRuntime" | "launchersFor" | "loaded" | "lock" | "materializeLaunchers" | "nativeLocations" | "recordInstall" | "root" | "runCommand" | "sourceIndex" | "sourcesFor" | "spec" | "tryVersion" | "versions">;
export declare function install(host: Host, id: string, version: string, sourceId?: string, signal?: AbortSignal, onProgress?: (line: string) => void, expected?: {
    sourceId?: string;
    sha256?: string;
    sha512?: string;
}): Promise<InstallResult>;
export {};
