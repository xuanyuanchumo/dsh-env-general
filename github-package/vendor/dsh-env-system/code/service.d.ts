export { Config } from "./service-contract.js";
export type { ElevationDeps, EnvSystemDeps, SafetyReportOptions, SystemRestoreChanges, SystemRestoreOptions, SystemRestoreReport, SystemWrite, SystemWriteReport, TerminalReportView, TerminalSampleSummary, TerminalSamplingView, } from "./service-contract.js";
import { SystemServiceBase } from "./system-service-base.js";
import type { SystemServiceFacade } from "./system-service-facade.js";
/** System provider API exposed as `ctx.envSystem`. */
export declare class EnvSystemService extends SystemServiceBase {
}
export interface EnvSystemService extends SystemServiceFacade {
}
