/**
 * Small in-process job registry for long runtime operations.
 * The host `ctx.jobs` surface is owner/session oriented; runtime installs are
 * service-owned work, so they keep one stable id and a pollable projection here.
 * @module dsh-env-runtime/jobs
 */
/** Lifecycle of one background runtime job. */
export type RuntimeJobStatus = "running" | "completed" | "failed" | "killed";
/** Producer feedback for one running job. */
export interface RuntimeJobContext {
    progress(line: string): void;
    signal: AbortSignal;
}
/** Read-only projection returned to tools and the panel. */
export interface RuntimeJobView {
    id: string;
    kind: "install" | "remove";
    label: string;
    status: RuntimeJobStatus;
    progress?: string;
    result?: unknown;
    error?: {
        code: string;
        message: string;
    };
    startedAt: number;
    finishedAt?: number;
}
/** Bounded registry: settled jobs stay visible for a while, then fall out. */
export declare class RuntimeJobs {
    private readonly retain;
    private readonly records;
    constructor(retain?: number);
    /** Start one job and return its id immediately. */
    start(kind: RuntimeJobView["kind"], label: string, runner: (context: RuntimeJobContext) => Promise<unknown>): string;
    /** All visible jobs, newest first. */
    list(): RuntimeJobView[];
    /** One job or `undefined`. */
    get(id: string): RuntimeJobView | undefined;
    /** Wait for settlement or timeout, then project the job. */
    wait(id: string, timeoutMs?: number): Promise<RuntimeJobView | undefined>;
    /** Request cancellation; returns false for an unknown or settled job. */
    cancel(id: string, reason?: string): boolean;
    /** Drop settled records beyond the retention bound. */
    private trim;
    private view;
}
