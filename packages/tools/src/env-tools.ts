import type { Context } from "@deepseek-ai/cordis";
import { type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { type RuntimeShellEnvBridge } from "./shell-env.js";
import { type EnvToolOptions } from "./env-tool-support.js";
import { projectVaultTools } from "./env-project-vault-tools.js";

export {
  auditReveal,
  importCaseConflict,
  osValueUnresolved,
  parseBundleChanges,
  revealedSecretKeys,
  shellEnvUnavailableReport,
  type BundleChangeRow,
  type EnvToolOptions,
} from "./env-tool-support.js";

import { envAuditTools } from "./env-audit-tools.js";
import { envCoreTools } from "./env-core-tools.js";
import { envMutationTools } from "./env-mutation-tools.js";

/** Build the nineteen env_* tools. */
export function envTools(
  ctx: Context,
  options: EnvToolOptions,
  shellEnv?: RuntimeShellEnvBridge,
): ToolDefinition[] {
  return [
    ...envCoreTools(ctx, options, shellEnv),
    ...envMutationTools(ctx, options),
    ...envAuditTools(ctx, options),
    ...projectVaultTools(ctx, options),
  ];
}
