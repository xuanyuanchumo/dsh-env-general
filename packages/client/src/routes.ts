import type { IncomingMessage, ServerResponse } from "node:http";
import type { Context } from "@deepseek-ai/cordis";
import {
  EnvError,
  ErrorCode,
  createTraceId,
  sanitizeDiagnosticText,
  type CoreHealthView,
} from "dsh-env-core";
import { createChangeFeed, type ChangeFeed } from "./change-feed.js";
import type { Config } from "./config.js";
import { PLUGIN_NAME, VERSION } from "./meta.js";
import {
  coreOf,
  runtimeOf,
  systemOf,
  toolsOf,
  type CoreFace,
  type Route,
  type RuntimeFace,
  type RuntimeHealthFace,
} from "./faces.js";
import {
  applySecurityHeaders,
  conditionalJson,
  errorBody,
  guard,
  invokeTool,
  json,
  panelBodyLimit,
  panelTimeoutMs,
  readBody,
  requestAbortSignal,
  requestErrorStatus,
  traceIdFromError,
} from "./http.js";
import {
  buildMachineStatus,
  buildOsView,
  buildOverview,
  buildPaths,
  documentStamp,
  type OverviewCacheEntry,
} from "./views.js";

/** Create the exact routes this panel owns. Exported for contract tests. */
export function createRoutes(ctx: Context, config: Config, lifecycle?: AbortSignal): Route[] {
  const tools = toolsOf(ctx);
  const core = coreOf(ctx);
  const runtime = runtimeOf(ctx);
  const overviewCache = new Map<string, OverviewCacheEntry>();
  /**
   * Services can register after this plugin's `apply` runs, so resolve their
   * faces per request instead of caching the first (possibly undefined) value.
   */
  const liveCore = (): CoreFace | undefined => coreOf(ctx) ?? core;
  const liveRuntime = (): RuntimeFace | undefined => runtimeOf(ctx) ?? runtime;
  /**
   * `config.dataDir` is often unset in a stock install; both services resolve
   * their own default, so prefer the effective path they expose. The feed is
   * created lazily for the same load-order reason and rebuilt once the path
   * becomes known.
   */
  const currentDataDir = (): string | undefined => {
    const rt = liveRuntime();
    const co = liveCore();
    return rt?.dataDir ?? rt?.config?.dataDir ?? co?.dataDir ?? co?.config?.dataDir;
  };
  let feed: ChangeFeed | undefined;
  let feedDir: string | undefined;
  const changeFeed = (): ChangeFeed => {
    const dir = currentDataDir();
    if (feed && feedDir !== dir) {
      feed.close();
      feed = undefined;
    }
    if (!feed) {
      feedDir = dir;
      feed = createChangeFeed({
        dataDir: dir,
        pollMs: config.eventPollMs,
        fallbackPollMs: config.eventFallbackPollMs,
        watchRetryMs: config.eventWatchRetryMs,
        watch: config.eventWatch,
        heartbeatMs: config.eventHeartbeatMs,
      });
      const created = feed;
      if (lifecycle) {
        if (lifecycle.aborted) created.close();
        else lifecycle.addEventListener("abort", () => created.close(), { once: true });
      }
    }
    return feed;
  };
  /**
   * Core emits `env/changed` after a durable commit. Listening on the host bus
   * makes a same-process panel independent of the marker file, so a read-only
   * data directory still refreshes the UI. Cross-process changes keep using the
   * marker and the polling/watcher path.
   */
  const bus = ctx as unknown as {
    on?: (name: string, listener: () => void) => (() => boolean) | undefined;
  };
  let offEnvChanged: (() => boolean) | undefined;
  try {
    offEnvChanged = bus.on?.("env/changed", () => {
      // A durable env commit can change a mirrored user/sys value; the system
      // cache must not keep serving the pre-write registry snapshot.
      systemOf(ctx)?.invalidate?.();
      feed?.bump();
    });
  } catch {
    // A foreign context may expose a different event bus; file watching works.
  }
  if (offEnvChanged && lifecycle) {
    if (lifecycle.aborted) offEnvChanged();
    else lifecycle.addEventListener("abort", () => offEnvChanged?.(), { once: true });
  }
  /**
   * Read the panel's session marker. It is only a lookup key into core's
   * session table, so a forged or stale value yields an empty session rather
   * than another session's project.
   */
  const requestSession = (req: IncomingMessage): string | undefined => {
    const raw = req.headers["x-dsh-env-session"];
    if (typeof raw !== "string") return undefined;
    const id = raw.trim();
    return /^[A-Za-z0-9._:-]{1,128}$/u.test(id) ? id : undefined;
  };
  const inSession = <T>(req: IncomingMessage, run: () => T | Promise<T>): Promise<T> => {
    const id = requestSession(req);
    const co = liveCore();
    if (id && co?.runInSession) return co.runInSession(id, run);
    return Promise.resolve().then(run);
  };
  /**
   * Build one structured failure response. Errors that already carry a trace
   * id (from the tool wrapper) were audited at their source; local validation
   * and HTTP failures are appended here exactly once.
   */
  const recordRouteFailure = (op: string, error: unknown, traceId: string): void => {
    try {
      const co = liveCore();
      if (typeof co?.recordFailure !== "function") return;
      const code =
        (error as { code?: unknown } | undefined)?.code ??
        (error instanceof EnvError ? error.code : ErrorCode.providerFailed);
      co.recordFailure({
        traceId,
        source: "http",
        op,
        code: typeof code === "string" && code.length > 0 ? code : ErrorCode.providerFailed,
        message: error instanceof Error ? error.message : String(error),
        level: code === ErrorCode.aborted ? "info" : "warn",
      });
    } catch {
      // Failure audit is advisory and must never replace the HTTP error body.
    }
  };
  const sendFailure = (res: ServerResponse, error: unknown, status: number, op: string): void => {
    const existing = traceIdFromError(error);
    const traceId = existing ?? createTraceId();
    if (existing === undefined) recordRouteFailure(op, error, traceId);
    if (!res.destroyed) {
      json(res, status, { ok: false, error: errorBody(error, traceId) });
    }
  };
  return [
    {
      kind: "exact",
      path: "/api/dsh-env/health",
      auth: "anonymous",
      handler: (req, res) => {
        if (!guard(req, res, "GET", config)) return;
        const traceId = createTraceId();
        const warnings: string[] = [];
        const co = liveCore();
        const rt = liveRuntime();
        let host: unknown;
        try {
          host = co?.hostContract?.();
        } catch (error) {
          // A health probe must never fail because a diagnostic did; keep the
          // raw exception out of the HTTP body and record it in the log ring.
          host = undefined;
          warnings.push("host capability probe unavailable");
          try {
            co?.recordDiagnostic?.({
              level: "warn",
              event: "health.host_probe_failed",
              source: "http",
              traceId,
              message: sanitizeDiagnosticText(
                error instanceof Error ? error.message : String(error),
              ),
            });
          } catch {
            // Diagnostics are optional on older cores.
          }
        }
        let coreHealth: CoreHealthView | undefined;
        try {
          coreHealth = typeof co?.healthSnapshot === "function" ? co.healthSnapshot() : undefined;
        } catch (error) {
          warnings.push("core health snapshot unavailable");
          try {
            co?.recordDiagnostic?.({
              level: "warn",
              event: "health.core_snapshot_failed",
              source: "http",
              traceId,
              message: sanitizeDiagnosticText(
                error instanceof Error ? error.message : String(error),
              ),
            });
          } catch {
            // Diagnostics are optional on older cores.
          }
        }
        for (const warning of coreHealth?.warnings ?? []) warnings.push(warning);
        let runtimeHealth: RuntimeHealthFace | undefined;
        try {
          runtimeHealth =
            typeof rt?.healthSnapshot === "function" ? rt.healthSnapshot() : undefined;
        } catch (error) {
          warnings.push("runtime health snapshot unavailable");
          try {
            co?.recordDiagnostic?.({
              level: "warn",
              event: "health.runtime_snapshot_failed",
              source: "http",
              traceId,
              message: sanitizeDiagnosticText(
                error instanceof Error ? error.message : String(error),
              ),
            });
          } catch {
            // Diagnostics are optional on older cores.
          }
        }
        if (runtimeHealth?.persistenceFailure) {
          warnings.push(`runtime persistence: ${runtimeHealth.persistenceFailure}`);
        }
        let status: "ok" | "degraded" | "locked" =
          coreHealth?.status === "locked"
            ? "locked"
            : coreHealth?.status === "degraded"
              ? "degraded"
              : "ok";
        if (status === "ok" && (runtimeHealth?.status === "degraded" || warnings.length > 0)) {
          status = "degraded";
        }
        const safeWarnings = [...new Set(warnings.map((item) => sanitizeDiagnosticText(item, 240)))]
          .filter((item) => item.length > 0)
          .slice(0, 12);
        json(res, 200, {
          ok: true,
          data: {
            name: PLUGIN_NAME,
            version: VERSION,
            platform: process.platform,
            host,
            status,
            degraded: status !== "ok",
            ready: coreHealth?.ready ?? true,
            state: coreHealth?.state ?? (co ? "unknown" : "absent"),
            warnings: safeWarnings,
            auditArchiveErrors: coreHealth?.auditArchive?.errors ?? [],
            auditArchive: coreHealth?.auditArchive,
            failures: coreHealth?.diagnostics?.recentFailures ?? 0,
            lastFailure: coreHealth?.diagnostics?.lastFailure,
            runtime: runtimeHealth,
            traceId,
          },
        });
      },
    },
    {
      kind: "exact",
      path: "/api/dsh-env/machine",
      auth: "anonymous",
      handler: async (req, res) => {
        if (req.method === "GET") {
          if (!guard(req, res, "GET", config)) return;
          try {
            json(res, 200, { ok: true, data: await buildMachineStatus(ctx) });
          } catch (error) {
            sendFailure(res, error, 500, "http:GET /api/dsh-env/machine");
          }
          return;
        }
        if (!guard(req, res, "POST", config)) return;
        try {
          const body = JSON.parse(await readBody(req, panelBodyLimit(config.maxBodyBytes))) as {
            enabled?: unknown;
            confirm?: unknown;
          };
          if (typeof body.enabled !== "boolean") {
            throw new EnvError(ErrorCode.valueInvalid, "enabled must be a boolean");
          }
          const core = coreOf(ctx);
          const system = systemOf(ctx);
          if (!core?.setMachineWriteEnabled || !system?.isElevated) {
            json(res, 501, {
              ok: false,
              error: {
                code: "E_SCOPE_NOT_WRITABLE",
                message: "the host did not expose a machine-write controller",
              },
            });
            return;
          }
          if (body.enabled === true) {
            const platform = system.capabilities?.()?.platform ?? process.platform;
            if (platform !== "win32") {
              json(res, 501, {
                ok: false,
                error: {
                  code: "E_SCOPE_NOT_WRITABLE",
                  message: "machine-wide writes are supported only on Windows",
                },
              });
              return;
            }
            if (body.confirm !== "ENABLE_MACHINE_WRITE") {
              json(res, 400, {
                ok: false,
                error: {
                  code: "E_CONFIRMATION_REQUIRED",
                  message: "explicit human confirmation is required",
                },
              });
              return;
            }
            if (!(await system.isElevated())) {
              json(res, 403, {
                ok: false,
                error: {
                  code: "E_ELEVATION_REQUIRED",
                  message:
                    "restart DSH as administrator, then enable machine writes again; no automatic UAC is attempted",
                },
              });
              return;
            }
          }
          await core.setMachineWriteEnabled(body.enabled);
          // Machine-mode changes are visible in overview and are not part of the
          // scope revision signature, so drop the body cache.
          overviewCache.clear();
          json(res, 200, { ok: true, data: await buildMachineStatus(ctx) });
        } catch (error) {
          sendFailure(res, error, requestErrorStatus(error), "http:POST /api/dsh-env/machine");
        }
      },
    },
    {
      kind: "exact",
      path: "/api/dsh-env/overview",
      auth: "anonymous",
      handler: async (req, res) => {
        if (!guard(req, res, "GET", config)) return;
        try {
          const url = new URL(req.url ?? "/", "http://localhost");
          const session = requestSession(req);
          const stamp = await documentStamp(currentDataDir());
          const rawEntriesLimit = url.searchParams.get("entriesLimit");
          const rawEntriesOffset = url.searchParams.get("entriesOffset");
          const rawEffective = url.searchParams.get("effective");
          const rawEffectiveOffset = url.searchParams.get("effectiveOffset");
          const rawEffectiveLimit = url.searchParams.get("effectiveLimit");
          const data = await inSession(req, () =>
            buildOverview(tools, url.searchParams.get("scope") ?? "project", liveCore(), {
              mode: url.searchParams.get("mode") === "summary" ? "summary" : "full",
              entriesLimit: rawEntriesLimit === null ? undefined : Number(rawEntriesLimit),
              entriesOffset: rawEntriesOffset === null ? undefined : Number(rawEntriesOffset),
              includeEffective: rawEffective !== "0" && rawEffective !== "false",
              effectiveLimit: rawEffectiveLimit === null ? undefined : Number(rawEffectiveLimit),
              effectiveOffset: rawEffectiveOffset === null ? undefined : Number(rawEffectiveOffset),
              cache: overviewCache,
              session,
              stamp,
            }),
          );
          conditionalJson(req, res, data);
        } catch (error) {
          sendFailure(res, error, 500, "http:GET /api/dsh-env/overview");
        }
      },
    },
    {
      kind: "exact",
      path: "/api/dsh-env/paths",
      auth: "anonymous",
      handler: async (req, res) => {
        if (!guard(req, res, "GET", config)) return;
        try {
          const url = new URL(req.url ?? "/", "http://localhost");
          const rawSources = url.searchParams.get("sources") ?? "";
          const sources = rawSources
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean);
          const rawVerify = url.searchParams.get("verify");
          const data = await inSession(req, () =>
            buildPaths(tools, {
              scope: url.searchParams.get("scope") ?? undefined,
              sources: sources.length > 0 ? sources : undefined,
              verify: rawVerify === null ? undefined : rawVerify !== "0" && rawVerify !== "false",
              runtimeId: url.searchParams.get("runtimeId") ?? undefined,
            }),
          );
          conditionalJson(req, res, data);
        } catch (error) {
          sendFailure(res, error, 500, "http:GET /api/dsh-env/paths");
        }
      },
    },
    {
      kind: "exact",
      path: "/api/dsh-env/os",
      auth: "anonymous",
      handler: async (req, res) => {
        if (!guard(req, res, "GET", config)) return;
        try {
          const url = new URL(req.url ?? "/", "http://localhost");
          const domains = (url.searchParams.get("domains") ?? "")
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean);
          const statusOnly =
            url.searchParams.get("status") === "1" || url.searchParams.get("status") === "true";
          const force =
            url.searchParams.get("refresh") === "1" || url.searchParams.get("refresh") === "true";
          if (force) systemOf(ctx)?.invalidate?.();
          const data = await inSession(req, () =>
            buildOsView(tools, {
              scope: url.searchParams.get("scope") ?? undefined,
              domains,
              statusOnly,
              refresh: force,
              system: systemOf(ctx),
            }),
          );
          conditionalJson(req, res, data);
        } catch (error) {
          sendFailure(res, error, 500, "http:GET /api/dsh-env/os");
        }
      },
    },
    {
      kind: "exact",
      path: "/api/dsh-env/tool",
      auth: "anonymous",
      handler: async (req, res) => {
        if (!guard(req, res, "POST", config)) return;
        const abort = requestAbortSignal(req, res, panelTimeoutMs(config.timeoutMs));
        try {
          const body = JSON.parse(await readBody(req, panelBodyLimit(config.maxBodyBytes))) as {
            name?: unknown;
            args?: unknown;
          };
          if (typeof body.name !== "string") {
            throw new EnvError(ErrorCode.valueInvalid, "name is required");
          }
          const args = body.args === undefined ? {} : body.args;
          if (args === null || typeof args !== "object" || Array.isArray(args)) {
            throw new EnvError(ErrorCode.valueInvalid, "args must be an object");
          }
          const data = await inSession(req, () =>
            invokeTool(tools, body.name as string, args, abort.signal),
          );
          // A tool may change runtime.json, projects or machine mode without
          // touching an env scope revision; never serve the previous overview.
          overviewCache.clear();
          if (!res.destroyed) json(res, 200, { ok: true, data });
        } catch (error) {
          sendFailure(res, error, requestErrorStatus(error), "http:POST /api/dsh-env/tool");
        } finally {
          abort.dispose();
        }
      },
    },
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
