import { Service, type Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { type ApplyResult } from "dsh-env-core";
import { type RuntimeJobView } from "./jobs.js";
import type { AdapterId, InstallResult, RuntimeSpec, RuntimeView, SourceProbe, SourceSpec, VersionInfo } from "./types.js";
/** Plugin configuration. */
export interface Config {
    runtimes: RuntimeSpec[];
    defaultMirror: "official" | "custom";
    offline: boolean;
    dataDir?: string;
    downloadTimeoutMs: number;
    indexTimeoutMs: number;
}
/** Schemastery schema of {@link Config}. */
export declare const Config: Schema<Config>;
/** Runtime version manager exposed as `ctx.envRuntime`. */
export declare class EnvRuntimeService extends Service {
    readonly config: Config;
    private doc;
    private readonly docPath;
    private readonly loaded;
    private readonly locks;
    private readonly adapterCache;
    private readonly rootCache;
    private readonly jobs;
    constructor(ctx: Context, config: Config);
    private loadDoc;
    private saveDoc;
    private runCommand;
    private preferredAdapter;
    /** Concrete adapter for one runtime, resolving `auto` by probing the host. */
    adapter(spec: RuntimeSpec): Promise<AdapterId>;
    /** Root that holds installed versions for the resolved adapter. */
    root(spec: RuntimeSpec): Promise<string>;
    /** Configured runtime families. */
    list(): Promise<RuntimeView[]>;
    private allSpecs;
    private isSelected;
    /** Runtime ids currently chosen by the user; undefined selection means all. */
    chosen(): Promise<string[]>;
    /**
     * Replace the user-selected runtime set. Selection only changes what the panel
     * treats as managed; it never installs a missing version.
     */
    select(ids: string[]): Promise<RuntimeView[]>;
    /** Resolve one runtime spec. */
    spec(id: string): RuntimeSpec;
    /** Add or replace a user-defined runtime family without editing plugin code. */
    addRuntime(spec: RuntimeSpec): Promise<RuntimeView>;
    private sourcesFor;
    /** Configured plus user-added sources of one runtime. */
    sources(runtimeId: string): Promise<SourceSpec[]>;
    /** Installed versions found through the resolved adapter. */
    installedVersions(spec: RuntimeSpec): Promise<string[]>;
    /** Canonical installed id for a requested version. */
    private canonicalVersion;
    /** Version directory of one installed runtime. */
    versionPath(spec: RuntimeSpec, version: string): Promise<string>;
    /** Executable path of one installed version. */
    binaryPath(spec: RuntimeSpec, version: string): Promise<string>;
    /** Active version recorded in a scope ledger, if any. */
    active(spec: RuntimeSpec): Promise<string | undefined>;
    /** Merge installed versions with remote index rows. */
    versions(id: string, options?: {
        prerelease?: boolean;
    }): Promise<{
        versions: VersionInfo[];
        warning?: string;
    }>;
    private lock;
    /** Install one version through its adapter. */
    install(id: string, version: string, sourceId?: string, signal?: AbortSignal, onProgress?: (line: string) => void): Promise<InstallResult>;
    /** Start an install in the background and return a pollable job id. */
    installBackground(id: string, version: string, sourceId?: string): string;
    /** Background jobs, newest first. */
    jobList(): RuntimeJobView[];
    /** One background job projection. */
    jobGet(id: string): RuntimeJobView | undefined;
    /** Cancel one background job. */
    jobCancel(id: string, reason?: string): boolean;
    /** Remove one installed version. */
    remove(id: string, version: string): Promise<void>;
    /** Point a scope at one installed version. */
    use(id: string, version: string, scope: string, options?: {
        force?: boolean;
    }): Promise<ApplyResult>;
    /** Detect the version that a binary reports. */
    detect(id: string): Promise<{
        version: string;
        path: string;
        raw: string;
    } | undefined>;
    /** Current version of a scope: ledger first, then the env key. */
    current(id: string, scope: string): Promise<string | undefined>;
    /** Pin one runtime to an installed version; pass null to unlock. */
    lockVersion(id: string, version: string | null): Promise<{
        runtimeId: string;
        locked?: string;
    }>;
    /** Current locks of every runtime. */
    listLocks(): Promise<Record<string, string>>;
    /** Add a custom source and persist it. */
    addSource(runtimeId: string, source: SourceSpec): Promise<SourceSpec>;
    /** Probe every source of one runtime. */
    testSources(runtimeId: string, sourceId?: string): Promise<SourceProbe[]>;
    private core;
    private exists;
    private emit;
}
