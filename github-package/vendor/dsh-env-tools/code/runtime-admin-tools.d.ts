import type { Context } from "@deepseek-ai/cordis";
import { type ToolDefinition } from "@deepseek-ai/dsh-tools";
export declare function runtimeAddTool(ctx: Context): ToolDefinition;
export declare function runtimeUnregisterTool(ctx: Context): ToolDefinition;
export declare function runtimeSetRootTool(ctx: Context): ToolDefinition;
export declare function runtimeDetectTool(ctx: Context): ToolDefinition;
export declare function runtimeMetricsTool(ctx: Context): ToolDefinition;
