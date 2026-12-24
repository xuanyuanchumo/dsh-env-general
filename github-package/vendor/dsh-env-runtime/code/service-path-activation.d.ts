import { type ScopeSyncResult } from "dsh-env-system";
import { type AdapterId, type RuntimeSpec } from "./types.js";
import type { EnvRuntimeService } from "./service.js";
type Host = Pick<EnvRuntimeService, "activationEnv" | "config" | "core" | "exeSubdir" | "exists" | "snapshotRefs" | "systemTarget" | "tryVersion">;
export declare function pathSegmentsFor(host: Host, spec: RuntimeSpec, kind: AdapterId, home: string, segment: string, env: Record<string, string | undefined>): Promise<{
    segments: string[];
    warnings: string[];
}>;
export declare function syncScopeKeys(host: Host, scope: string, keys: readonly string[], syncOptions?: {
    allowPathShrink?: boolean;
}): Promise<ScopeSyncResult | undefined>;
export declare function snapshotRefs(host: Host, scope: string): Promise<string[]>;
export declare function newestSnapshot(host: Host, scope: string, before: readonly string[]): Promise<string | undefined>;
export declare function verifyActivation(host: Host, spec: RuntimeSpec, scope: string, options: {
    home: string;
    segment: string;
    version: string;
    extra?: Record<string, string>;
    verifyVersion?: boolean;
    segments?: readonly string[];
    expectedPath?: string;
}): Promise<{
    reported?: string;
    warnings: string[];
}>;
export declare function tryVersion(host: Host, binary: string, args: readonly string[], hidden?: boolean): Promise<string | undefined>;
export {};
