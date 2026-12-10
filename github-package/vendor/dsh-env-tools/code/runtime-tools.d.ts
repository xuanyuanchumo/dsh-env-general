import type { Context } from "@deepseek-ai/cordis";
import { type ToolDefinition } from "@deepseek-ai/dsh-tools";
/** Build the twenty runtime_* and source_* tools. */
export declare function runtimeTools(ctx: Context): ToolDefinition[];
