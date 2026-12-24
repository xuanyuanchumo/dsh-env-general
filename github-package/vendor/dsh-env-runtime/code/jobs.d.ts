/**
 * Small in-process job registry for long runtime operations.
 * The host `ctx.jobs` surface is owner/session oriented; runtime installs are
 * service-owned work, so they keep one stable id and a pollable projection here.
 * @module dsh-env-runtime/jobs
 */
import { isProcessAlive } from "./file-lock.js";
/** Lifecycle of one background runtime job. */
export type RuntimeJobStatus = "running" | "completed" | "failed" | "killed" | "interrupted";
/** Producer feedback for one running job. */
export interface RuntimeJobContext {
    progress(line: string): void;
    signal: AbortSignal;
}
/** Original request of a background install, kept so it can be retried. */
export interface RuntimeJobRequest {
    runtimeId: string;
    version: string;
    sourceId?: string;
}
/** Read-only projection returned to tools and the panel. */
export interface RuntimeJobView {
    id: string;
    kind: "install" | "remove";
    label: string;
    status: RuntimeJobStatus;
    progress?: string;
    /** Bounded, sanitized tail of recent progress lines for failure triage. */
    logTail?: string[];
    result?: unknown;
    error?: {
        code: string;
        message: string;
    };
    startedAt: number;
    finishedAt?: number;
    /** Process that owns a still-running job; absent on records from older builds. */
    ownerPid?: number;
    /** Present on install jobs started by this build; enables retry. */
    request?: RuntimeJobRequest;
}
/** Sink for a durable job projection; failures must not break the job itself. */
export interface RuntimeJobPersistence {
    save(views: readonly RuntimeJobView[]): void;
}
/** Bounded registry: settled jobs stay visible for a while, then fall out. */
export declare class RuntimeJobs {
    private readonly retain;
    private readonly persistence?;
    private readonly onFailure?;
    private readonly records;
    private seq;
    constructor(retain?: number, persistence?: RuntimeJobPersistence | undefined, onFailure?: ((view: RuntimeJobView) => void) | undefined);
    /**
     * Repopulate from a previous process. A job still marked `running` is only
     * interrupted when its owner is gone; a live foreign owner keeps it running
     * (another host sharing this dataDir may still be installing), but it is not
     * cancellable from here. The caller persists the corrected projection once.
     */
    restore(views: readonly RuntimeJobView[], options?: {
        isAlive?: (pid: number) => boolean;
    }): void;
    /** Start one job and return its id immediately. */
    start(kind: RuntimeJobView["kind"], label: string, runner: (context: RuntimeJobContext) => Promise<unknown>, request?: RuntimeJobRequest): string;
    /** All visible jobs, newest first. */
    list(): RuntimeJobView[];
    /**
     * Adopt jobs started by another process and refresh already-known foreign
     * jobs from the disk projection. Records owned by this process stay
     * authoritative: disk never rewinds them. A foreign job whose owner is gone
     * is shown as interrupted instead of running forever.
     */
    syncExternal(views: readonly RuntimeJobView[], isAlive?: typeof isProcessAlive): boolean;
    /** One job or `undefined`. */
    get(id: string): RuntimeJobView | undefined;
    /** Wait for settlement or timeout, then project the job. */
    wait(id: string, timeoutMs?: number): Promise<RuntimeJobView | undefined>;
    /** Request cancellation; false for unknown, settled or foreign-owned jobs. */
    cancel(id: string, reason?: string): boolean;
    /**
     * Abort every running job owned by this process when the plugin unloads or
     * hot-reloads. Interrupted jobs keep their `interrupted`/E_JOB_INTERRUPTED
     * projection when the runner settles late and are not reported as failures.
     * Persistence is intentionally not notified: the parent service stops writing
     * on dispose. Returns the number of jobs interrupted.
     */
    shutdown(reason?: string): number;
    /** Drop settled records beyond the retention bound. */
    private trim;
    /** Persist the current projection; a storage failure never fails the job. */
    private notify;
    private notifyFailure;
    private view;
}
