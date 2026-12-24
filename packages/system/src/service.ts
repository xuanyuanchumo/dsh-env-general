// R43: EnvSystemService thin facade over base and domain modules.
export { Config } from "./service-contract.js";
export type {
  ElevationDeps,
  EnvSystemDeps,
  SafetyReportOptions,
  SystemRestoreChanges,
  SystemRestoreOptions,
  SystemRestoreReport,
  SystemWrite,
  SystemWriteReport,
  TerminalReportView,
  TerminalSampleSummary,
  TerminalSamplingView,
} from "./service-contract.js";
import { SystemServiceBase } from "./system-service-base.js";
import type { SystemServiceHost } from "./system-service-host.js";
import { SYSTEM_SERVICE_DELEGATES } from "./system-service-facade.js";
import type { SystemServiceFacade } from "./system-service-facade.js";
import * as lifecycle from "./system-service-lifecycle.js";
import * as read from "./system-service-read.js";
import * as write from "./system-service-write.js";
import * as safety from "./system-service-safety.js";

/** System provider API exposed as `ctx.envSystem`. */
// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- facade merges declared API onto class
export class EnvSystemService extends SystemServiceBase {}

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- facade merges declared API onto class
export interface EnvSystemService extends SystemServiceFacade {}

const DOMAINS: Readonly<Record<string, Record<string, unknown>>> = {
  lifecycle,
  read,
  write,
  safety,
};

for (const [moduleAlias, entries] of Object.entries(SYSTEM_SERVICE_DELEGATES)) {
  const domain = DOMAINS[moduleAlias]!;
  for (const [name, fnName] of entries) {
    const fn = domain[fnName];
    if (typeof fn !== "function") {
      throw new TypeError(
        `system service delegate missing: ${moduleAlias}.${fnName} (for ${name})`,
      );
    }
    Object.defineProperty(EnvSystemService.prototype, name, {
      configurable: true,
      writable: true,
      value: function (this: EnvSystemService, ...args: unknown[]): unknown {
        return (fn as unknown as (host: SystemServiceHost, ...rest: unknown[]) => unknown)(
          this as unknown as SystemServiceHost,
          ...args,
        );
      },
    });
  }
}
