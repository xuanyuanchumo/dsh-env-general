import type { Context } from "@deepseek-ai/cordis";
import { type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { type EnvToolOptions } from "./env-tool-support.js";
export declare function envOsTool(ctx: Context, options: EnvToolOptions): ToolDefinition;
