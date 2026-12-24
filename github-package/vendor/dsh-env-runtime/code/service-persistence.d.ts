import { type RuntimeJobView } from "./jobs.js";
import { type RuntimeDoc } from "./types.js";
import { type ConfigConflictChoices, type RuntimeConfig } from "./config.js";
import type { EnvRuntimeService } from "./service.js";
type Host = Pick<EnvRuntimeService, "cancelSaveRetry" | "config" | "configBaseline" | "disposed" | "doc" | "docPath" | "jobs" | "loaded" | "lock" | "mergeJobsWithDisk" | "normalizeDoc" | "persistRuntimeConfig" | "persistenceFailure" | "readDiskDoc" | "saveDoc" | "saveRetryAttempts" | "saveRetryEpoch" | "saveRetryTimer" | "scheduleSaveRetry" | "specs">;
export declare function normalizeDoc(host: Host, parsed: RuntimeDoc): RuntimeDoc;
export declare function loadDoc(host: Host): Promise<void>;
export declare function saveDoc(host: Host): Promise<void>;
export declare function persistRuntimeConfig(host: Host, value: RuntimeConfig): Promise<void>;
export declare function resolveConfigConflict(host: Host, choices: ConfigConflictChoices): Promise<{
    resolved: string[];
}>;
export declare function discardConfigChanges(host: Host): Promise<void>;
export declare function persistenceWarning(host: Host): string | undefined;
export declare function healthSnapshot(host: Host): {
    status: "ok" | "degraded";
    persistenceFailure?: string;
    jobs: {
        total: number;
        running: number;
        failed: number;
        interrupted: number;
    };
};
export declare function cancelSaveRetry(host: Host): void;
export declare function scheduleSaveRetry(host: Host, epoch: number): void;
export declare function readDiskDoc(host: Host): Promise<RuntimeDoc | undefined>;
export declare function mergeJobsWithDisk(host: Host, memory: readonly RuntimeJobView[]): Promise<RuntimeJobView[]>;
export declare function runCommand(host: Host, command: string, args: string[], options: {
    timeoutMs: number;
    signal?: AbortSignal;
}): Promise<{
    stdout: string;
    stderr: string;
}>;
export {};
