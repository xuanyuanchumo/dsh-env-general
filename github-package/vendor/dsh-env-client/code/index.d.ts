import type { Context } from "@deepseek-ai/cordis";
import { Config } from "./config.js";
/** Plugin name used in logs. */
export declare const name = "dsh-env-client";
/** The panel needs the tool registry; the web server is optional for headless hosts. */
export declare const inject: string[];
export { Config } from "./config.js";
export type { CoreFace, ElevationView, Route, RuntimeHealthFace, SystemFace, SystemSafetyView, ToolFace, ToolRegistry, WebServerFace, } from "./faces.js";
export { invokeTool, panelBodyLimit, panelTimeoutMs, requestAbortSignal, traceIdFromError, } from "./http.js";
export { buildEffectiveEntries, buildOverview, buildPaths, buildOsView } from "./views.js";
export { createRoutes } from "./routes.js";
/** Mount the browser bridge when a web server is part of this host. */
export declare function apply(ctx: Context, config: Config): void;
