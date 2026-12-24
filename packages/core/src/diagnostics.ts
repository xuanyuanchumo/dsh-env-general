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

import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

/** Minimal append-only file surface used by the diagnostic subsystem. */
export interface DiagnosticsFileSink {
  append(name: string, text: string, options?: { durable?: boolean }): Promise<void>;
  list(prefix: string): Promise<string[]>;
  delete(name: string): Promise<void>;
}

/**
 * File-backed sink rooted at the plugin data directory. Paths are constant
 * internal names validated segment-by-segment; new files are created 0600
 * (0700 parent directory) and `durable` adds an fsync for journal-grade disks.
 */
export class FileDiagnosticSink implements DiagnosticsFileSink {
  constructor(private readonly root: string) {}

  private resolve(name: string): string {
    const parts = name.split("/");
    if (
      parts.length === 0 ||
      parts.some(
        (part) =>
          part.length === 0 || part === "." || part === ".." || !/^[A-Za-z0-9._-]+$/u.test(part),
      )
    ) {
      throw new Error("invalid diagnostic path");
    }
    return join(this.root, ...parts);
  }

  async append(name: string, text: string, options: { durable?: boolean } = {}): Promise<void> {
    const file = this.resolve(name);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const handle = await open(file, "a", 0o600);
    try {
      await handle.writeFile(text, "utf8");
      if (options.durable === true) await handle.sync();
    } finally {
      await handle.close();
    }
  }

