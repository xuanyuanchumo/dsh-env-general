/**
 * Result of one long-poll wait. `cursor` is the revision the caller should
 * send on the next request. `reset` means the caller's cursor is ahead of this
 * process (the host restarted), so the panel must re-read its models.
 */
export interface ChangeWaitResult {
    revision: number;
    changed: boolean;
    reset: boolean;
    /** The wait window elapsed with no change; the caller should poll again. */
    timeout: boolean;
    /** The feed was closed while the caller was waiting. */
    closed: boolean;
}
export interface ChangeWaiter {
    settled: boolean;
    timer: ReturnType<typeof setTimeout>;
    signal?: AbortSignal;
    onAbort?: () => void;
    finish: (result: ChangeWaitResult) => void;
}
export interface ChangeWaitContext {
    isClosed(): boolean;
    currentRevision(): number;
    settle(waiter: ChangeWaiter, result: ChangeWaitResult): void;
    waiters: Set<ChangeWaiter>;
    ensureTimer(): void;
    pollNow(): Promise<void>;
}
export declare function waitForChange(context: ChangeWaitContext, cursor: number, timeoutMs: number, signal?: AbortSignal): Promise<ChangeWaitResult>;
