import type { Context } from "@deepseek-ai/cordis";
import type { Config } from "./config.js";
import { type Route } from "./faces.js";
/** Create the exact routes this panel owns. Exported for contract tests. */
export declare function createRoutes(ctx: Context, config: Config, lifecycle?: AbortSignal): Route[];
