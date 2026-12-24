import type { Context } from "@deepseek-ai/cordis";
import { type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { type EnvToolOptions } from "./env-tool-support.js";
/** Build the project-binding and vault tools; kept apart from variable CRUD. */
export declare function projectVaultTools(ctx: Context, options: EnvToolOptions): ToolDefinition[];
