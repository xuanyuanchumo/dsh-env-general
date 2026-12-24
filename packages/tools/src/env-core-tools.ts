// R43: env core tool registry composed from per-tool modules.
import type { Context } from "@deepseek-ai/cordis";
import type { ToolDefinition } from "@deepseek-ai/dsh-tools";
import type { EnvToolOptions } from "./env-tool-support.js";
import type { RuntimeShellEnvBridge } from "./shell-env.js";
import { envGetTool } from "./tool-env-get.js";
import { envListTool } from "./tool-env-list.js";
import { envOsTool } from "./tool-env-os.js";
import { envTerminalTool } from "./tool-env-terminal.js";

export function envCoreTools(
  ctx: Context,
  options: EnvToolOptions,
  shellEnv?: RuntimeShellEnvBridge,
): ToolDefinition[] {
  return [
    envListTool(ctx, options),
    envGetTool(ctx, options),
    envOsTool(ctx, options),
    envTerminalTool(ctx, options, shellEnv),
  ];
}