  async list(prefix: string): Promise<string[]> {
    const clean = prefix.replace(/\/+$/u, "");
    const dir = this.resolve(clean);
    try {
      const names = await readdir(dir);
      return names
        .filter((name) => /^[A-Za-z0-9._-]+$/u.test(name))
        .map((name) => `${clean}/${name}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async delete(name: string): Promise<void> {
    await unlink(this.resolve(name));
  }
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

const MAX_LOGS = 200;
const MAX_FAILURES = 50;
const MAX_QUEUE = 200;
const MAX_ERRORS = 10;
const MAX_KEYS = 20;
const MAX_KEEP_LOG_FILES = 7;
const MAX_KEEP_FAILURE_FILES = 12;
const TRACE_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/u;
const LOG_FILE_PATTERN = /^logs\/plugin-\d{4}-\d{2}-\d{2}\.ndjson$/u;
const FAILURE_FILE_PATTERN = /^audit\/failures-\d{4}-\d{2}\.ndjson$/u;

/** Generate a short, log-safe trace id. */
export function createTraceId(): string {
  return randomUUID().replace(/-/gu, "").slice(0, 16);
}

/** Return a valid supplied trace id or a fresh one. */
export function normalizeTraceId(value?: unknown): string {
  return typeof value === "string" && TRACE_PATTERN.test(value) ? value : createTraceId();
}

/** True for a syntactically valid trace id. */
export function isTraceId(value: unknown): value is string {
  return typeof value === "string" && TRACE_PATTERN.test(value);
}

/**
 * Normalize free text for logs: collapse control characters and newlines,
 * mask common credential shapes, and enforce a hard character bound.
 */
export function sanitizeDiagnosticText(value: unknown, max = 240): string {
  const limit = Math.max(24, Math.trunc(max));
  let text = typeof value === "string" ? value : String(value ?? "");
  let scrubbed = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const control =
      code === 0x7f ||
      code === 0x2028 ||
      code === 0x2029 ||
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d);
    scrubbed += control ? " " : char;
  }
  text = scrubbed;
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/giu, "Bearer [redacted]");
  // R40: real environments name secrets with a vendor/scope prefix
  // (GITHUB_TOKEN, OPENAI_API_KEY, client_secret, access_token,
  // AWS_SECRET_ACCESS_KEY, X-API-Key) and JSON logs quote the key. Bound the
  // whole identifier on the left only, so `monkey=...` is never touched while
  // every compound secret name and quoted `"password": "..."` is masked.
  text = text.replace(
    /(^|[^A-Za-z0-9_.-])((?:[A-Za-z0-9_.-]*[_.-])?(?:authorization|token|secret|password|passwd|secret[_-]?key|(?:api|access|private)[_-]?key(?:[_-]?id)?|cookie|credential))(["']?\s*[:=]\s*)(?!Bearer \[redacted\])(?:Bearer\s+[A-Za-z0-9._~+/=-]+|"[^"]*"|'[^']*'|[^\s,;]+)/giu,
    "$1$2$3[redacted]",
  );
  // Credentials embedded in URLs (scheme://user:password@host) are never log-safe.
  text = text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/giu, "$1[redacted]@");
  text = text.replace(/\s+/gu, " ").trim();
  if (text.length > limit) text = `${text.slice(0, limit - 3)}...`;
  return text;
}

function safeField(value: unknown, fallback: string, max: number): string {
  const text = sanitizeDiagnosticText(value, max);
  return text.length > 0 ? text : fallback;
}

function optionalField(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = sanitizeDiagnosticText(value, max);
  return text.length > 0 ? text : undefined;
}

function safeKeys(keys: readonly string[] | undefined): string[] | undefined {
  if (!keys || keys.length === 0) return undefined;
  const out: string[] = [];
  for (const key of keys.slice(0, MAX_KEYS)) {
    const cleaned = optionalField(key, 80);
    if (cleaned !== undefined && !out.includes(cleaned)) out.push(cleaned);
  }
  return out.length > 0 ? out : undefined;
}

/** One diagnostic entry after normalization, omitting empty optional fields. */
function normalizeEntry(input: DiagnosticInput, ts: string): DiagnosticEntry {
  const entry: DiagnosticEntry = {
    ts,
    level: input.level === "error" || input.level === "info" ? input.level : "warn",
    event: safeField(input.event, "event", 80),
  };
  const source = optionalField(input.source, 40);
  const op = optionalField(input.op, 120);
  const traceId =
    typeof input.traceId === "string" && TRACE_PATTERN.test(input.traceId)
      ? input.traceId
      : undefined;
  const code = optionalField(input.code, 64);
  const scope = optionalField(input.scope, 80);
  const keys = safeKeys(input.keys);
  const message = optionalField(input.message, 240);
  if (source) entry.source = source;
  if (op) entry.op = op;
  if (traceId) entry.traceId = traceId;
  if (code) entry.code = code;
  if (scope) entry.scope = scope;
  if (keys) entry.keys = keys;
  if (message) entry.message = message;
  return entry;
}

interface PendingLine {
  name: string;
  line: string;
}

/**
 * In-memory rings plus bounded asynchronous append queues for logs and failure
 * audit. Storage is injected through `getBlobs()` because the engine may
 * switch from the file store to a host KV backend during initialization.
 */
export class CoreDiagnostics {
  private readonly logs: DiagnosticEntry[] = [];
  private readonly failures: FailureAuditRecord[] = [];
  private readonly logErrors: string[] = [];
  private readonly failureErrors: string[] = [];
  private queue: PendingLine[] = [];
  private writeChain: Promise<void> = Promise.resolve();
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retryAttempt = 0;
  private disposed = false;
  private dropped = 0;
  private readonly now: () => Date;
  private readonly getSink?: () => DiagnosticsFileSink | undefined;

  constructor(private readonly options: DiagnosticsOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.getSink = options.getSink;
  }

  private timestamp(): string {
    const date = this.now();
    return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
  }

  private dayName(): string {
    return `logs/plugin-${this.timestamp().slice(0, 10)}.ndjson`;
  }

  private monthName(): string {
    return `audit/failures-${this.timestamp().slice(0, 7)}.ndjson`;
  }

  private clearRetry(): void {
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
  }

  private scheduleWrite(): void {
    this.writeChain = this.writeChain.then(() => this.flushQueue());
  }

  private enqueue(item: PendingLine): void {
    if (this.disposed) return;
    this.queue.push(item);
    const overflow = this.queue.length - MAX_QUEUE;
    if (overflow > 0) {
      this.queue.splice(0, overflow);
      this.dropped += overflow;
    }
    this.scheduleWrite();
  }

  /** Record one diagnostic event in memory and schedule a bounded append. */
  record(input: DiagnosticInput): DiagnosticEntry {
    const entry = normalizeEntry(input, this.timestamp());
    this.logs.push(entry);
    if (this.logs.length > MAX_LOGS) this.logs.shift();
    try {
      this.options.onEntry?.(entry);
    } catch {
      // Host logging is advisory and must never fail the caller.
    }
    this.enqueue({ name: this.dayName(), line: `${JSON.stringify(entry)}\n` });
    return { ...entry };
  }

  /**
   * Record one failed/rejected operation. Values are never accepted here:
   * callers pass only metadata, stable code, sanitized message and keys.
   */
  recordFailure(input: FailureAuditInput): FailureAuditRecord {
    const traceId = normalizeTraceId(input.traceId);
    const record: FailureAuditRecord = {
      ts: this.timestamp(),
      traceId,
      source: safeField(input.source, "core", 40),
      op: safeField(input.op, "operation", 120),
      code: safeField(input.code, "E_PROVIDER_FAILED", 64),
      message: safeField(input.message, "operation failed", 240),
    };
    const scope = optionalField(input.scope, 80);
    const keys = safeKeys(input.keys);
    if (scope) record.scope = scope;
    if (keys) record.keys = keys;
    this.failures.push(record);
    if (this.failures.length > MAX_FAILURES) this.failures.shift();
    this.record({
      level: input.level ?? "warn",
      event: "failure",
      source: record.source,
      op: record.op,
      traceId: record.traceId,
      code: record.code,
      scope: record.scope,
      keys: record.keys,
      message: record.message,
    });
    this.enqueue({ name: this.monthName(), line: `${JSON.stringify(record)}\n` });
    return { ...record, ...(record.keys ? { keys: [...record.keys] } : {}) };
  }

  /** Recent in-memory diagnostic entries, oldest first. */
  recentLogs(limit = 20): DiagnosticEntry[] {
    const count = Math.max(1, Math.min(MAX_LOGS, Math.trunc(limit)));
    return this.logs.slice(-count).map((entry) => ({
      ...entry,
      ...(entry.keys ? { keys: [...entry.keys] } : {}),
    }));
  }

  /** Recent in-memory failure audit records, oldest first. */
  recentFailures(limit = 20): FailureAuditRecord[] {
    const count = Math.max(1, Math.min(MAX_FAILURES, Math.trunc(limit)));
    return this.failures.slice(-count).map((record) => ({
      ...record,
      ...(record.keys ? { keys: [...record.keys] } : {}),
    }));
  }

  /** Compact health projection for `/health` and diagnostics tools. */
  summary(): DiagnosticsSummary {
    let available = false;
    try {
      available = typeof this.getSink?.()?.append === "function";
    } catch (error) {
      this.pushError(
        "logs/",
        safeField(
          error instanceof Error ? error.message : String(error),
          "diagnostic sink failed",
          180,
        ),
      );
    }
    const lastFailure = this.failures.at(-1);
    return {
      recentFailures: this.failures.length,
      ...(lastFailure
        ? {
            lastFailure: {
              ...lastFailure,
              ...(lastFailure.keys ? { keys: [...lastFailure.keys] } : {}),
            },
          }
        : {}),
      dropped: this.dropped,
      logPersistence: {
        available,
        errors: this.logErrors.length,
        ...(this.logErrors.length > 0 ? { lastError: this.logErrors.at(-1)! } : {}),
        recentErrors: [...this.logErrors],
      },
      failureAudit: {
        available,
        errors: this.failureErrors.length,
        ...(this.failureErrors.length > 0 ? { lastError: this.failureErrors.at(-1)! } : {}),
        recentErrors: [...this.failureErrors],
      },
    };
  }

  private pushError(name: string, message: string): void {
    const sink = name.startsWith("audit/failures-") ? this.failureErrors : this.logErrors;
    sink.push(message);
    if (sink.length > MAX_ERRORS) sink.shift();
  }

  private scheduleRetry(): void {
    if (this.disposed || this.retryTimer !== undefined) return;
    const delay = Math.min(60_000, 1_000 * 2 ** Math.min(this.retryAttempt, 5));
    this.retryAttempt += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (this.disposed) return;
      this.scheduleWrite();
    }, delay);
    this.retryTimer.unref?.();
  }

  /**
   * Flush one bounded batch. Unexpected sink failures (for example a sink
   * getter that throws) are contained so the write chain never rejects.
   */
  private async flushQueue(): Promise<void> {
    try {
      await this.flushQueueStep();
    } catch (error) {
      const message = safeField(
        error instanceof Error ? error.message : String(error),
        "diagnostic append failed",
        180,
      );
      this.pushError("logs/", message);
      this.scheduleRetry();
    }
  }

  /** Flush at most one bounded batch, requeueing failed lines for retry. */
  private async flushQueueStep(): Promise<void> {
    if (this.disposed || this.queue.length === 0) return;
    const sink = this.getSink?.();
    const append = sink?.append?.bind(sink);
    if (!append) {
      // No file sink is configured; keep the bounded in-memory rings only.
      this.queue.length = 0;
      return;
    }
    const batch = this.queue.splice(0, 100);
    const groups: Array<{ name: string; items: PendingLine[] }> = [];
    for (const item of batch) {
      const last = groups.at(-1);
      if (last?.name === item.name) last.items.push(item);
      else groups.push({ name: item.name, items: [item] });
    }
    for (let index = 0; index < groups.length; index += 1) {
      const group = groups[index]!;
      try {
        await append(group.name, group.items.map((item) => item.line).join(""), {
          durable: this.options.durable === true,
        });
      } catch (error) {
        const message = safeField(
          error instanceof Error ? error.message : String(error),
          "diagnostic append failed",
          180,
        );
        this.pushError(group.name, message);
        const remaining: PendingLine[] = [...group.items];
        for (let next = index + 1; next < groups.length; next += 1) {
          remaining.push(...groups[next]!.items);
        }
        const combined = [...remaining, ...this.queue];
        const overflow = combined.length - MAX_QUEUE;
        if (overflow > 0) {
          combined.splice(0, overflow);
          this.dropped += overflow;
        }
        this.queue = combined;
        this.scheduleRetry();
        return;
      }
    }
    this.retryAttempt = 0;
    this.clearRetry();
    if (this.queue.length > 0 && !this.disposed) this.scheduleWrite();
  }

  /** Wait for the current append chain; useful for tests and orderly shutdown. */
  async flush(): Promise<void> {
    await this.writeChain;
  }

  /** Keep the newest daily log files and delete older ones (best effort). */
  async pruneLogs(keep = MAX_KEEP_LOG_FILES): Promise<void> {
    const sink = this.getSink?.();
    if (!sink?.delete) return;
    try {
      const files = (await sink.list("logs")).filter((name) => LOG_FILE_PATTERN.test(name)).sort();
      for (const name of files.slice(0, Math.max(0, files.length - Math.max(1, keep)))) {
        await sink.delete(name);
      }
    } catch (error) {
      this.pushError(
        "logs/",
        safeField(error instanceof Error ? error.message : String(error), "log prune failed", 180),
      );
    }
  }

  /** Keep the newest monthly failure audit files and delete older ones (best effort). */
  async pruneFailures(keep = MAX_KEEP_FAILURE_FILES): Promise<void> {
    const sink = this.getSink?.();
    if (!sink?.delete) return;
    try {
      const files = (await sink.list("audit"))
        .filter((name) => FAILURE_FILE_PATTERN.test(name))
        .sort();
      for (const name of files.slice(0, Math.max(0, files.length - Math.max(1, keep)))) {
        await sink.delete(name);
      }
    } catch (error) {
      // Attribute the failure to the audit error ring while keeping the message bounded.
      this.pushError(
        "audit/failures-prune",
        safeField(
          error instanceof Error ? error.message : String(error),
          "audit prune failed",
          180,
        ),
      );
    }
  }

  /**
   * Stop accepting new writes, cancel retry timers, and wait for an in-flight
   * append without blocking host teardown on optional diagnostic I/O.
   */
  async dispose(): Promise<void> {
    this.disposed = true;
    this.clearRetry();
    await this.writeChain;
  }
}
