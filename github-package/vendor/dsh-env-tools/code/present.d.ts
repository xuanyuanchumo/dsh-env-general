/**
 * Provider-neutral call cards for the model-facing tools.
 *
 * Presenters are pure functions of the arguments: they run during replay too,
 * so they must not read state, clocks or secrets. Titles name the action and
 * scope; values and clear-text secrets stay out of the card (the panel is the
 * place that can reveal them after approval).
 * @module dsh-env-tools/present
 */
import type { ToolCallView } from "@deepseek-ai/dsh-tools";
/**
 * Card for one `env_*` call. Unknown tools return `undefined`, which keeps the
 * host's default argument rendering.
 */
export declare function presentEnvCall(tool: string, raw: unknown): ToolCallView | undefined;
/** Card for one `runtime_*` call that changes installed versions or PATH. */
export declare function presentRuntimeCall(tool: string, raw: unknown): ToolCallView | undefined;
