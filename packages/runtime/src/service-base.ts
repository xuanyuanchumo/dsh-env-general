// R43: lifecycle, state and host facade shared by the runtime service.
// Domain behavior lives in service-*.ts; service.ts wires public delegation.
import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Service, type Context } from "@deepseek-ai/cordis";
import { EnvError, ErrorCode, defaultDataDir, liveConfig, type EnvService } from "dsh-env-core";
import { SourceIndexStore } from "./source-index.js";
import { RuntimeJobs } from "./jobs.js";
import { type Config, type RuntimeConfig, defaultRuntimes } from "./config.js";
import type { AdapterId, RuntimeDoc, RuntimeSpec } from "./types.js";

export abstract class RuntimeServiceBase extends Service {
  readonly config: Config;
  readonly specs: RuntimeSpec[];
  doc: RuntimeDoc = { version: 1, sources: {}, locks: {} };
  /** Canonical configuration seen at load or last successful save. */
  configBaseline?: RuntimeConfig;
  readonly docPath: string;
  readonly loaded: Promise<void>;
  private readonly locks = new Map<string, Promise<unknown>>();
  readonly adapterCache = new Map<string, Promise<AdapterId>>();
  readonly rootCache = new Map<string, Promise<string>>();
  readonly installedCache = new Map<string, { at: number; versions: string[] }>();
  readonly locationCache = new Map<string, { at: number; locations: Map<string, string> }>();
  readonly versionPathCache = new Map<string, string>();
  readonly sourceIndex: SourceIndexStore;
  readonly jobs: RuntimeJobs;
  persistenceFailure?: string;
  saveRetryTimer?: ReturnType<typeof setTimeout>;
  saveRetryAttempts = 0;
  /** Incremented by explicit conflict actions to invalidate queued/in-flight retries. */
  saveRetryEpoch = 0;
  jobsRefreshAt = 0;
  jobsRefresh?: Promise<void>;
  /** True after the plugin fiber unloaded; blocks timers and late document writes. */
  disposed = false;

  /**
   * Cordis context exposed to package-internal domain modules only (never package API).
   */
  get pluginContext(): Context {
    return this.ctx;
  }

  /**
   * Effective data directory. Public so the panel can watch `runtime.json`
   * even when `config.dataDir` is left to the service default.
   */
  get dataDir(): string {
    return dirname(this.docPath);
  }

  constructor(ctx: Context, config: Config) {
    super(ctx, "envRuntime");
    this.config = liveConfig(config);
    this.specs =
      this.config.runtimes.length > 0 ? this.config.runtimes : defaultRuntimes(this.config.dataDir);
    this.docPath = join(this.config.dataDir ?? defaultDataDir(), "runtime.json");
    this.sourceIndex = new SourceIndexStore({
      config: this.config,
      document: () => this.doc,
      lock: (key, task) => this.lock(key, task),
      saveDocument: () => this.saveDoc(),
    });
    this.jobs = new RuntimeJobs(
      20,
      {
        // Persist a projection on every transition. Wait for the document to
        // load first, otherwise an early job would save the empty defaults over
        // the real runtime.json. A failed save stays advisory and never turns a
        // completed install into a failure.
        save: (views) => {
          void this.loaded
            .then(() => {
              this.doc.jobs = [...views];
              return this.saveDoc();
            })
            .catch(() => undefined);
        },
      },
      // Background failures bypass the tool wrapper; record a values-free
      // failure audit entry when the core diagnostics surface is available.
      (view) => {
        try {
          const host = this.ctx as unknown as {
            envCore?: EnvService;
            get?: (name: string) => unknown;
          };
          const core = (host.envCore ?? host.get?.("envCore")) as EnvService | undefined;
          const keys = [view.request?.runtimeId, view.request?.version].filter(
            (value): value is string => typeof value === "string" && value.length > 0,
          );
          core?.recordFailure?.({
            source: "runtime-job",
            op: `job:${view.kind}`,
            code: view.error?.code ?? "E_PROVIDER_FAILED",
            message: view.error?.message ?? `background job ${view.id} failed`,
            ...(keys.length > 0 ? { keys } : {}),
          });
        } catch {
          // Failure telemetry must never affect job settlement or persistence.
        }
      },
    );
    this.loaded = this.loadDoc();
    // A corrupt runtime.json rejects `loaded`; attach a no-op handler so the
    // rejection never surfaces as unhandledRejection before the first caller
    // awaits it. Awaiters still observe the original SyntaxError.
    void this.loaded.catch(() => undefined);
  }

  protected abstract loadDoc(): Promise<void>;
  abstract saveDoc(): Promise<void>;

  /**
   * Release plugin-owned work when the cordis fiber unloads or hot-reloads:
   * cancel the persistence retry timer, interrupt running background jobs and
   * refuse further document writes so a stale service instance cannot overwrite
   * the next instance's runtime.json. Synchronous and idempotent.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    // Equivalent to persistence.cancelSaveRetry without depending on subclass wiring.
    this.saveRetryEpoch += 1;
    if (this.saveRetryTimer) {
      clearTimeout(this.saveRetryTimer);
      this.saveRetryTimer = undefined;
    }
    this.jobs.shutdown("plugin unloaded");
    this.clearCaches();
  }

  /**
   * Drop read-side caches so a hot-reloaded or unloaded instance stops holding
   * adapter probes, install directories, source indexes and health records.
   * The lock queue is intentionally left alone: it self-cleans once its
   * in-flight promise settles.
   */
  private clearCaches(): void {
    this.adapterCache.clear();
    this.rootCache.clear();
    this.installedCache.clear();
    this.locationCache.clear();
    this.versionPathCache.clear();
    this.sourceIndex.clear();
  }

  /** Serialize mutations sharing one runtime/version key; settled slots self-clean. */
  lock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    const settled: Promise<unknown> = next
      .catch(() => undefined)
      .finally(() => {
        // Drop the slot once the last queued task settles so a closed runtime id
        // or version key cannot keep the map growing for the host's lifetime.
        if (this.locks.get(key) === settled) this.locks.delete(key);
      });
    this.locks.set(key, settled);
    return next;
  }

  core(): EnvService {
    const core = (this.ctx as unknown as { envCore?: EnvService }).envCore;
    if (!core) throw new EnvError(ErrorCode.stateInconsistent, "envCore service is not available");
    return core;
  }

  async exists(path: string): Promise<boolean> {
    try {
      await stat(path);
      return true;
    } catch {
      return false;
    }
  }

  emit(name: string, payload: unknown): void {
    try {
      (this.ctx as unknown as { emit?: (name: string, payload: unknown) => void }).emit?.(
        name,
        payload,
      );
    } catch {
      // Events are advisory.
    }
  }
}
