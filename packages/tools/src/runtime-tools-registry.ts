// R43: runtime tool registry composed from admin and source tool modules.
import type { Context } from "@deepseek-ai/cordis";
import type { ToolDefinition } from "@deepseek-ai/dsh-tools";
import {
  runtimeAddTool,
  runtimeDetectTool,
  runtimeMetricsTool,
  runtimeSetRootTool,
  runtimeUnregisterTool,
} from "./runtime-admin-tools.js";
import {
  sourceAddTool,
  sourceListTool,
  sourceRemoveTool,
  sourceTestTool,
} from "./runtime-source-tools.js";

export function runtimeRegistryTools(ctx: Context): ToolDefinition[] {
  return [
    runtimeAddTool(ctx),
    runtimeUnregisterTool(ctx),
    runtimeSetRootTool(ctx),
    runtimeDetectTool(ctx),
    sourceListTool(ctx),
    sourceAddTool(ctx),
    sourceRemoveTool(ctx),
    sourceTestTool(ctx),
    runtimeMetricsTool(ctx),
  ];
}
