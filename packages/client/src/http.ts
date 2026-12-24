import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { EnvError, ErrorCode, isTraceId } from "dsh-env-core";
import type { Config } from "./config.js";
import type { ToolRegistry } from "./faces.js";

const DEFAULT_MAX_BODY_BYTES = 262_144;
const MIN_MAX_BODY_BYTES = 64;
const MAX_MAX_BODY_BYTES = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 600_000;

/**
 * Resolve one integer setting to a bounded range.
 *
 * Settings are writable from the DSH settings page, so a stale or hand-edited
 * value must not disable the bridge: a negative body limit would reject every
 * request, and a negative timeout would make `AbortSignal.timeout()` throw
 * before the handler's try/catch. Invalid or missing values keep the documented
 * default, while valid values are clamped rather than rejected so the panel
 * stays usable.
 */
function boundedInteger(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.trunc(value), min), max);
}

/** Effective JSON body limit for the panel bridge. */
export function panelBodyLimit(value: number | undefined): number {
  return boundedInteger(value, DEFAULT_MAX_BODY_BYTES, MIN_MAX_BODY_BYTES, MAX_MAX_BODY_BYTES);
}

/** Effective per-request abort timeout for the panel bridge. */
export function panelTimeoutMs(value: number | undefined): number {
  return boundedInteger(value, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
}

/** Body limit exceeded while streaming, independent of Content-Length. */
class BodyTooLargeError extends Error {
  readonly code = "E_TOO_LARGE";
}

/** HTTP status for a request-body failure; validation errors stay 400. */
export function requestErrorStatus(error: unknown): number {
  return (error as { code?: unknown } | undefined)?.code === "E_TOO_LARGE" ? 413 : 400;
}

export const SCOPE_DEFS = [
  { id: "sys", label: "系统", readOnly: true },
  { id: "user", label: "当前用户", readOnly: false },
  { id: "dshGlobal", label: "DSH 全局", readOnly: false },
  { id: "profile", label: "Profile", readOnly: false },
  { id: "session", label: "会话", readOnly: false },
  { id: "project", label: "项目", readOnly: false },
] as const;

const TOOL_NAMES = new Set([
  "env_list",
  "env_os",
  "env_terminal",
  "env_get",
  "env_set",
  "env_unset",
  "env_diff",
  "env_apply",
  "env_rollback",
  "env_diagnose",
  "env_journal",
  "env_import",
  "env_export",
  "env_bundle",
  "env_project",
  "env_vault_set",
  "env_vault_import",
  "env_vault_remove",
  "env_vault_list",
  "runtime_list",
  "runtime_select",
  "runtime_versions",
  "runtime_check_updates",
  "runtime_update",
  "runtime_install",
  "runtime_remove",
  "runtime_use",
  "runtime_use_path",
  "runtime_detect",
  "runtime_scan",
  "runtime_import",
  "runtime_path_probe",
  "runtime_path_config",
  "runtime_lock",
  "runtime_lockfile",
  "runtime_job",
  "runtime_add",
  "runtime_unregister",
  "runtime_set_root",
  "source_list",
  "source_add",
  "source_remove",
  "source_test",
  "runtime_metrics",
]);

export function canonicalKey(key: string): string {
  return process.platform === "win32" ? key.toUpperCase() : key;
}

export function applySecurityHeaders(res: ServerResponse): void {
  res.setHeader(
    "content-security-policy",
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  );
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader(
    "permissions-policy",
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  );
  res.setHeader("cross-origin-resource-policy", "same-origin");
}

export function json(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  applySecurityHeaders(res);
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  res.setHeader("content-length", Buffer.byteLength(payload));
  res.end(payload);
}

/** Serve a GET payload with a strong ETag and honor If-None-Match. */
export function conditionalJson(req: IncomingMessage, res: ServerResponse, data: unknown): void {
  const body = { ok: true, data };
  const tag = `"${createHash("sha1").update(JSON.stringify(body)).digest("base64url")}"`;
  const requestTag = req.headers["if-none-match"]?.trim();
  if (requestTag === tag || requestTag === "*") {
    res.statusCode = 304;
    applySecurityHeaders(res);
    res.setHeader("etag", tag);
    res.setHeader("cache-control", "no-store");
    res.end();
    return;
  }
  json(res, 200, body, { etag: tag });
}

/** Extract a trace id already attached by the tool wrapper, if any. */
export function traceIdFromError(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const value = error as { traceId?: unknown; details?: unknown };
  if (isTraceId(value.traceId)) return value.traceId;
  if (value.details && typeof value.details === "object" && !Array.isArray(value.details)) {
    const nested = (value.details as { traceId?: unknown }).traceId;
    if (isTraceId(nested)) return nested;
  }
  return undefined;
}

export function errorBody(
  error: unknown,
  traceId?: string,
): { code: string; message: string; details?: unknown; traceId?: string } {
  const value = error as { code?: unknown; message?: unknown; details?: unknown };
  const trace = traceId ?? traceIdFromError(error);
  return {
    code: typeof value?.code === "string" ? value.code : "E_CLIENT_FAILED",
    message: typeof value?.message === "string" ? value.message : String(error),
    ...(value?.details === undefined ? {} : { details: value.details }),
    ...(trace === undefined ? {} : { traceId: trace }),
  };
}

/**
 * Bridge an HTTP disconnect (or the configured timeout) to a tool AbortSignal.
 * The panel must stop work when the browser closes the request; otherwise a
 * long version/index probe keeps running after the user navigated away.
 */
export function requestAbortSignal(
  req: Pick<IncomingMessage, "once" | "off">,
  res: Pick<ServerResponse, "once" | "off">,
  timeoutMs: number,
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  req.once("aborted", onAbort);
  res.once("close", onAbort);
  // A request can already be aborted before the handler runs; the events above
  // fired earlier and would never fire again, so check the current state.
  if (
    (req as { aborted?: boolean }).aborted === true ||
    (res as { destroyed?: boolean }).destroyed === true
  ) {
    controller.abort();
  }
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(panelTimeoutMs(timeoutMs)),
  ]);
  return {
    signal,
    dispose() {
      req.off("aborted", onAbort);
      res.off("close", onAbort);
    },
  };
}

