import type { DiagnosticEntry, DiagnosticInput } from "./diagnostics.js";
export interface PendingLine {
    name: string;
    line: string;
}
export declare const MAX_LOGS = 200;
export declare const MAX_FAILURES = 50;
export declare const MAX_QUEUE = 200;
export declare const MAX_ERRORS = 10;
export declare const MAX_KEYS = 20;
export declare const MAX_KEEP_LOG_FILES = 7;
export declare const MAX_KEEP_FAILURE_FILES = 12;
export declare const TRACE_PATTERN: RegExp;
export declare const LOG_FILE_PATTERN: RegExp;
export declare const FAILURE_FILE_PATTERN: RegExp;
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
export declare function safeField(value: unknown, fallback: string, max: number): string;
export declare function optionalField(value: unknown, max: number): string | undefined;
export declare function safeKeys(keys: readonly string[] | undefined): string[] | undefined;
/** One diagnostic entry after normalization, omitting empty optional fields. */
export declare function normalizeEntry(input: DiagnosticInput, ts: string): DiagnosticEntry;
