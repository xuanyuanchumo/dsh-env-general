// R43: runtime service facade. Public methods are declared in service-api.ts and
// delegated to the domain modules below; lifecycle/state live in service-base.ts.
import { RuntimeServiceBase } from "./service-base.js";
import { type RuntimeServiceFacade, RUNTIME_SERVICE_DELEGATES } from "./service-api.js";
import * as persistence from "./service-persistence.js";
import * as config from "./service-config.js";
import * as sourceDomain from "./service-sources.js";
import * as versions from "./service-versions.js";
import * as updates from "./service-updates.js";
import * as install from "./service-install.js";
import * as jobs from "./service-jobs.js";
import * as activation from "./service-activation.js";
import * as pathActivation from "./service-path-activation.js";
import * as pathSettings from "./service-path-settings.js";
import * as pathScan from "./service-path-scan.js";
import * as runtimeDetect from "./service-runtime-detect.js";
import * as lock from "./service-lock.js";

export { Config } from "./config.js";
export type {
  ConfigConflictChoices,
  ConfigConflictField,
  ConfigConflictDetails,
  VersionFileAction,
  VersionFileApplyResult,
  VersionFilePreview,
  VersionFilePreviewRow,
} from "./config.js";

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- facade merges declared API onto class
export class EnvRuntimeService extends RuntimeServiceBase {
  protected async loadDoc(): Promise<void> {
    return persistence.loadDoc(this);
  }

  async saveDoc(): Promise<void> {
    return persistence.saveDoc(this);
  }
}

// Public facade signatures are declaration-merged onto the class so package
// consumers keep the exact TypeScript surface without a 1000-line wrapper body.
// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- facade merges declared API onto class
export interface EnvRuntimeService extends RuntimeServiceFacade {}

const DOMAINS: Readonly<Record<string, Record<string, unknown>>> = {
  persistence,
  config,
  sourceDomain,
  versions,
  updates,
  install,
  jobs,
  activation,
  pathActivation,
  pathSettings,
  pathScan,
  runtimeDetect,
  lock,
};

for (const [moduleAlias, names] of Object.entries(RUNTIME_SERVICE_DELEGATES)) {
  const domain = DOMAINS[moduleAlias]!;
  for (const name of names) {
    const fn = domain[name];
    if (typeof fn !== "function") {
      throw new TypeError(`runtime service delegate missing: ${moduleAlias}.${name}`);
    }
    Object.defineProperty(EnvRuntimeService.prototype, name, {
      configurable: true,
      writable: true,
      value: function (this: EnvRuntimeService, ...args: unknown[]): unknown {
        return (fn as (host: EnvRuntimeService, ...rest: unknown[]) => unknown)(this, ...args);
      },
    });
  }
}
