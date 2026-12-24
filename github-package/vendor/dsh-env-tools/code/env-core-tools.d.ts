import type { Context } from "@deepseek-ai/cordis";
import type { ToolDefinition } from "@deepseek-ai/dsh-tools";
import type { EnvToolOptions } from "./env-tool-support.js";
import type { RuntimeShellEnvBridge } from "./shell-env.js";
export declare function envCoreTools(ctx: Context, options: EnvToolOptions, shellEnv?: RuntimeShellEnvBridge): ToolDefinition[];
