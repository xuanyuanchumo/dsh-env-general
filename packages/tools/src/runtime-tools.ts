import type { Context } from "@deepseek-ai/cordis";
import type { ToolDefinition } from "@deepseek-ai/dsh-tools";
import { runtimeInstallTools } from "./runtime-tools-install.js";
import { runtimePathTools } from "./runtime-tools-path.js";
import { runtimeRegistryTools } from "./runtime-tools-registry.js";

/** Build the runtime_* and source_* tools. */
export function runtimeTools(ctx: Context): ToolDefinition[] {
  return [...runtimeInstallTools(ctx), ...runtimePathTools(ctx), ...runtimeRegistryTools(ctx)];
}
