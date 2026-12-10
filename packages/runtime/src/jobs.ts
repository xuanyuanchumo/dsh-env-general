/**
 * Small in-process job registry for long runtime operations.
 * The host `ctx.jobs` surface is owner/session oriented; runtime installs are
 * service-owned work, so they keep one stable id and a pollable projection here.
 * @module dsh-env-runtime/jobs
 */

import { randomUUID } from "node:crypto";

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
  error?: { code: string; message: string };
  startedAt: number;
  finishedAt?: number;
}

interface JobRecord extends RuntimeJobView {
  controller: AbortController;
  promise: Promise<unknown>;
}

/** Bounded registry: settled jobs stay visible for a while, then fall out. */
export class RuntimeJobs {
  private readonly records = new Map<string, JobRecord>();

  constructor(private readonly retain = 20) {}

  /** Start one job and return its id immediately. */
  start(
    kind: RuntimeJobView["kind"],
    label: string,
    runner: (context: RuntimeJobContext) => Promise<unknown>,
  ): string {
    const id = `${kind}-${randomUUID().slice(0, 8)}`;
    const controller = new AbortController();
    const record: JobRecord = {
      id,
      kind,
      label,
      status: "running",
      startedAt: Date.now(),
      controller,
      promise: Promise.resolve(),
    };
    record.promise = runner({
      signal: controller.signal,
      progress: (line) => {
        if (record.status === "running") record.progress = line;
      },
    }).then(
      (result) => {
        if (record.status !== "killed") {
          record.status = "completed";
          record.result = result;
        }
        record.finishedAt = Date.now();
        record.progress = undefined;
      },
      (error: unknown) => {
        if (record.status !== "killed") {
          record.status = "failed";
          const value = error as { code?: unknown; message?: unknown };
          record.error = {
            code: typeof value?.code === "string" ? value.code : "E_PROVIDER_FAILED",
            message: typeof value?.message === "string" ? value.message : String(error),
          };
        }
        record.finishedAt = Date.now();
        record.progress = undefined;
      },
    );
    this.records.set(id, record);
    this.trim();
    return id;
  }

  /** All visible jobs, newest first. */
  list(): RuntimeJobView[] {
    return [...this.records.values()]
      .sort((left, right) => right.startedAt - left.startedAt)
      .map((record) => this.view(record));
  }

  /** One job or `undefined`. */
  get(id: string): RuntimeJobView | undefined {
    const record = this.records.get(id);
    return record ? this.view(record) : undefined;
  }

  /** Wait for settlement or timeout, then project the job. */
  async wait(id: string, timeoutMs = 5_000): Promise<RuntimeJobView | undefined> {
    const record = this.records.get(id);
    if (!record) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        record.promise,
        new Promise((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          // A waiter must not keep the host process alive after the tool call.
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    return this.get(id);
  }

  /** Request cancellation; returns false for an unknown or settled job. */
  cancel(id: string, reason = "cancelled by user"): boolean {
    const record = this.records.get(id);
    if (!record || record.status !== "running") return false;
    record.status = "killed";
    record.progress = undefined;
    record.finishedAt = Date.now();
    record.error = undefined;
    record.result = reason;
    record.controller.abort(reason);
    return true;
  }

  /** Drop settled records beyond the retention bound. */
  private trim(): void {
    const settled = [...this.records.values()]
      .filter((record) => record.status !== "running")
      .sort((left, right) => (right.finishedAt ?? 0) - (left.finishedAt ?? 0));
    for (const record of settled.slice(this.retain)) this.records.delete(record.id);
  }

  private view(record: JobRecord): RuntimeJobView {
    return {
      id: record.id,
      kind: record.kind,
      label: record.label,
      status: record.status,
      progress: record.progress,
      result: record.result,
      error: record.error,
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
    };
  }
}
