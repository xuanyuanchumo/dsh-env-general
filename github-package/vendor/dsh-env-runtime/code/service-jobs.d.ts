import { type RuntimeJobView } from "./jobs.js";
import { type RuntimeLauncher, type RuntimeSpec } from "./types.js";
import type { EnvRuntimeService } from "./service.js";
type Host = Pick<EnvRuntimeService, "exists" | "install" | "installBackground" | "jobs" | "jobsRefresh" | "jobsRefreshAt" | "loaded" | "readDiskDoc" | "refreshJobsFromDisk" | "spec">;
export declare function launchersFor(host: Host, entry: {
    bin?: Record<string, string>;
}, spec: RuntimeSpec): RuntimeLauncher[];
export declare function materializeLaunchers(host: Host, target: string, launchers: readonly RuntimeLauncher[]): Promise<void>;
export declare function installBackground(host: Host, id: string, version: string, sourceId?: string): string;
export declare function refreshJobsFromDisk(host: Host): void;
export declare function jobList(host: Host): RuntimeJobView[];
export declare function jobGet(host: Host, id: string): RuntimeJobView | undefined;
export declare function jobCancel(host: Host, id: string, reason?: string): boolean;
export declare function jobRetry(host: Host, id: string): string;
export {};
