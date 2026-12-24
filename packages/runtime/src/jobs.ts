/**
 * Small in-process job registry for long runtime operations.
 * The host `ctx.jobs` surface is owner/session oriented; runtime installs are
 * service-owned work, so they keep one stable id and a pollable projection here.
 * @module dsh-env-runtime/jobs
 */

import { randomUUID } from "node:crypto";
import { sanitizeDiagnosticText } from "dsh-env-core";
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
  error?: { code: string; message: string };
  startedAt: number;
  finishedAt?: number;
  /** Process that owns a still-running job; absent on records from older builds. */
  ownerPid?: number;
  /** Present on install jobs started by this build; enables retry. */
  request?: RuntimeJobRequest;
}

interface JobRecord extends RuntimeJobView {
  controller: AbortController;
  promise: Promise<unknown>;
  /** Monotonic insertion order; breaks same-millisecond ties in retention. */
  seq: number;
  /** False for a running job restored from another live host: not cancellable here. */
  owned: boolean;
}

/** Sink for a durable job projection; failures must not break the job itself. */
export interface RuntimeJobPersistence {
  save(views: readonly RuntimeJobView[]): void;
}

const JOB_STATUSES = new Set<string>(["running", "completed", "failed", "killed", "interrupted"]);
const MAX_LOG_TAIL = 24;
const MAX_LOG_LINE = 300;

function appendJobLog(record: { logTail?: string[] }, line: string): void {
  const clean = sanitizeDiagnosticText(line, MAX_LOG_LINE);
  if (!clean) return;
  const next = [...(record.logTail ?? []), clean];
  if (next.length > MAX_LOG_TAIL) next.splice(0, next.length - MAX_LOG_TAIL);
  record.logTail = next;
}

function validLogTail(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const line of value) {
    if (typeof line !== "string") continue;
    const clean = sanitizeDiagnosticText(line, MAX_LOG_LINE);
    if (clean) out.push(clean);
  }
  const tail = out.slice(-MAX_LOG_TAIL);
  return tail.length > 0 ? tail : undefined;
}

/** Keep only a well-formed retry request; older or hand-edited records lose it. */
function validRequest(value: unknown): RuntimeJobRequest | undefined {
  const request = value as { runtimeId?: unknown; version?: unknown; sourceId?: unknown };
  if (typeof request?.runtimeId !== "string" || typeof request?.version !== "string") {
    return undefined;
  }
  return {
    runtimeId: request.runtimeId,
    version: request.version,
    sourceId: typeof request.sourceId === "string" ? request.sourceId : undefined,
  };
}

/** Bounded registry: settled jobs stay visible for a while, then fall out. */
export class RuntimeJobs {
  private readonly records = new Map<string, JobRecord>();
  private seq = 0;

  constructor(
    private readonly retain = 20,
    private readonly persistence?: RuntimeJobPersistence,
    private readonly onFailure?: (view: RuntimeJobView) => void,
  ) {}

  /**
   * Repopulate from a previous process. A job still marked `running` is only
   * interrupted when its owner is gone; a live foreign owner keeps it running
   * (another host sharing this dataDir may still be installing), but it is not
   * cancellable from here. The caller persists the corrected projection once.
   */
  restore(
    views: readonly RuntimeJobView[],
    options: { isAlive?: (pid: number) => boolean } = {},
  ): void {
    const isAlive = options.isAlive ?? isProcessAlive;
    for (const view of views) {
      if (!view || typeof view.id !== "string" || typeof view.label !== "string") continue;
      if (view.kind !== "install" && view.kind !== "remove") continue;
      if (typeof view.startedAt !== "number") continue;
      if (!JOB_STATUSES.has(view.status)) continue;
      if (this.records.has(view.id)) continue;
      const foreignRunning =
        view.status === "running" &&
        view.ownerPid !== undefined &&
        view.ownerPid !== process.pid &&
        isAlive(view.ownerPid);
      const interrupted = view.status === "running" && !foreignRunning;
      this.records.set(view.id, {
        id: view.id,
        kind: view.kind,
        label: view.label,
        status: interrupted ? "interrupted" : view.status,
        progress: undefined,
        logTail: validLogTail(view.logTail),
        result: interrupted ? undefined : view.result,
        error: interrupted
          ? { code: "E_JOB_INTERRUPTED", message: "host restarted before the job finished" }
          : view.error,
        startedAt: view.startedAt,
        finishedAt: interrupted ? Date.now() : view.finishedAt,
        ownerPid: view.ownerPid,
        request: validRequest(view.request),
        controller: new AbortController(),
        promise: Promise.resolve(),
        seq: ++this.seq,
        owned: false,
      });
    }
    this.trim();
  }

  /** Start one job and return its id immediately. */
  start(
    kind: RuntimeJobView["kind"],
    label: string,
    runner: (context: RuntimeJobContext) => Promise<unknown>,
    request?: RuntimeJobRequest,
  ): string {
    const id = `${kind}-${randomUUID().slice(0, 8)}`;
    const controller = new AbortController();
    const record: JobRecord = {
      id,
      kind,
      label,
      status: "running",
      startedAt: Date.now(),
      ownerPid: process.pid,
      request: validRequest(request),
      controller,
      promise: Promise.resolve(),
      seq: ++this.seq,
      owned: true,
    };
    record.promise = runner({
      signal: controller.signal,
      progress: (line) => {
        if (record.status === "running") {
          record.progress = line;
          appendJobLog(record, line);
        }
      },
    }).then(
      (result) => {
        if (record.status === "running") {
          record.status = "completed";
          record.result = result;
        }
        record.finishedAt = Date.now();
        record.progress = undefined;
        this.trim();
        this.notify();
      },
      (error: unknown) => {
        if (record.status === "running") {
          record.status = "failed";
          const value = error as { code?: unknown; message?: unknown };
          record.error = {
            code: typeof value?.code === "string" ? value.code : "E_PROVIDER_FAILED",
            message: typeof value?.message === "string" ? value.message : String(error),
          };
          appendJobLog(record, `${record.error.code}: ${record.error.message}`);
        }
        record.finishedAt = Date.now();
        record.progress = undefined;
        this.trim();
        this.notify();
        this.notifyFailure(record);
      },
    );
    this.records.set(id, record);
    this.trim();
    this.notify();
    return id;
  }

