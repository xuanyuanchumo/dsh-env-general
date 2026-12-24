import { type AdapterId, type RuntimeConfigurePatch, type RuntimeSpec, type RuntimeView } from "./types.js";
import type { EnvRuntimeService } from "./service.js";
type Host = Pick<EnvRuntimeService, "active" | "adapter" | "adapterCache" | "allSpecs" | "configureRuntime" | "doc" | "emit" | "installedVersions" | "invalidateRuntime" | "isSelected" | "list" | "loaded" | "nativeLocations" | "preferredAdapters" | "readOsScopeValues" | "root" | "rootCache" | "runCommand" | "saveDoc" | "sourceIndex" | "sourceViews" | "spec" | "specs">;
export declare function preferredAdapters(host: Host, spec: RuntimeSpec): AdapterId[];
export declare function adapter(host: Host, spec: RuntimeSpec): Promise<AdapterId>;
export declare function root(host: Host, spec: RuntimeSpec): Promise<string>;
export declare function list(host: Host): Promise<RuntimeView[]>;
export declare function allSpecs(host: Host): RuntimeSpec[];
export declare function isSelected(host: Host, id: string): boolean;
export declare function chosen(host: Host): Promise<string[]>;
export declare function select(host: Host, ids: string[]): Promise<RuntimeView[]>;
export declare function spec(host: Host, id: string): RuntimeSpec;
export declare function configureRuntime(host: Host, id: string, patch: RuntimeConfigurePatch): Promise<RuntimeView>;
export declare function setInstallRoot(host: Host, id: string, root: string | null): Promise<RuntimeView>;
export declare function addInstallRoot(host: Host, id: string, root: string): Promise<RuntimeView>;
export declare function removeInstallRoot(host: Host, id: string, root: string): Promise<RuntimeView>;
export declare function addRuntime(host: Host, spec: RuntimeSpec): Promise<RuntimeView>;
export declare function removeRuntime(host: Host, id: string, options?: {
    force?: boolean;
}): Promise<{
    runtimeId: string;
    removed: boolean;
}>;
export {};
