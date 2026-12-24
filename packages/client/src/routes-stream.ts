// R43: streaming and conflict-control routes split from routes.ts.
import type { ServerResponse } from "node:http";
import { EnvError, ErrorCode, createTraceId } from "dsh-env-core";
import type { ChangeFeed } from "./change-feed.js";
import type { Config } from "./config.js";
import type { Route, RuntimeFace } from "./faces.js";
import {
  applySecurityHeaders,
  guard,
  json,
  panelBodyLimit,
  panelTimeoutMs,
  readBody,
  requestAbortSignal,
  requestErrorStatus,
} from "./http.js";
import type { OverviewCacheEntry } from "./views.js";

export interface StreamRouteDeps {
  config: Config;
  changeFeed: () => ChangeFeed;
  liveRuntime: () => RuntimeFace | undefined;
  overviewCache: Map<string, OverviewCacheEntry>;
  recordRouteFailure: (op: string, error: unknown, traceId: string) => void;
  sendFailure: (res: ServerResponse, error: unknown, status: number, op: string) => void;
}

export function createStreamRoutes(deps: StreamRouteDeps): Route[] {
  const { config, changeFeed, liveRuntime, overviewCache, recordRouteFailure, sendFailure } = deps;
  return [
    {
      kind: "exact",
      path: "/api/dsh-env/changes",
      auth: "anonymous",
      handler: async (req, res) => {
        if (!guard(req, res, "GET", config)) return;
        const url = new URL(req.url ?? "/", "http://localhost");
        const cursor = Number(url.searchParams.get("cursor") ?? "0");
        if (!Number.isSafeInteger(cursor) || cursor < 0) {
          const traceId = createTraceId();
          const invalid = new EnvError(
            ErrorCode.valueInvalid,
            "cursor must be a non-negative integer",
          );
          recordRouteFailure("http:GET /api/dsh-env/changes", invalid, traceId);
          json(res, 400, {
            ok: false,
            error: { code: "E_VALUE_INVALID", message: invalid.message, traceId },
          });
          return;
        }
        const defaultWait = config.eventWaitMs ?? 25_000;
        const requested = Number(url.searchParams.get("timeoutMs") ?? defaultWait);
        const waitMs = Math.min(
          Math.max(Number.isFinite(requested) ? requested : defaultWait, 1_000),
          55_000,
        );
        const abort = requestAbortSignal(req, res, waitMs + 5_000);
        try {
          const feed = changeFeed();
          const result = await feed.waitForChange(cursor, waitMs, abort.signal);
          if (!res.destroyed) {
            json(res, 200, {
              ok: true,
              data: {
                ...result,
                cursor: result.revision,
                at: new Date().toISOString(),
                watch: feed.watchMode,
                watchRetries: feed.watchRetries,
                watchNextRetryAt: feed.watchRetryAt || null,
              },
            });
          }
        } finally {
          abort.dispose();
        }
      },
    },
    {
      kind: "exact",
      path: "/api/dsh-env/events",
      auth: "anonymous",
      handler: (req, res) => {
        if (!guard(req, res, "GET", config)) return;
        res.statusCode = 200;
        applySecurityHeaders(res);
        res.setHeader("content-type", "text/event-stream; charset=utf-8");
        res.setHeader("cache-control", "no-cache, no-transform");
        res.setHeader("connection", "keep-alive");
        res.setHeader("x-accel-buffering", "no");
        res.flushHeaders?.();
        const unsubscribe = changeFeed().subscribe(res);
        req.once("close", unsubscribe);
        res.once("close", unsubscribe);
      },
    },
    {
      kind: "exact",
      path: "/api/dsh-env/conflict",
      auth: "anonymous",
      handler: async (req, res) => {
        if (!guard(req, res, "POST", config)) return;
        const abort = requestAbortSignal(req, res, panelTimeoutMs(config.timeoutMs));
        try {
          const body = JSON.parse(await readBody(req, panelBodyLimit(config.maxBodyBytes))) as {
            action?: unknown;
            choices?: unknown;
          };
          const rt = liveRuntime();
          if (!rt?.resolveConfigConflict || !rt.discardConfigChanges) {
            json(res, 501, {
              ok: false,
              error: {
                code: "E_SCOPE_NOT_WRITABLE",
                message: "the host did not expose a runtime conflict controller",
              },
            });
            return;
          }
          let data: unknown;
          if (body.action === "discard") {
            await rt.discardConfigChanges();
            data = { discarded: true };
          } else if (body.action === "resolve") {
            if (!body.choices || typeof body.choices !== "object" || Array.isArray(body.choices)) {
              throw new EnvError(ErrorCode.valueInvalid, "choices must be an object");
            }
            const choices: Record<string, "mine" | "disk"> = Object.create(null);
            for (const [path, value] of Object.entries(body.choices as Record<string, unknown>)) {
              if (value !== "mine" && value !== "disk") {
                throw new EnvError(ErrorCode.valueInvalid, `invalid conflict choice for ${path}`);
              }
              choices[path] = value;
            }
            data = await rt.resolveConfigConflict(choices);
          } else {
            throw new EnvError(ErrorCode.valueInvalid, "action must be resolve or discard");
          }
          overviewCache.clear();
          if (!res.destroyed) json(res, 200, { ok: true, data });
        } catch (error) {
          sendFailure(res, error, requestErrorStatus(error), "http:POST /api/dsh-env/conflict");
        } finally {
          abort.dispose();
        }
      },
    },
  ];
}
