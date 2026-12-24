import type { ServerResponse } from "node:http";
import type { ChangeFeed } from "./change-feed.js";
import type { Config } from "./config.js";
import type { Route, RuntimeFace } from "./faces.js";
import type { OverviewCacheEntry } from "./views.js";
export interface StreamRouteDeps {
    config: Config;
    changeFeed: () => ChangeFeed;
    liveRuntime: () => RuntimeFace | undefined;
    overviewCache: Map<string, OverviewCacheEntry>;
    recordRouteFailure: (op: string, error: unknown, traceId: string) => void;
    sendFailure: (res: ServerResponse, error: unknown, status: number, op: string) => void;
}
export declare function createStreamRoutes(deps: StreamRouteDeps): Route[];
