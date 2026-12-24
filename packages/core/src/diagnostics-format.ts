// R43: trace, sanitization and entry normalization helpers split from diagnostics.ts.
import { randomUUID } from "node:crypto";
import type { DiagnosticEntry, DiagnosticInput } from "./diagnostics.js";

export interface PendingLine {
  name: string;
  line: string;
}

export const MAX_LOGS = 200;
export const MAX_FAILURES = 50;
export const MAX_QUEUE = 200;
export const MAX_ERRORS = 10;
export const MAX_KEYS = 20;
export const MAX_KEEP_LOG_FILES = 7;
export const MAX_KEEP_FAILURE_FILES = 12;
export const TRACE_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/u;
export const LOG_FILE_PATTERN = /^logs\/plugin-\d{4}-\d{2}-\d{2}\.ndjson$/u;
export const FAILURE_FILE_PATTERN = /^audit\/failures-\d{4}-\d{2}\.ndjson$/u;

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

export function safeField(value: unknown, fallback: string, max: number): string {
  const text = sanitizeDiagnosticText(value, max);
  return text.length > 0 ? text : fallback;
}

export function optionalField(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = sanitizeDiagnosticText(value, max);
  return text.length > 0 ? text : undefined;
}

export function safeKeys(keys: readonly string[] | undefined): string[] | undefined {
  if (!keys || keys.length === 0) return undefined;
  const out: string[] = [];
  for (const key of keys.slice(0, MAX_KEYS)) {
    const cleaned = optionalField(key, 80);
    if (cleaned !== undefined && !out.includes(cleaned)) out.push(cleaned);
  }
  return out.length > 0 ? out : undefined;
}

/** One diagnostic entry after normalization, omitting empty optional fields. */
export function normalizeEntry(input: DiagnosticInput, ts: string): DiagnosticEntry {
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
