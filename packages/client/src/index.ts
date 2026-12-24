import type { Context } from "@deepseek-ai/cordis";
import { configureSettings, liveConfig } from "dsh-env-core";
import { Config } from "./config.js";
import { webServerOf } from "./faces.js";
import { PLUGIN_NAME } from "./meta.js";
import { createRoutes } from "./routes.js";

/** Plugin name used in logs. */
export const name = PLUGIN_NAME;

/** The panel needs the tool registry; the web server is optional for headless hosts. */
export const inject = ["tools"];

export { Config } from "./config.js";
export type {
  CoreFace,
  ElevationView,
  Route,
  RuntimeHealthFace,
  SystemFace,
  SystemSafetyView,
  ToolFace,
  ToolRegistry,
  WebServerFace,
} from "./faces.js";
export {
  invokeTool,
  panelBodyLimit,
  panelTimeoutMs,
  requestAbortSignal,
  traceIdFromError,
} from "./http.js";
export { buildEffectiveEntries, buildOverview, buildPaths, buildOsView } from "./views.js";
export { createRoutes } from "./routes.js";

/** Mount the browser bridge when a web server is part of this host. */
export function apply(ctx: Context, config: Config): void {
  configureSettings(ctx, "dsh-env-client: settings page");
  const live = liveConfig(config);
  if (!live.enabled) return;
  const webServer = webServerOf(ctx);
  if (!webServer?.register) return;
  ctx.effect(() => {
    const lifecycle = new AbortController();
    const disposers = createRoutes(ctx, live, lifecycle.signal).map((route) =>
      webServer.register!(route),
    );
    return () => {
      lifecycle.abort();
      for (const dispose of disposers) dispose();
    };
  }, "dsh-env-client: routes");
}
