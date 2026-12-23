import type { ContentBlock } from "@deepseek-ai/dsh-llm";
import {
  EnvError,
  ErrorCode,
  createTraceId,
  isEnvError,
  isTraceId,
  type EnvService,
} from "dsh-env-core";
import type { EnvRuntimeService } from "dsh-env-runtime";

/** Open object output schema shared by every tool. */
export const OUT = { type: "object", additionalProperties: true } as const;

/** Render any canonical value as pretty JSON text. */
export function renderJson(_args: unknown, value: unknown): ContentBlock[] {
  return [{ type: "text", text: JSON.stringify(value, null, 2) }];
}

/** Cast a typed result into the canonical output type declared by {@link OUT}. */
export function asJson<T>(value: T): never {
  const normalized = losslessJson(value);
  if (normalized === undefined) throw new TypeError("tool output must be a JSON value");
  return normalized as never;
}

/**
 * The host snapshots every tool result with its lossless-JSON predicate.
 * Plain `JSON.stringify` drops `undefined` object fields and turns array holes
 * into null, so a value that looks fine over HTTP can fail inside a real chat
 * tool call. Normalize once at the tool boundary: omit undefined object fields,
 * null-fill undefined array slots, and reject values JSON cannot represent.
 */
function losslessJson(value: unknown, seen = new Set<object>()): unknown {
  if (value === null) return null;
  if (value === undefined) return undefined;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("tool output contains a non-finite number");
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value === "bigint" || typeof value === "function" || typeof value === "symbol") {
    throw new TypeError(`tool output contains a non-JSON ${typeof value}`);
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new TypeError("tool output contains a circular array");
    seen.add(value);
    const out = Array.from(value, (item) => losslessJson(item, seen) ?? null);
    seen.delete(value);
    return out;
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("tool output contains a non-plain object");
    }
    if (seen.has(value)) throw new TypeError("tool output contains a circular object");
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const normalized = losslessJson(item, seen);
      if (normalized !== undefined) out[key] = normalized;
    }
    seen.delete(value);
    return out;
  }
  return undefined;
}

/** Engine service or a loud failure. */
export function coreOf(ctx: unknown): EnvService {
  const core = (ctx as { envCore?: EnvService }).envCore;
  if (!core) throw new EnvError(ErrorCode.stateInconsistent, "envCore service is not available");
  return core;
}

/** Runtime service or a loud failure. */
export function runtimeOf(ctx: unknown): EnvRuntimeService {
  const runtime = (ctx as { envRuntime?: EnvRuntimeService }).envRuntime;
  if (!runtime)
    throw new EnvError(ErrorCode.stateInconsistent, "envRuntime service is not available");
  return runtime;
}

/** Reuse the host call id as trace id when it is log-safe, else generate one. */
export function traceIdForCall(exec: unknown): string {
  const callId = (exec as { callId?: unknown } | null)?.callId;
  return isTraceId(callId) ? callId : createTraceId();
}

/** Read a trace id already attached to an error (details first, then own field). */
export function traceIdOfError(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const value = error as { traceId?: unknown; details?: unknown };
  if (isTraceId(value.traceId)) return value.traceId;
  if (value.details && typeof value.details === "object" && !Array.isArray(value.details)) {
    const nested = (value.details as { traceId?: unknown }).traceId;
    if (isTraceId(nested)) return nested;
  }
  return undefined;
}

/**
 * Attach a trace id to an error without changing its stable code/message.
 * `EnvError` is cloned so `details` stays immutable; other extensible errors
 * receive an own `traceId` field. Unknown primitives are returned untouched.
 */
export function attachTraceId<T>(error: T, traceId: string): T {
  if (isEnvError(error)) {
    if (traceIdOfError(error)) return error;
    const base = error.details;
    const details =
      base && typeof base === "object" && !Array.isArray(base)
        ? { ...(base as Record<string, unknown>), traceId }
        : base !== undefined
          ? { traceId, detail: base }
          : { traceId };
    return new EnvError(error.code, error.message, {
      cause: (error as { cause?: unknown }).cause ?? error,
      details,
    }) as unknown as T;
  }
  if (error && typeof error === "object" && Object.isExtensible(error)) {
    if (!traceIdOfError(error)) {
      try {
        (error as { traceId?: string }).traceId = traceId;
      } catch {
        // Frozen objects keep their original shape.
      }
    }
  }
  return error;
}

/**
 * Extract only non-value metadata from tool arguments for failure audit:
 * scope and key names, never `value`, `lines`, commands or secrets.
 */
export function failureFields(args: unknown): { scope?: string; keys?: string[] } {
  if (!args || typeof args !== "object" || Array.isArray(args)) return {};
  const record = args as Record<string, unknown>;
  const keys: string[] = [];
  const pushKey = (value: unknown): void => {
    if (typeof value === "string" && value.trim().length > 0) keys.push(value);
  };
  const scope = typeof record.scope === "string" ? record.scope : undefined;
  pushKey(record.key);
  pushKey(record.name);
  if (Array.isArray(record.keys)) for (const key of record.keys) pushKey(key);
  if (Array.isArray(record.changes)) {
    for (const change of record.changes) {
      if (change && typeof change === "object" && !Array.isArray(change)) {
        pushKey((change as { key?: unknown }).key);
      }
    }
  }
  return {
    ...(scope !== undefined ? { scope } : {}),
    ...(keys.length > 0 ? { keys } : {}),
  };
}
