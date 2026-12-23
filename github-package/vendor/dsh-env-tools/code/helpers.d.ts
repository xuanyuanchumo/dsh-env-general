import type { ContentBlock } from "@deepseek-ai/dsh-llm";
import { type EnvService } from "dsh-env-core";
import type { EnvRuntimeService } from "dsh-env-runtime";
/** Open object output schema shared by every tool. */
export declare const OUT: {
    readonly type: "object";
    readonly additionalProperties: true;
};
/** Render any canonical value as pretty JSON text. */
export declare function renderJson(_args: unknown, value: unknown): ContentBlock[];
/** Cast a typed result into the canonical output type declared by {@link OUT}. */
export declare function asJson<T>(value: T): never;
/** Engine service or a loud failure. */
export declare function coreOf(ctx: unknown): EnvService;
/** Runtime service or a loud failure. */
export declare function runtimeOf(ctx: unknown): EnvRuntimeService;
/** Reuse the host call id as trace id when it is log-safe, else generate one. */
export declare function traceIdForCall(exec: unknown): string;
/** Read a trace id already attached to an error (details first, then own field). */
export declare function traceIdOfError(error: unknown): string | undefined;
/**
 * Attach a trace id to an error without changing its stable code/message.
 * `EnvError` is cloned so `details` stays immutable; other extensible errors
 * receive an own `traceId` field. Unknown primitives are returned untouched.
 */
export declare function attachTraceId<T>(error: T, traceId: string): T;
/**
 * Extract only non-value metadata from tool arguments for failure audit:
 * scope and key names, never `value`, `lines`, commands or secrets.
 */
export declare function failureFields(args: unknown): {
    scope?: string;
    keys?: string[];
};
