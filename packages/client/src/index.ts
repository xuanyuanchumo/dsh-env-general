import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import {
  configureSettings,
  liveConfig,
  EnvError,
  ErrorCode,
  createTraceId,
  isTraceId,
  sanitizeDiagnosticText,
  type CoreHealthView,
  type FailureAuditInput,
} from "dsh-env-core";
import { createChangeFeed, type ChangeFeed } from "./change-feed.js";

/** Plugin name used in logs. */
export const name = "dsh-env-client";

/** The panel needs the tool registry; the web server is optional for headless hosts. */
export const inject = ["tools"];

/** Behaviour switches for the browser bridge. */
export interface Config {
  enabled: boolean;
  maxBodyBytes: number;
  timeoutMs: number;
  /** Cross-process metadata poll interval for the SSE feed. */
  eventPollMs?: number;
  /** Poll interval while the filesystem watcher is unavailable. */
  eventFallbackPollMs?: number;
  /** First watcher retry delay; doubles up to 5 minutes. */
  eventWatchRetryMs?: number;
  /** Set false on filesystems where `fs.watch` is unreliable or costly. */
  eventWatch?: boolean;
  /** Idle SSE keep-alive interval. */
  eventHeartbeatMs?: number;
  /** Default long-poll window for hosts without `EventSource`. */
  eventWaitMs?: number;
}

/** Schemastery schema of {@link Config}. */
export const Config: Schema<Config> = Schema.object({
  enabled: Schema.boolean().default(true),
  maxBodyBytes: Schema.number()
    .default(262_144)
    .volatile()
    .description("Maximum JSON request body accepted by the panel bridge"),
  timeoutMs: Schema.number()
    .default(60_000)
    .volatile()
    .description("Abort a panel request after this many milliseconds"),
  eventPollMs: Schema.natural().default(750),
  eventFallbackPollMs: Schema.natural().default(250),
  eventWatchRetryMs: Schema.natural().default(30_000),
  eventWatch: Schema.boolean().default(true),
  eventHeartbeatMs: Schema.natural().default(15_000),
  eventWaitMs: Schema.natural().default(25_000),
}) as unknown as Schema<Config>;

const VERSION = (() => {
  try {
    return (
      (
        JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
          version?: string;
        }
      ).version ?? "0.0.0"
    );
  } catch {
    return "0.0.0";
  }
})();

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
function requestErrorStatus(error: unknown): number {
  return (error as { code?: unknown } | undefined)?.code === "E_TOO_LARGE" ? 413 : 400;
}

