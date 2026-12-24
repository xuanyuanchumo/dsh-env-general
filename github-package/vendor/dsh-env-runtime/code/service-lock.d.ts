import { type RuntimeInstallRecord, type RuntimeLockApplyResult, type RuntimeLockChecksum, type RuntimeLockEntry, type RuntimeLockExportResult, type RuntimeLockFile, type RuntimeLockRow, type RuntimeLockVerifyResult } from "./types.js";
import type { EnvRuntimeService } from "./service.js";
type Host = Pick<EnvRuntimeService, "adapter" | "canonicalVersion" | "chosen" | "current" | "doc" | "emit" | "install" | "installedVersions" | "loaded" | "lockChecksum" | "lockPath" | "lockRow" | "readRuntimeLock" | "saveDoc" | "sourcesFor" | "spec" | "use" | "verifyRuntimeLock">;
export declare function lockVersion(host: Host, id: string, version: string | null): Promise<{
    runtimeId: string;
    locked?: string;
}>;
export declare function listLocks(host: Host): Promise<Record<string, string>>;
export declare function lockPath(host: Host, cwd: string, file?: string): string;
export declare function readRuntimeLock(host: Host, file: string): Promise<{
    found: boolean;
    lock?: RuntimeLockFile;
    warnings: string[];
}>;
export declare function recordInstall(host: Host, id: string, version: string, record: RuntimeInstallRecord, onProgress?: (line: string) => void): Promise<void>;
export declare function lockChecksum(host: Host, entry: RuntimeLockEntry, record?: RuntimeInstallRecord): RuntimeLockChecksum;
export declare function exportRuntimeLock(host: Host, options: {
    cwd: string;
    file?: string;
    runtimes?: string[];
    scope?: string;
    write?: boolean;
}): Promise<RuntimeLockExportResult>;
export declare function lockRow(host: Host, entry: RuntimeLockEntry, scope: string): Promise<RuntimeLockRow>;
export declare function verifyRuntimeLock(host: Host, options: {
    cwd: string;
    file?: string;
    scope?: string;
}): Promise<RuntimeLockVerifyResult>;
export declare function applyRuntimeLock(host: Host, options: {
    cwd: string;
    file?: string;
    scope?: string;
    apply?: boolean;
    force?: boolean;
    strict?: boolean;
}): Promise<RuntimeLockApplyResult>;
export {};
