/**
 * Bounded, redacted runtime diagnostics for dsh-env-general.
 *
 * Two append-only streams complement the state journal:
 * - `logs/plugin-YYYY-MM-DD.ndjson`: operator-facing plugin diagnostic events.
 * - `audit/failures-YYYY-MM.ndjson`: rejected/failed operations with stable
 *   codes and trace ids, never variable values.
 *
 * Memory and disk queues are bounded. Write failures are reported through a
 * small error ring and retried with backoff; they never throw into business
 * calls. `dispose()` clears retry timers and awaits only the in-flight append
 * so plugin teardown stays fast.
 * @module dsh-env-core/diagnostics
 */
/** Minimal append-only file surface used by the diagnostic subsystem. */
export interface DiagnosticsFileSink {
    append(name: string, text: string, options?: {
        durable?: boolean;
    }): Promise<void>;
    list(prefix: string): Promise<string[]>;
    delete(name: string): Promise<void>;
}
/**
 * File-backed sink rooted at the plugin data directory. Paths are constant
 * internal names validated segment-by-segment; new files are created 0600
 * (0700 parent directory) and `durable` adds an fsync for journal-grade disks.
 */
export declare class FileDiagnosticSink implements DiagnosticsFileSink {
    private readonly root;
    constructor(root: string);
    private resolve;
    append(name: string, text: string, options?: {
        durable?: boolean;
    }): Promise<void>;
    list(prefix: string): Promise<string[]>;
    delete(name: string): Promise<void>;
}
/** Diagnostic severity. */
export type DiagnosticLevel = "info" | "warn" | "error";
/** One operational diagnostic event. */
export interface DiagnosticEntry {
    ts: string;
    level: DiagnosticLevel;
    event: string;
    source?: string;
    op?: string;
    traceId?: string;
    code?: string;
    scope?: string;
    keys?: string[];
    message?: string;
}
/** One append-only failure/rejection audit record. */
export interface FailureAuditRecord {
    ts: string;
    traceId: string;
    source: string;
    op: string;
    code: string;
    message: string;
    scope?: string;
    keys?: string[];
}
/** Input accepted by {@link CoreDiagnostics.recordFailure}. */
export interface FailureAuditInput {
    traceId?: string;
    source?: string;
    op: string;
    code?: string;
    message?: string;
    scope?: string;
    keys?: readonly string[];
    level?: DiagnosticLevel;
}
/** Input accepted by {@link CoreDiagnostics.record}. */
export interface DiagnosticInput {
    level?: DiagnosticLevel;
    event: string;
    source?: string;
    op?: string;
    traceId?: string;
    code?: string;
    scope?: string;
    keys?: readonly string[];
    message?: string;
}
/** Options for {@link CoreDiagnostics}. */
export interface DiagnosticsOptions {
    now?: () => Date;
    getSink?: () => DiagnosticsFileSink | undefined;
    durable?: boolean;
    onEntry?: (entry: DiagnosticEntry) => void;
}
/** Compact public health projection of the diagnostic subsystem. */
export interface DiagnosticsSummary {
    recentFailures: number;
    lastFailure?: FailureAuditRecord;
    dropped: number;
    logPersistence: {
        available: boolean;
        errors: number;
        lastError?: string;
        recentErrors: string[];
    };
    failureAudit: {
        available: boolean;
        errors: number;
        lastError?: string;
        recentErrors: string[];
    };
}
/** Generate a short, log-safe trace id. */
export declare function createTraceId(): string;
/** Return a valid supplied trace id or a fresh one. */
export declare function normalizeTraceId(value?: unknown): string;
/** True for a syntactically valid trace id. */
export declare function isTraceId(value: unknown): value is string;
/**
 * Normalize free text for logs: collapse control characters and newlines,
 * mask common credential shapes, and enforce a hard character bound.
 */
export declare function sanitizeDiagnosticText(value: unknown, max?: number): string;
/**
 * In-memory rings plus bounded asynchronous append queues for logs and failure
 * audit. Storage is injected through `getBlobs()` because the engine may
 * switch from the file store to a host KV backend during initialization.
 */
export declare class CoreDiagnostics {
    private readonly options;
    private readonly logs;
    private readonly failures;
    private readonly logErrors;
    private readonly failureErrors;
    private queue;
    private writeChain;
    private retryTimer?;
    private retryAttempt;
    private disposed;
    private dropped;
    private readonly now;
    private readonly getSink?;
    constructor(options?: DiagnosticsOptions);
    private timestamp;
    private dayName;
    private monthName;
    private clearRetry;
    private scheduleWrite;
    private enqueue;
    /** Record one diagnostic event in memory and schedule a bounded append. */
    record(input: DiagnosticInput): DiagnosticEntry;
    /**
     * Record one failed/rejected operation. Values are never accepted here:
     * callers pass only metadata, stable code, sanitized message and keys.
     */
    recordFailure(input: FailureAuditInput): FailureAuditRecord;
    /** Recent in-memory diagnostic entries, oldest first. */
    recentLogs(limit?: number): DiagnosticEntry[];
    /** Recent in-memory failure audit records, oldest first. */
    recentFailures(limit?: number): FailureAuditRecord[];
    /** Compact health projection for `/health` and diagnostics tools. */
    summary(): DiagnosticsSummary;
    private pushError;
    private scheduleRetry;
    /**
     * Flush one bounded batch. Unexpected sink failures (for example a sink
     * getter that throws) are contained so the write chain never rejects.
     */
    private flushQueue;
    /** Flush at most one bounded batch, requeueing failed lines for retry. */
    private flushQueueStep;
    /** Wait for the current append chain; useful for tests and orderly shutdown. */
    flush(): Promise<void>;
    /** Keep the newest daily log files and delete older ones (best effort). */
    pruneLogs(keep?: number): Promise<void>;
    /** Keep the newest monthly failure audit files and delete older ones (best effort). */
    pruneFailures(keep?: number): Promise<void>;
    /**
     * Stop accepting new writes, cancel retry timers, and wait for an in-flight
     * append without blocking host teardown on optional diagnostic I/O.
     */
    dispose(): Promise<void>;
}