const SCOPE_DEFS = [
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

/** Minimal structural face of one registered tool. */
export interface ToolFace {
  execute?: (args: unknown, exec: unknown) => Promise<unknown>;
}

/** Minimal structural face of the tools service. */
export interface ToolRegistry {
  get?: (name: string) => ToolFace | undefined;
}

/** Optional face of the core service used for a merged, read-only view. */
export interface CoreFace {
  /** Effective data directory, including the service default. */
  dataDir?: string;
  /** Public core config; older hosts expose only `config.dataDir`. */
  config?: { dataDir?: string };
  resolve?: (
    scope: string,
    windows?: boolean,
  ) => Promise<{
    values: Record<string, { value: string; kind: string; secret: boolean; sources: string[] }>;
  }>;
  listScopes?: () => Promise<
    Array<{ id: string; kind: string; readOnly?: boolean; origin?: string }>
  >;
  /** Cheap first-paint count; avoids materialising every entry in summary mode. */
  count?: (scope: string) => Promise<{ scope: string; revision: number; total: number }>;
  machineWriteEnabled?: () => boolean;
  machineWriteAllowed?: () => boolean;
  setMachineWriteEnabled?: (enabled: boolean) => Promise<{ enabled: boolean }>;
  /**
   * Optional panel bridge: run one request under the host session named by
   * `X-DSH-Env-Session`. Older cores omit it and keep the global behavior.
   */
  runInSession?: <T>(id: string | undefined, run: () => T | Promise<T>) => Promise<T>;
  /**
   * Host capability report. Optional so the panel keeps serving a host whose
   * core predates the probe; health omits the field instead of failing.
   */
  hostContract?: () => unknown;
  /** Values-free engine health snapshot; optional for older cores. */
  healthSnapshot?: () => CoreHealthView;
  /** Append one values-free failure audit entry; optional for older cores. */
  recordFailure?: (input: FailureAuditInput) => unknown;
  /** Append one operational diagnostic event; optional for older cores. */
  recordDiagnostic?: (input: {
    level?: "info" | "warn" | "error";
    event: string;
    source?: string;
    op?: string;
    traceId?: string;
    code?: string;
    scope?: string;
    keys?: readonly string[];
    message?: string;
  }) => unknown;
}

/** Optional face of the system provider used for capability checks. */
export interface SystemFace {
  isElevated?: () => Promise<boolean>;
  capabilities?: () => { platform?: string; writes?: string[] };
  /** Values-free elevation report; optional for older providers. */
  elevation?: () => Promise<ElevationView>;
  /** Values-free scan status; optional for older providers. */
  scanStatus?: (ids?: readonly string[]) => Promise<unknown>;
  /** Values-free safety posture; optional for older providers. */
  safetyReport?: () => Promise<SystemSafetyView>;
  /** Drop cached OS reads after a write or a sibling change. */
  invalidate?: () => void;
}

/** Structural copy of the system provider's safety report. */
export interface SystemSafetyView {
  platform?: string;
  guard?: string;
  protectedKeys?: string[];
  limits?: { maxValueBytes?: number; maxPathBytes?: number; warnPathBytes?: number };
  machineWritable?: boolean;
  elevated?: boolean;
  risk?: "ok" | "warn" | "high";
  hardening?: {
    snapshots?: boolean;
    snapshotEncryption?: boolean;
    snapshotRestore?: boolean;
    scopeLock?: boolean;
    linkDetection?: boolean;
    valueTypeWhitelist?: boolean;
    hijackOrder?: boolean;
  };
  snapshots?: { scope?: string; count?: number; latestAt?: string; latestRevision?: number }[];
  paths?: {
    scope?: string;
    present?: boolean;
    segments?: number;
    bytes?: number;
    risk?: "ok" | "warn" | "high";
    findings?: { code?: string; detail?: string }[];
  }[];
}

/** Structural copy of the system provider's elevation report. */
export interface ElevationView {
  platform?: string;
  mode?: "desktop" | "cli" | "unsupported";
  elevated?: boolean;
  appPath?: string;
  processName?: string;
  canRelaunch?: boolean;
  command?: string;
  reason?: string;
}

/** Values-free runtime health shape; mirrored structurally for old cores. */
export interface RuntimeHealthFace {
  status?: "ok" | "degraded" | string;
  persistenceFailure?: string;
  jobs?: { total?: number; running?: number; failed?: number; interrupted?: number };
}

/** Optional runtime control face used by the conflict resolver. */
interface RuntimeFace {
  /** Effective data directory, including the service default. */
  dataDir?: string;
  config?: { dataDir?: string };
  resolveConfigConflict?: (
    choices: Record<string, "mine" | "disk">,
  ) => Promise<{ resolved: string[] }>;
  discardConfigChanges?: () => Promise<void>;
  /** Values-free runtime persistence/job health; optional for older runtimes. */
  healthSnapshot?: () => RuntimeHealthFace;
}

/** One exact HTTP route accepted by the host web server. */
interface Route {
  kind: "exact";
  path: string;
  auth: "anonymous";
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void;
}

/** The optional web-server face the desktop/web host provides. */
interface WebServerFace {
  register?: (route: Route) => () => void;
}

function toolsOf(ctx: Context): ToolRegistry {
  return (
    (ctx as unknown as { tools?: ToolRegistry }).tools ??
    (ctx.get?.("tools", false) as ToolRegistry | undefined) ??
    {}
  );
}

function webServerOf(ctx: Context): WebServerFace | undefined {
  return (ctx.get?.("webServer", false) as WebServerFace | undefined) ?? undefined;
}

function coreOf(ctx: Context): CoreFace | undefined {
  return (ctx.get?.("envCore", false) as CoreFace | undefined) ?? undefined;
}

function systemOf(ctx: Context): SystemFace | undefined {
  return (ctx.get?.("envSystem", false) as SystemFace | undefined) ?? undefined;
}

function runtimeOf(ctx: Context): RuntimeFace | undefined {
  return (ctx.get?.("envRuntime", false) as RuntimeFace | undefined) ?? undefined;
}

function canonicalKey(key: string): string {
  return process.platform === "win32" ? key.toUpperCase() : key;
}

function applySecurityHeaders(res: ServerResponse): void {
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

function json(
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
function conditionalJson(req: IncomingMessage, res: ServerResponse, data: unknown): void {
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

function errorBody(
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

function guard(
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

async function readBody(req: IncomingMessage, max: number): Promise<string> {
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

function scopeOf(value: string | null): string {
  if (!value) return "project";
  if (SCOPE_DEFS.some((scope) => scope.id === value)) return value;
  if (isNamedProjectScope(value)) return value;
  return "project";
}

/** Project scopes are addressable as `project:<name>`; reject path-shaped ids. */
function isNamedProjectScope(value: string): boolean {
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

async function safeInvoke(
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

interface ScopeEntries {
  id: string;
  entries: Array<{ key: string; kind?: string; value?: string }>;
}

/**
 * Build the merged view for the selected scope. Values are read through the core
 * service so inherited keys keep their source chain; secret values are masked
 * before they cross the HTTP boundary.
 */
export async function buildEffectiveEntries(
  core: CoreFace | undefined,
  scope: string,
  lists: ScopeEntries[],
  warnings: string[],
): Promise<
  Array<{
    key: string;
    value: string;
    kind: string;
    secret: boolean;
    masked: boolean;
    sources: string[];
    owned: boolean;
    ref?: boolean;
  }>
> {
  if (!core?.resolve) return [];
  try {
    const resolved = await core.resolve(scope, process.platform === "win32");
    const display = new Map<string, string>();
    for (const list of lists) {
      for (const entry of list.entries) {
        if (!display.has(canonicalKey(entry.key))) display.set(canonicalKey(entry.key), entry.key);
      }
    }
    const selected = lists.find((list) => list.id === scope);
    const owned = new Set((selected?.entries ?? []).map((entry) => canonicalKey(entry.key)));
    return Object.entries(resolved.values)
      .map(([id, item]) => {
        const key = display.get(id) ?? id;
        const secret = item.secret === true;
        const ref = item.kind === "ref";
        return {
          key,
          value: secret ? "****" : ref ? `@${String(item.value ?? "")}` : String(item.value ?? ""),
          kind: item.kind || "string",
          secret,
          masked: secret,
          sources: Array.isArray(item.sources) ? item.sources : [],
          owned: owned.has(id),
          ref,
        };
      })
      .sort((left, right) => left.key.localeCompare(right.key));
  } catch (error) {
    warnings.push(`envCore.resolve: ${errorBody(error).message}`);
    return [];
  }
}

/** One cached overview keyed by scope + mode. */
interface OverviewCacheEntry {
  signature: string;
  data: Record<string, unknown>;
}

/** Build the first-paint payload consumed by the side panel. */
export async function buildOverview(
  tools: ToolRegistry,
  requestedScope: string,
  core?: CoreFace,
  options: {
    mode?: "full" | "summary";
    /** Zero-based row window of the selected scope's entries. */
    entriesOffset?: number;
    /** Maximum selected-scope entries in this response; defaults to the legacy 2000. */
    entriesLimit?: number;
    /** Zero-based window of the merged effective view. */
    effectiveOffset?: number;
    /** Maximum effective rows in this response; defaults to the legacy 2000. */
    effectiveLimit?: number;
    /** Set false to skip serializing the (potentially large) effective view. */
    includeEffective?: boolean;
    /** Optional per-route cache; reuses the body when scope revisions are unchanged. */
    cache?: Map<string, OverviewCacheEntry>;
    /** Panel session id; keeps two sessions from sharing one cached body. */
    session?: string;
    /**
     * Metadata stamp of `state.json`, `runtime.json` and the change marker.
     * Scope revisions cover env writes, but another host can change runtime
     * configuration, job history or the journal without touching them; the
     * stamp keeps the cached body from masking a cross-process change.
     */
    stamp?: string;
  } = {},
): Promise<Record<string, unknown>> {
  const summary = options.mode === "summary";
  const pageOffset = (value: number | undefined): number =>
    typeof value === "number" && Number.isFinite(value)
      ? Math.min(Math.max(0, Math.trunc(value)), 1_000_000)
      : 0;
  const pageLimit = (value: number | undefined): number =>
    typeof value === "number" && Number.isFinite(value)
      ? Math.min(Math.max(0, Math.trunc(value)), 2_000)
      : 2_000;
  const entriesOffset = pageOffset(options.entriesOffset);
  const entriesLimit = pageLimit(options.entriesLimit);
  const effectiveOffset = pageOffset(options.effectiveOffset);
  const effectiveLimit = pageLimit(options.effectiveLimit);
  const includeEffective = options.includeEffective !== false;
  let selectedScope = scopeOf(requestedScope);
  const warnings: string[] = [];
  let projectData: Record<string, unknown> = {};
  let currentProject: Record<string, unknown> = {};
  const namedProject = isNamedProjectScope(selectedScope);
  if (!summary || namedProject) {
    [projectData, currentProject] = await Promise.all([
      safeInvoke(tools, "env_project", { action: "list" }, warnings),
      safeInvoke(tools, "env_project", { action: "current" }, warnings),
    ]);
  }
  const knownProjects: Array<Record<string, unknown>> = Array.isArray(projectData.projects)
    ? (projectData.projects as Array<Record<string, unknown>>)
    : [];
  if (
    namedProject &&
    !knownProjects.some((row) => typeof row.id === "string" && row.id === selectedScope)
  ) {
    selectedScope = "project";
  }
  const readScope = async (id: string): Promise<Record<string, unknown>> => {
    if (summary && core?.count) {
      try {
        return (await core.count(id)) as unknown as Record<string, unknown>;
      } catch (error) {
        // Older or partially registered cores keep the tool fallback; the
        // warning is surfaced in the panel instead of failing first paint.
        warnings.push(`envCore.count: ${errorBody(error).message}`);
      }
    }
    return safeInvoke(tools, "env_list", { scope: id, limit: summary ? 0 : 2_000 }, warnings);
  };
  const lists: Array<{
    id: string;
    label: string;
    readOnly: boolean;
    revision: number;
    count: number;
    entries: ScopeEntries["entries"];
    truncated: boolean;
  }> = await Promise.all(
    SCOPE_DEFS.map(async (scope) => {
      const data = await readScope(scope.id);
      const entries = (Array.isArray(data.entries) ? data.entries : []) as ScopeEntries["entries"];
      return {
        id: scope.id,
        label: scope.label,
        readOnly: scope.readOnly,
        revision: typeof data.revision === "number" ? data.revision : 0,
        count: typeof data.total === "number" ? data.total : entries.length,
        entries,
        truncated: data.truncated === true,
      };
    }),
  );
  if (isNamedProjectScope(selectedScope)) {
    const data = await readScope(selectedScope);
    const entries = (Array.isArray(data.entries) ? data.entries : []) as ScopeEntries["entries"];
    const row = knownProjects.find((item) => item.id === selectedScope);
    lists.push({
      id: selectedScope,
      label: typeof row?.name === "string" ? String(row.name) : selectedScope,
      readOnly: false,
      revision: typeof data.revision === "number" ? data.revision : 0,
      count: typeof data.total === "number" ? data.total : entries.length,
      entries,
      truncated: data.truncated === true,
    });
  }
  const selected = lists.find((row) => row.id === selectedScope) ?? lists[lists.length - 1]!;
  const cacheKey = `${summary ? "summary" : "full"}:${selectedScope}:${options.session ?? ""}:${entriesOffset}:${entriesLimit}:${effectiveOffset}:${effectiveLimit}:${includeEffective ? 1 : 0}`;
  const signature =
    lists.map((row) => `${row.id}:${row.revision}:${row.count}`).join("|") +
    `|projects:${knownProjects.map((row) => String(row.id ?? "")).join(",")}` +
    `|documents:${options.stamp ?? ""}`;
  const cached = options.cache?.get(cacheKey);
  if (cached && cached.signature === signature) return cached.data;
  let runtimeData: Record<string, unknown> = {};
  let snapshotData: Record<string, unknown> = {};
  let diagnosticData: Record<string, unknown> = {};
  if (!summary) {
    [runtimeData, snapshotData, diagnosticData] = await Promise.all([
      safeInvoke(tools, "runtime_list", { scope: selectedScope }, warnings),
      // List every scope's snapshots so the Snapshots tab can switch between
      // "all" and the current scope; the overview metric filters by scope.
      safeInvoke(tools, "env_rollback", {}, warnings),
      safeInvoke(tools, "env_diagnose", { scope: selectedScope }, warnings),
    ]);
  }
  let journal: unknown[] = [];
  let journalTotal = 0;
  let jobs: unknown[] = [];
  let effective: Awaited<ReturnType<typeof buildEffectiveEntries>> = [];
  if (!summary) {
    const [journalData, jobData] = await Promise.all([
      safeInvoke(tools, "env_journal", { scope: selectedScope, limit: 20 }, warnings),
      safeInvoke(tools, "runtime_job", { action: "list" }, warnings),
    ]);
    journal = Array.isArray(journalData.records) ? journalData.records : [];
    journalTotal = typeof journalData.total === "number" ? journalData.total : 0;
    jobs = Array.isArray(jobData.jobs) ? jobData.jobs : [];
    if (typeof jobData.warning === "string" && jobData.warning) {
      warnings.push(jobData.warning);
    }
    effective = await buildEffectiveEntries(core, selectedScope, lists, warnings);
  }
  let scopeNodes: Array<{ id: string; kind: string; readOnly?: boolean; origin?: string }> = [];
  try {
    scopeNodes = (await core?.listScopes?.()) ?? [];
  } catch (error) {
    warnings.push(`envCore.listScopes: ${errorBody(error).message}`);
  }

  const effectivePage = summary
    ? []
    : effective.slice(effectiveOffset, effectiveOffset + effectiveLimit);
  const journalPage = summary
    ? []
    : journal.map((row) => {
        const record = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
        const keys = Array.isArray(record.keys)
          ? record.keys.filter((key) => typeof key === "string")
          : [];
        return {
          ...(record.seq !== undefined ? { seq: record.seq } : {}),
          ...(record.ts !== undefined ? { ts: record.ts } : {}),
          ...(record.op !== undefined ? { op: record.op } : {}),
          ...(record.scope !== undefined ? { scope: record.scope } : {}),
          ...(record.after !== undefined ? { after: record.after } : {}),
          ...(record.actor !== undefined ? { actor: record.actor } : {}),
          ...(record.result !== undefined ? { result: record.result } : {}),
          ...(Array.isArray(record.warnings) && record.warnings.length > 0
            ? { warnings: record.warnings }
            : {}),
          // The overview never needs the complete diff: a 2000-key import would
          // add hundreds of kilobytes to first paint. Keep a readable preview and
          // an explicit count; the audit tab reads the full records on demand.
          ...(keys.length > 0 ? { keys: keys.slice(0, 6) } : {}),
          keyCount: keys.length,
        };
      });
  const data: Record<string, unknown> = {
    version: VERSION,
    platform: process.platform,
    scopes: lists.map(({ entries: _entries, ...row }) => {
      const node = scopeNodes.find((item) => item.id === row.id);
      return { ...row, readOnly: node?.readOnly ?? row.readOnly };
    }),
    selectedScope,
    revision: selected.revision,
    partial: summary,
    entries: summary ? [] : selected.entries.slice(entriesOffset, entriesOffset + entriesLimit),
    entriesOffset,
    entriesLimit,
    entriesTotal: selected.count,
    entriesCap: selected.entries.length,
    effective: summary || !includeEffective ? undefined : effectivePage,
    effectiveOffset,
    effectiveLimit,
    effectiveCount: effective.length,
    effectiveTotal: effective.length,
    truncated: summary
      ? false
      : selected.truncated || entriesOffset + entriesLimit < selected.entries.length,
    runtimes: Array.isArray(runtimeData.runtimes) ? runtimeData.runtimes : [],
    jobs,
    projects: Array.isArray(projectData.projects) ? projectData.projects : [],
    activeProject:
      currentProject && typeof currentProject === "object" && "active" in currentProject
        ? currentProject.active
        : null,
    projectFile:
      currentProject && typeof currentProject === "object" && "file" in currentProject
        ? currentProject.file
        : null,
    snapshots: Array.isArray(snapshotData.snapshots) ? snapshotData.snapshots : [],
    diagnostics: Array.isArray(diagnosticData.diagnostics) ? diagnosticData.diagnostics : [],
    journal: journalPage,
    journalTotal,
    warnings,
  };
  // A payload built with warnings is not a complete snapshot: caching it would
  // pin a transient service/tool failure until the next write invalidated the
  // entry. Retry instead, so recovery is visible on the next panel refresh.
  if (options.cache && warnings.length === 0) {
    if (options.cache.size >= 12) {
      const oldest = options.cache.keys().next().value;
      if (oldest !== undefined && oldest !== cacheKey) options.cache.delete(oldest);
    }
    options.cache.set(cacheKey, { signature, data });
  }
  return data;
}

/** Build the PATH probe payload: saved selection plus the probed segments. */
export async function buildPaths(
  tools: ToolRegistry,
  options: { scope?: string; sources?: string[]; verify?: boolean; runtimeId?: string } = {},
): Promise<Record<string, unknown>> {
  const warnings: string[] = [];
  let scope = scopeOf(options.scope ?? null);
  if (isNamedProjectScope(scope)) {
    const projectData = await safeInvoke(tools, "env_project", { action: "list" }, warnings);
    const projects = Array.isArray(projectData.projects) ? projectData.projects : [];
    if (!projects.some((row) => (row as { id?: unknown }).id === scope)) scope = "project";
  }
  const settings = await safeInvoke(tools, "runtime_path_config", { action: "show" }, warnings);
  const probe = await safeInvoke(
    tools,
    "runtime_path_probe",
    {
      scope,
      sources: options.sources,
      verify: options.verify,
      runtimeIds: options.runtimeId ? [options.runtimeId] : undefined,
    },
    warnings,
  );
  const probeWarnings = Array.isArray(probe.warnings) ? (probe.warnings as string[]) : [];
  return {
    scope,
    settings: settings.settings ?? null,
    segments: Array.isArray(probe.segments) ? probe.segments : [],
    sources: Array.isArray(probe.sources) ? probe.sources : [],
    conflicts: Array.isArray(probe.conflicts) ? probe.conflicts : [],
    summary: probe.summary ?? null,
    platform: probe.platform ?? process.platform,
    warnings: [...warnings, ...probeWarnings],
  };
}

/** Domain names accepted by the status-only endpoint. */
const OS_DOMAIN_IDS = new Set(["process", "user", "sys", "volatile", "shell"]);

function statusDomainFilter(ids: string[] | undefined): {
  domains?: string[];
  rejected: string[];
} {
  if (!ids?.length) return { domains: undefined, rejected: [] };
  const domains: string[] = [];
  const rejected: string[] = [];
  for (const id of ids) {
    if (!OS_DOMAIN_IDS.has(id)) rejected.push(id);
    else if (!domains.includes(id)) domains.push(id);
  }
  return { domains, rejected };
}

/** Build the OS-domain inventory payload: domains, drift rows and warnings. */
export async function buildOsView(
  tools: ToolRegistry,
  options: {
    scope?: string;
    domains?: string[];
    /** Return only the values-free scan projection for the overview card. */
    statusOnly?: boolean;
    /** Force the tool read past the inventory cache. */
    refresh?: boolean;
    system?: SystemFace;
  } = {},
): Promise<Record<string, unknown>> {
  const warnings: string[] = [];
  const scope = scopeOf(options.scope ?? null);
  const readScan = async (domains: readonly string[] | undefined): Promise<unknown> =>
    options.system?.scanStatus === undefined
      ? null
      : await options.system.scanStatus(domains).catch((error: unknown) => {
          warnings.push(`envSystem.scanStatus: ${errorBody(error).message}`);
          return null;
        });
  if (options.statusOnly) {
    const filtered = statusDomainFilter(options.domains);
    if (filtered.rejected.length > 0) {
      warnings.push(`ignored unknown OS domains: ${filtered.rejected.join(", ")}`);
    }
    return {
      scope,
      platform: process.platform,
      // An explicitly empty/invalid selection must not silently fall back to
      // every domain: that would scan more than the caller asked for.
      scan: filtered.domains?.length === 0 ? null : await readScan(filtered.domains),
      warnings,
    };
  }
  const args: Record<string, unknown> = { action: "read", scope };
  if (options.refresh === true) args.refresh = true;
  // Only send domains when the caller narrowed the set: an explicit `undefined`
  // property can trip host-side argument validation.
  if (options.domains && options.domains.length > 0) args.domains = options.domains;
  const data = await safeInvoke(tools, "env_os", args, warnings);
  const safety =
    options.system?.safetyReport === undefined
      ? null
      : await options.system.safetyReport().catch((error: unknown) => {
          warnings.push(`envSystem.safetyReport: ${errorBody(error).message}`);
          return null;
        });
  return {
    scope,
    platform: data.platform ?? process.platform,
    domains: Array.isArray(data.domains) ? data.domains : [],
    rows: Array.isArray(data.rows) ? data.rows : [],
    summary: data.summary ?? null,
    osDuplicates: Array.isArray(data.osDuplicates) ? data.osDuplicates : [],
    safety,
    scan: await readScan(options.domains),
    warnings,
  };
}

/**
 * Metadata stamp of the durable documents plus core's change marker. It
 * deliberately uses size and mtime, never content: the overview cache only
 * needs to notice that *some* writer changed a file, not what it holds.
 */
async function documentStamp(dataDir: string | undefined): Promise<string> {
  if (!dataDir) return "";
  const names = ["state.json", "runtime.json", ".dsh-env-change.json"];
  const parts = await Promise.all(
    names.map(async (name) => {
      try {
        const info = await stat(join(dataDir, name));
        return `${name}:${info.mtimeMs}:${info.size}`;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        return `${name}:${code === "ENOENT" ? "-" : "error"}`;
      }
    }),
  );
  return parts.join("|");
}

/** Human-only machine-write status. The opt-in lives in the current process. */
async function buildMachineStatus(ctx: Context): Promise<Record<string, unknown>> {
  const core = coreOf(ctx);
  const system = systemOf(ctx);
  const panel = core?.machineWriteEnabled?.() === true;
  let elevation: ElevationView | undefined;
  try {
    elevation = await system?.elevation?.();
  } catch {
    elevation = undefined;
  }
  let elevated = elevation?.elevated === true;
  if (elevation?.elevated === undefined) {
    try {
      elevated = (await system?.isElevated?.()) === true;
    } catch {
      elevated = false;
    }
  }
  const platform = system?.capabilities?.()?.platform ?? process.platform;
  const supported =
    platform === "win32" &&
    typeof core?.setMachineWriteEnabled === "function" &&
    typeof system?.isElevated === "function";
  return {
    enabled: panel,
    panel,
    elevated,
    platform,
    supported,
    ...(elevation
      ? {
          mode: elevation.mode,
          appPath: elevation.appPath,
          processName: elevation.processName,
          canRelaunch: elevation.canRelaunch === true,
          command: elevation.command,
          reason: elevation.reason,
        }
      : {}),
  };
}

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
            name,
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
