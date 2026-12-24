import { Service, type Context } from "@deepseek-ai/cordis";
import { type EnvService } from "dsh-env-core";
import { SourceIndexStore } from "./source-index.js";
import { RuntimeJobs } from "./jobs.js";
import { type Config, type RuntimeConfig } from "./config.js";
import type { RuntimeDoc, RuntimeSpec } from "./types.js";
export declare abstract class RuntimeServiceBase extends Service {
    readonly config: Config;
    readonly specs: RuntimeSpec[];
    doc: RuntimeDoc;
    /** Canonical configuration seen at load or last successful save. */
    configBaseline?: RuntimeConfig;
    readonly docPath: string;
    readonly loaded: Promise<void>;
    private readonly locks;
    readonly adapterCache: Map<string, Promise<"fnm" | "gvm" | "native" | "nvm" | "pyenv" | "pyenv-win" | "rustup" | "sdkman" | "volta">>;
    readonly rootCache: Map<string, Promise<string>>;
    readonly installedCache: Map<string, {
        at: number;
        versions: string[];
    }>;
    readonly locationCache: Map<string, {
        at: number;
        locations: Map<string, string>;
    }>;
    readonly versionPathCache: Map<string, string>;
    readonly sourceIndex: SourceIndexStore;
    readonly jobs: RuntimeJobs;
    persistenceFailure?: string;
    saveRetryTimer?: ReturnType<typeof setTimeout>;
    saveRetryAttempts: number;
    /** Incremented by explicit conflict actions to invalidate queued/in-flight retries. */
    saveRetryEpoch: number;
    jobsRefreshAt: number;
    jobsRefresh?: Promise<void>;
    /** True after the plugin fiber unloaded; blocks timers and late document writes. */
    disposed: boolean;
    /**
     * Cordis context exposed to package-internal domain modules only (never package API).
     */
    get pluginContext(): Context;
    /**
     * Effective data directory. Public so the panel can watch `runtime.json`
     * even when `config.dataDir` is left to the service default.
     */
    get dataDir(): string;
    constructor(ctx: Context, config: Config);
    protected abstract loadDoc(): Promise<void>;
    abstract saveDoc(): Promise<void>;
    /**
     * Release plugin-owned work when the cordis fiber unloads or hot-reloads:
     * cancel the persistence retry timer, interrupt running background jobs and
     * refuse further document writes so a stale service instance cannot overwrite
     * the next instance's runtime.json. Synchronous and idempotent.
     */
    dispose(): void;
    /**
     * Drop read-side caches so a hot-reloaded or unloaded instance stops holding
     * adapter probes, install directories, source indexes and health records.
     * The lock queue is intentionally left alone: it self-cleans once its
     * in-flight promise settles.
     */
    private clearCaches;
    /** Serialize mutations sharing one runtime/version key; settled slots self-clean. */
    lock<T>(key: string, task: () => Promise<T>): Promise<T>;
    core(): EnvService;
    exists(path: string): Promise<boolean>;
    emit(name: string, payload: unknown): void;
}
