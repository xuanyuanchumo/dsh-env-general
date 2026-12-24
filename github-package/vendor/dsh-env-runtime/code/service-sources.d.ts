import { type RuntimeSpec, type SourceProbe, type SourceSpec, type SourceView } from "./types.js";
import { type MetricAuditRow, type RuntimeMetrics } from "./metrics.js";
import type { EnvRuntimeService } from "./service.js";
type Host = Pick<EnvRuntimeService, "adapter" | "adapterCache" | "config" | "doc" | "emit" | "exists" | "installedCache" | "installedVersions" | "loaded" | "locationCache" | "nativeLocations" | "rootCache" | "runCommand" | "saveDoc" | "sourceIndex" | "sourceViews" | "sourcesFor" | "spec" | "tryVersion" | "versionPath" | "versionPathCache">;
export declare function sourcesFor(host: Host, spec: RuntimeSpec): SourceSpec[];
export declare function sourceViews(host: Host, spec: RuntimeSpec): SourceView[];
export declare function metrics(_host: Host): RuntimeMetrics;
export declare function metricsAudit(_host: Host): {
    generatedAt: string;
    rows: MetricAuditRow[];
};
export declare function sources(host: Host, runtimeId: string): Promise<SourceView[]>;
export declare function nativeLocations(host: Host, spec: RuntimeSpec, force?: boolean): Promise<Map<string, string>>;
export declare function installedVersions(host: Host, spec: RuntimeSpec, force?: boolean): Promise<string[]>;
export declare function invalidateRuntime(host: Host, id: string): void;
export declare function canonicalVersion(host: Host, spec: RuntimeSpec, version: string): Promise<string>;
export declare function versionPath(host: Host, spec: RuntimeSpec, version: string): Promise<string>;
export declare function binaryPath(host: Host, spec: RuntimeSpec, version: string): Promise<string>;
export declare function versionOfSegment(host: Host, segment: string): string;
export declare function addSource(host: Host, runtimeId: string, source: SourceSpec): Promise<SourceSpec>;
export declare function removeSource(host: Host, runtimeId: string, sourceId: string): Promise<{
    runtimeId: string;
    sourceId: string;
    removed: boolean;
}>;
export declare function testSources(host: Host, runtimeId: string, sourceId?: string): Promise<SourceProbe[]>;
export {};
