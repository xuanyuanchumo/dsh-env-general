import { type ApplyResult } from "dsh-env-core";
import { type AdapterId, type RuntimeSpec, type UseResult } from "./types.js";
import type { EnvRuntimeService } from "./service.js";
type Host = Pick<EnvRuntimeService, "activate" | "activationEnv" | "active" | "adapter" | "allSpecs" | "binaryPath" | "canonicalVersion" | "composePath" | "config" | "core" | "doc" | "emit" | "exists" | "invalidateRuntime" | "isDirectory" | "loaded" | "managedSegments" | "mergePathBaseline" | "newestSnapshot" | "orderPath" | "pathSegmentsFor" | "readScopeOsPath" | "root" | "runCommand" | "runtimeEnv" | "saveDoc" | "snapshotRefs" | "sourceIndex" | "spec" | "syncScopeKeys" | "systemTarget" | "tryVersion" | "undoActivation" | "verifyActivation" | "versionPath" | "withNotes">;
export declare function remove(host: Host, id: string, version: string, options?: {
    allowExternal?: boolean;
}): Promise<void>;
export declare function use(host: Host, id: string, version: string, scope: string, options?: {
    force?: boolean;
    verify?: boolean;
    dryRun?: boolean;
    actor?: string;
}): Promise<UseResult>;
export declare function usePath(host: Host, id: string, dir: string, scope: string, options?: {
    force?: boolean;
    home?: string;
    verify?: boolean;
    dryRun?: boolean;
}): Promise<ApplyResult & {
    verified: boolean;
    reported?: string;
    warnings: string[];
    planId?: string;
    dryRun?: boolean;
}>;
export declare function runtimeEnv(host: Host, spec: RuntimeSpec, home: string, version: string): Record<string, string>;
export declare function activate(host: Host, spec: RuntimeSpec, scope: string, options: {
    home: string;
    segment: string;
    version: string;
    actor: string;
    kind: AdapterId;
    extra: Record<string, string>;
    verifyVersion?: boolean;
    dryRun?: boolean;
}): Promise<ApplyResult & {
    verified: boolean;
    reported?: string;
    warnings: string[];
    planId?: string;
    dryRun?: boolean;
}>;
export declare function withNotes(host: Host, error: unknown, notes: readonly string[]): unknown;
export declare function undoActivation(host: Host, scope: string, before: readonly string[], keys: readonly string[], osPathBefore?: string): Promise<string[]>;
export declare function managedSegments(host: Host, managed: Record<string, string>, env: Record<string, string | undefined>): string[];
export declare function companionSegments(host: Host, managed: Record<string, string>, env: Record<string, string | undefined>): Record<string, string[]>;
export declare function exeSubdir(host: Host, spec: RuntimeSpec, kind: AdapterId): string;
export declare function activationEnv(host: Host, values: Record<string, {
    value?: string;
} | undefined>, managed: Record<string, string>, spec: RuntimeSpec, home: string, extra: Record<string, string>): Record<string, string | undefined>;
export declare function composePath(host: Host, current: string, next: readonly string[], own: readonly string[], env: Record<string, string | undefined>): string;
export declare function orderPath(host: Host, current: string, spec: RuntimeSpec, managed: Record<string, string>, env: Record<string, string | undefined>): string;
export {};
