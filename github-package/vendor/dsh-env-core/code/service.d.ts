export { CHANGE_MARKER, Config } from "./service-contract.js";
export type { CoreHealthStatus, CoreHealthView, EnvServiceDeps, ProjectWatchView, ResolveView, } from "./service-contract.js";
import { CoreServiceBase } from "./core-service-base.js";
import type { CoreServiceFacade } from "./core-service-facade.js";
export declare class EnvService extends CoreServiceBase {
    protected init(hasExplicitStore: boolean, backendName: string): Promise<void>;
}
export interface EnvService extends CoreServiceFacade {
}
