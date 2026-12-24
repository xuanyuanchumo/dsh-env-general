import { RuntimeServiceBase } from "./service-base.js";
import { type RuntimeServiceFacade } from "./service-api.js";
export { Config } from "./config.js";
export type { ConfigConflictChoices, ConfigConflictField, ConfigConflictDetails, VersionFileAction, VersionFileApplyResult, VersionFilePreview, VersionFilePreviewRow, } from "./config.js";
export declare class EnvRuntimeService extends RuntimeServiceBase {
    protected loadDoc(): Promise<void>;
    saveDoc(): Promise<void>;
}
export interface EnvRuntimeService extends RuntimeServiceFacade {
}
