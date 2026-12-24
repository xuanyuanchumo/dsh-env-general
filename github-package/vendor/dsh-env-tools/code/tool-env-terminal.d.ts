import type { Context } from "@deepseek-ai/cordis";
import { type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { type RuntimeShellEnvBridge } from "./shell-env.js";
import { type EnvToolOptions } from "./env-tool-support.js";
export declare function envTerminalTool(ctx: Context, options: EnvToolOptions, shellEnv?: RuntimeShellEnvBridge): ToolDefinition;