  /** All visible jobs, newest first. */
  list(): RuntimeJobView[] {
    return [...this.records.values()]
      .sort((left, right) => right.startedAt - left.startedAt || right.seq - left.seq)
      .map((record) => this.view(record));
  }

  /**
   * Adopt jobs started by another process and refresh already-known foreign
   * jobs from the disk projection. Records owned by this process stay
   * authoritative: disk never rewinds them. A foreign job whose owner is gone
   * is shown as interrupted instead of running forever.
   */
  syncExternal(views: readonly RuntimeJobView[], isAlive = isProcessAlive): boolean {
    let changed = false;
    for (const source of views) {
      if (
        !source ||
        typeof source.id !== "string" ||
        typeof source.startedAt !== "number" ||
        !JOB_STATUSES.has(source.status)
      ) {
        continue;
      }
      const record = this.records.get(source.id);
      if (record?.owned) continue;
      const status =
        source.status === "running" && (source.ownerPid === undefined || !isAlive(source.ownerPid))
          ? "interrupted"
          : source.status;
      if (!record) {
        const external: JobRecord = {
          ...source,
          status,
          logTail: validLogTail(source.logTail),
          request: validRequest(source.request),
          controller: new AbortController(),
          promise: Promise.resolve(),
          seq: ++this.seq,
          owned: false,
        };
        if (status === "interrupted" && !external.error) {
          external.error = {
            code: "E_JOB_INTERRUPTED",
            message: "owner process is gone before the job finished",
          };
        }
        this.records.set(source.id, external);
        changed = true;
        continue;
      }
      if (
        record.status === status &&
        record.progress === source.progress &&
        JSON.stringify(record.logTail) === JSON.stringify(validLogTail(source.logTail)) &&
        record.finishedAt === source.finishedAt &&
        JSON.stringify(record.result) === JSON.stringify(source.result) &&
        JSON.stringify(record.error) === JSON.stringify(source.error)
      ) {
        continue;
      }
      record.status = status;
      record.progress = source.progress;
      record.logTail = validLogTail(source.logTail);
      record.result = source.result;
      record.error =
        status === "interrupted" && !source.error
          ? { code: "E_JOB_INTERRUPTED", message: "owner process is gone before the job finished" }
          : source.error;
      record.finishedAt = source.finishedAt;
      changed = true;
    }
    if (changed) this.trim();
    return changed;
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

  /** Request cancellation; false for unknown, settled or foreign-owned jobs. */
  cancel(id: string, reason = "cancelled by user"): boolean {
    const record = this.records.get(id);
    if (!record || record.status !== "running" || !record.owned) return false;
    record.status = "killed";
    record.progress = undefined;
    appendJobLog(record, `cancelled: ${reason}`);
    record.finishedAt = Date.now();
    record.error = undefined;
    record.result = reason;
    record.controller.abort(reason);
    this.trim();
    this.notify();
    return true;
  }

  /**
   * Abort every running job owned by this process when the plugin unloads or
   * hot-reloads. Interrupted jobs keep their `interrupted`/E_JOB_INTERRUPTED
   * projection when the runner settles late and are not reported as failures.
   * Persistence is intentionally not notified: the parent service stops writing
   * on dispose. Returns the number of jobs interrupted.
   */
  shutdown(reason = "plugin unloaded"): number {
    let count = 0;
    for (const record of this.records.values()) {
      if (record.status !== "running" || !record.owned) continue;
      record.status = "interrupted";
      record.progress = undefined;
      record.finishedAt = Date.now();
      record.error = { code: "E_JOB_INTERRUPTED", message: reason };
      appendJobLog(record, `interrupted: ${reason}`);
      record.controller.abort(reason);
      count += 1;
    }
    return count;
  }

  /** Drop settled records beyond the retention bound. */
  private trim(): void {
    const settled = [...this.records.values()]
      .filter((record) => record.status !== "running")
      .sort(
        (left, right) => (right.finishedAt ?? 0) - (left.finishedAt ?? 0) || right.seq - left.seq,
      );
    for (const record of settled.slice(this.retain)) this.records.delete(record.id);
  }

  /** Persist the current projection; a storage failure never fails the job. */
  private notify(): void {
    if (!this.persistence) return;
    try {
      this.persistence.save(this.list());
    } catch {
      // Job history is advisory; the in-memory projection stays authoritative.
    }
  }

  private notifyFailure(record: JobRecord): void {
    if (!this.onFailure || record.status !== "failed") return;
    try {
      this.onFailure(this.view(record));
    } catch {
      // Failure telemetry is advisory; the persisted job view stays authoritative.
    }
  }

  private view(record: JobRecord): RuntimeJobView {
    return {
      id: record.id,
      kind: record.kind,
      label: record.label,
      status: record.status,
      progress: record.progress,
      logTail: record.logTail ? [...record.logTail] : undefined,
      result: record.result,
      error: record.error,
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
      ownerPid: record.ownerPid,
      request: record.request,
    };
  }
}