function isLoopback(req: IncomingMessage): boolean {
  const raw = req.socket.remoteAddress ?? "";
  const address = raw.startsWith("::ffff:") ? raw.slice(7) : raw;
  return address === "::1" || address === "127.0.0.1" || address.startsWith("127.");
}

/** Only the loopback names the panel is served from are valid Host values. */
function isAllowedHost(req: IncomingMessage): boolean {
  const raw = req.headers.host?.trim().toLowerCase();
  if (!raw) return false;
  const host = raw.startsWith("[") ? raw.slice(0, raw.indexOf("]") + 1) : raw.replace(/:\d+$/u, "");
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
    return true;
  }
  const octets = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host);
  return octets !== null && octets.slice(1).every((part) => Number(part) <= 255);
}

const DESKTOP_MARKER = "x-dsh-env-desktop";

function isSameOrigin(req: IncomingMessage, requireOrigin = false): boolean {
  const origin = req.headers.origin;
  if (!origin) {
    if (!requireOrigin) return true;
    // DSH Desktop's dsh-app:// protocol drops Origin and Sec-Fetch-* while
    // forwarding. The panel adds this custom marker, which cross-site forms
    // and no-cors fetches cannot set. Loopback and Host checks still run first.
    return req.headers[DESKTOP_MARKER] === "1";
  }
  try {
    const parsed = new URL(origin);
    // DSH Desktop loads panels from its dsh-app://app scheme. If a host
    // preserves the Origin, its host is "app" rather than the loopback Host.
    // Accept only that exact scheme; non-loopback Hosts and cross-site
    // fetches are still rejected.
    const desktopAppOrigin = parsed.protocol === "dsh-app:" && parsed.host === "app";
    if (!desktopAppOrigin && parsed.host !== req.headers.host) return false;
  } catch {
    return false;
  }
  const fetchSite = req.headers["sec-fetch-site"];
  return !fetchSite || fetchSite === "same-origin" || fetchSite === "none";
}

export function guard(
  req: IncomingMessage,
  res: ServerResponse,
  method: "GET" | "POST",
  config: Config,
): boolean {
  const requireOrigin = method === "POST";
  if (!isLoopback(req) || !isAllowedHost(req) || !isSameOrigin(req, requireOrigin)) {
    json(res, 403, {
      ok: false,
      error: { code: "E_FORBIDDEN", message: "loopback only" },
    });
    return false;
  }
  if (req.method !== method) {
    json(res, 405, {
      ok: false,
      error: { code: "E_METHOD", message: `method not allowed: ${req.method}` },
    });
    return false;
  }
  if (method === "POST") {
    const rawType = req.headers["content-type"];
    const type = (Array.isArray(rawType) ? rawType[0] : rawType) ?? "";
    if (!type.toLowerCase().startsWith("application/json")) {
      json(res, 415, {
        ok: false,
        error: { code: "E_CONTENT_TYPE", message: "application/json required" },
      });
      return false;
    }
    const length = Number(req.headers["content-length"] ?? "0");
    if (Number.isFinite(length) && length > panelBodyLimit(config.maxBodyBytes)) {
      json(res, 413, { ok: false, error: { code: "E_TOO_LARGE", message: "body too large" } });
      return false;
    }
  }
  return true;
}

export async function readBody(req: IncomingMessage, max: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > max) throw new BodyTooLargeError("body too large");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function scopeOf(value: string | null): string {
  if (!value) return "project";
  if (SCOPE_DEFS.some((scope) => scope.id === value)) return value;
  if (isNamedProjectScope(value)) return value;
  return "project";
}

/** Project scopes are addressable as `project:<name>`; reject path-shaped ids. */
export function isNamedProjectScope(value: string): boolean {
  if (!value.startsWith("project:") || value.length <= "project:".length || value.length > 200)
    return false;
  const name = value.slice("project:".length);
  for (const char of name) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f || '\\/:*?"<>|'.includes(char)) return false;
  }
  return true;
}

/** Invoke one of the plugin's registered tools by its wire name. */
export async function invokeTool(
  tools: ToolRegistry,
  toolName: string,
  args: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  if (!TOOL_NAMES.has(toolName)) {
    throw new EnvError(ErrorCode.valueInvalid, `tool is not exposed by the panel: ${toolName}`);
  }
  const tool = tools.get?.(toolName);
  if (!tool?.execute) {
    throw new EnvError(ErrorCode.stateInconsistent, `tool is not registered: ${toolName}`);
  }
  return tool.execute(args, {
    signal: signal ?? AbortSignal.timeout(60_000),
    callId: randomUUID(),
  });
}

export async function safeInvoke(
  tools: ToolRegistry,
  toolName: string,
  args: unknown,
  warnings: string[],
): Promise<Record<string, unknown>> {
  try {
    return (await invokeTool(tools, toolName, args)) as Record<string, unknown>;
  } catch (error) {
    warnings.push(`${toolName}: ${errorBody(error).message}`);
    return {};
  }
}
