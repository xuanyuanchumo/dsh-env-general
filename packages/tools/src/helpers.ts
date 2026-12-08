import type { ContentBlock } from "@deepseek-ai/dsh-llm";
import { EnvError, ErrorCode, type EnvService } from "dsh-env-core";
import type { EnvRuntimeService } from "dsh-env-runtime";

/** Open object output schema shared by every tool. */
export const OUT = { type: "object", additionalProperties: true } as const;

/** Render any canonical value as pretty JSON text. */
export function renderJson(_args: unknown, value: unknown): ContentBlock[] {
  return [{ type: "text", text: JSON.stringify(value, null, 2) }];
}

/** Cast a typed result into the canonical output type declared by {@link OUT}. */
export function asJson<T>(value: T): never {
  return value as never;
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
