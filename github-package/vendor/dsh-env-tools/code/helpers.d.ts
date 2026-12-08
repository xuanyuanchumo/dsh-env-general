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
