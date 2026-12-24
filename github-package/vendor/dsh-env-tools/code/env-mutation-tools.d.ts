import type { Context } from "@deepseek-ai/cordis";
import { type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { type EnvToolOptions } from "./env-tool-support.js";
export declare function envMutationTools(ctx: Context, options: EnvToolOptions): ToolDefinition[];
