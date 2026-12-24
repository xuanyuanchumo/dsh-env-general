import { Service, type Context } from "@deepseek-ai/cordis";
import { Config, type ElevationDeps, type EnvSystemDeps } from "./service-contract.js";
export declare abstract class SystemServiceBase extends Service {
    readonly config: Config;
    private readonly deps;
    private readonly hostEnv?;
    private readonly readOtherScope?;
    private readonly statPath?;
    private readonly explicitDataDir?;
    private readonly lockOptions?;
    private readonly elevationDeps;
    private readonly ownerContext;
    private readonly inventoryCache;
    private readonly terminalReader?;
    private readonly sampleRunner?;
    constructor(ctx: Context, config: Config, deps?: EnvSystemDeps, elevationDeps?: ElevationDeps);
}
