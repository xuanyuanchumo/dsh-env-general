import type { Context } from "@deepseek-ai/cordis";
import { type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { type RuntimeShellEnvBridge } from "./shell-env.js";
import { type EnvToolOptions } from "./env-tool-support.js";
export { auditReveal, importCaseConflict, osValueUnresolved, parseBundleChanges, revealedSecretKeys, shellEnvUnavailableReport, type BundleChangeRow, type EnvToolOptions, } from "./env-tool-support.js";
/** Build the nineteen env_* tools. */
export declare function envTools(ctx: Context, options: EnvToolOptions, shellEnv?: RuntimeShellEnvBridge): ToolDefinition[];
