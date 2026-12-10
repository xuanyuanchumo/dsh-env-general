import type { Context } from "@deepseek-ai/cordis";
import { Config, EnvSystemService } from "./service.js";

export { Config, EnvSystemService } from "./service.js";
export type { EnvSystemDeps, SystemWrite } from "./service.js";
export { posixProfilePath, readPosix, writePosix } from "./posix.js";
export {
  REGISTRY_PATHS,
  classifyRegistryError,
  isElevatedWindows,
  parseRegQuery,
  readWindows,
  registryValueType,
  writeWindows,
} from "./windows.js";
export type { RegistryRunner, WindowsScope } from "./windows.js";
export { isSecretName, sanitizeEnv } from "./sanitize.js";
export { syncSystemScope, syncUserScope } from "./sync.js";
export type { ScopeChange, ScopeSyncResult, SystemScope, SystemTarget } from "./sync.js";

/** Plugin name used in logs. */
export const name = "dsh-env-system";

/** Mount the system provider service. */
export function apply(ctx: Context, config: Config): void {
  new EnvSystemService(ctx, config);
}
