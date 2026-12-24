// R43: EnvService thin facade over core-service-base.ts and domain modules.
export { CHANGE_MARKER, Config } from "./service-contract.js";
export type {
  CoreHealthStatus,
  CoreHealthView,
  EnvServiceDeps,
  ProjectWatchView,
  ResolveView,
} from "./service-contract.js";
import { CoreServiceBase } from "./core-service-base.js";
import type { CoreServiceHost } from "./core-service-host.js";
import type { CoreServiceFacade } from "./core-service-facade.js";
import { CORE_SERVICE_DELEGATES } from "./core-service-facade.js";
import * as lifecycle from "./core-service-lifecycle.js";
import * as projectWatch from "./core-service-projectwatch.js";
import * as project from "./core-service-project.js";
import * as projectActivation from "./core-service-projectactivation.js";
import * as values from "./core-service-values.js";
import * as plans from "./core-service-plans.js";
import * as journal from "./core-service-journal.js";
import * as snapshots from "./core-service-snapshots.js";
import * as apply from "./core-service-apply.js";

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- facade merges declared API onto class
export class EnvService extends CoreServiceBase {
  protected async init(hasExplicitStore: boolean, backendName: string): Promise<void> {
    return lifecycle.init(this as unknown as CoreServiceHost, hasExplicitStore, backendName);
  }
}

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- facade merges declared API onto class
export interface EnvService extends CoreServiceFacade {}

const DOMAINS: Readonly<Record<string, Record<string, unknown>>> = {
  lifecycle,
  projectWatch,
  project,
  projectActivation,
  values,
  plans,
  journal,
  snapshots,
  apply,
};

for (const [moduleAlias, entries] of Object.entries(CORE_SERVICE_DELEGATES)) {
  const domain = DOMAINS[moduleAlias]!;
  for (const [name, fnName] of entries) {
    const fn = domain[fnName];
    if (typeof fn !== "function") {
      throw new TypeError(`core service delegate missing: ${moduleAlias}.${fnName} (for ${name})`);
    }
    Object.defineProperty(EnvService.prototype, name, {
      configurable: true,
      writable: true,
      value: function (this: EnvService, ...args: unknown[]): unknown {
        return (fn as unknown as (host: CoreServiceHost, ...rest: unknown[]) => unknown)(
          this as unknown as CoreServiceHost,
          ...args,
        );
      },
    });
  }
}
