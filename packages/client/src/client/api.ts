/**
 * Browser HTTP seam for the panel.
 *
 * Transport concerns (origin resolution, session headers, ETag revalidation,
 * cache invalidation, envelope parsing) stay out of React components. The
 * composition root creates one client per panel instance; tests can inject a
 * base URL and a fetch implementation without touching `document`.
 * @module dsh-env-client/api
 */

/** Minimal fetch surface so tests and host adapters can replace it. */
export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  /** Page base URL. Defaults to `document.baseURI` when called in a browser. */
  base?: () => string;
  /** Fetch implementation. Defaults to `globalThis.fetch`. */
  fetch?: FetchLike;
  /** EventSource factory; defaults to the browser constructor outside tests/SSR. */
  eventSource?: (url: string) => EventSource;
}

export interface ApiClient {
  request: <T = unknown>(path: string, init?: RequestInit) => Promise<T>;
  callTool: <T = unknown>(
    name: string,
    args?: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ) => Promise<T>;
  /** Observe successful panel writes, including writes from another panel. */
  subscribeChanges(listener: () => void): () => void;
}

interface ApiEnvelope {
  ok?: boolean;
  error?: { code?: string; message?: string; details?: unknown };
  data?: unknown;
}

/** Browser API failure that preserves the server's stable code and details. */
export class ApiError extends Error {
  readonly code?: string;
  readonly details?: unknown;

  constructor(message: string, code?: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.details = details;
  }
}

/** Resolve an API path against the app origin, never the current route. */
export function apiUrl(path: string, base: string): string {
  return new URL(path.startsWith("/") ? path : `/${path}`, base).toString();
}

/**
 * Read the DSH session id from a `/session/<id>` page. The API itself stays
 * origin-relative; this id travels in a custom header so the server can pick
 * the matching session instead of the panel-wide last activation.
 */
export function sessionIdFromBase(base: string): string | undefined {
  try {
    const match = /\/session\/([^/?#]+)/u.exec(new URL(base).pathname);
    if (!match) return undefined;
    const id = decodeURIComponent(match[1]!);
    return id.length > 0 && id.length <= 128 ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Pure reads. `env_project` and `runtime_job` are mixed and checked separately.
 * Keeping this list conservative matters: waking every panel after a poll would
 * turn version/audit refreshes into a reload storm.
 */
const READ_TOOLS = new Set([
  "env_diagnose",
  "env_diff",
  "env_export",
  "env_get",
  "env_journal",
  "env_list",
  "env_os",
  "env_vault_list",
  "runtime_check_updates",
  "runtime_versions",
  "source_list",
  "source_test",
]);

function isWriteTool(name: string, args?: Record<string, unknown>): boolean {
  if (READ_TOOLS.has(name)) return false;
  if (name === "env_project") {
    const action = String(args?.action ?? "");
    return ["bind", "activate", "deactivate"].includes(action);
  }
  if (name === "runtime_job") {
    const action = String(args?.action ?? "list");
    return action !== "get" && action !== "list";
  }
  if (name === "runtime_lockfile") {
    return args?.action === "apply" ? args?.apply === true : args?.write === true;
  }
  return true;
}

/**
 * Build a transport client with a per-instance response cache. GET responses
 * with an ETag are revalidated by the next request; any successful write
 * clears the cache because it may change any read model.
 */
export function createApiClient(options: ApiClientOptions = {}): ApiClient {
  const cache = new Map<string, { etag: string; data: unknown }>();
  const base = options.base ?? (() => document.baseURI);
  const fetchImpl: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const listeners = new Set<() => void>();
  let channel: BroadcastChannel | undefined;
  let events: EventSource | undefined;
  let eventsOpened = false;
  let lastLocalWriteAt = 0;
  const channelName = "dsh-env-panel-changes";

  function emitChange(): void {
    for (const listener of listeners) listener();
  }

  function ensureChannel(): BroadcastChannel | undefined {
    if (channel) return channel;
    if (typeof BroadcastChannel !== "function") return undefined;
    try {
      channel = new BroadcastChannel(channelName);
      // Node's BroadcastChannel has unref(); the DOM type does not declare it.
      (channel as BroadcastChannel & { unref?: () => void }).unref?.();
      channel.onmessage = (event: MessageEvent) => {
        if ((event.data as { type?: unknown } | null)?.type !== "changed") return;
        emitChange();
      };
      return channel;
    } catch {
      // A partial browser shim may expose the constructor but deny the channel.
      return undefined;
    }
  }

  /**
   * Cross-process signal. EventSource sends no custom headers, so the stream is
   * intentionally session-free: it only says "something changed" and every
   * panel re-reads through its normal session-scoped requests.
   */
  function ensureEvents(): EventSource | undefined {
    if (events) return events;
    if (!options.eventSource && typeof document === "undefined") return undefined;
    if (!options.eventSource && typeof EventSource !== "function") return undefined;
    try {
      const source = options.eventSource
        ? options.eventSource(apiUrl("api/dsh-env/events", base()))
        : new EventSource(apiUrl("api/dsh-env/events", base()));
      source.addEventListener("changed", () => {
        // A local write already woke panels immediately; avoid a second reload
        // when the file watcher notices the same save.
        if (Date.now() - lastLocalWriteAt < 1_500) return;
        emitChange();
      });
      source.addEventListener("open", () => {
        // Reconnected after a dropped stream: a change may have been missed.
        if (eventsOpened) emitChange();
        eventsOpened = true;
      });
      events = source;
      return source;
    } catch {
      // `dsh-app://` or a restricted WebView may reject EventSource; local
      // BroadcastChannel notifications still work.
      return undefined;
    }
  }

  function closeEvents(): void {
    events?.close();
    events = undefined;
    eventsOpened = false;
  }

  /** Wake this panel and sibling panels after a successful write. */
  function notifyChanged(): void {
    lastLocalWriteAt = Date.now();
    emitChange();
    if (listeners.size > 0) ensureChannel()?.postMessage({ type: "changed" });
  }

  async function request<T = unknown>(path: string, init?: RequestInit): Promise<T> {
    const baseUrl = base();
    const url = apiUrl(path, baseUrl);
    const method = (init?.method ?? "GET").toUpperCase();
    const session = sessionIdFromBase(baseUrl);
    // A panel page lives under `/session/<id>`; the API stays at the origin,
    // so the session marker must travel as a header to keep the cache and
    // project resolution scoped to this session.
    const cacheKey = session ? `${url}#${session}` : url;
    const cached = method === "GET" ? cache.get(cacheKey) : undefined;
    const headers = new Headers(init?.headers);
    // DSH Desktop's dsh-app:// protocol drops Origin and Sec-Fetch-* headers
    // while forwarding. This marker is a custom header, so a cross-site form
    // or no-cors fetch cannot set it; the server still requires loopback.
    if (!headers.has("x-dsh-env-desktop")) headers.set("x-dsh-env-desktop", "1");
    if (session && !headers.has("x-dsh-env-session")) {
      headers.set("x-dsh-env-session", session);
    }
    if (cached && !headers.has("if-none-match")) headers.set("if-none-match", cached.etag);
    const response = await fetchImpl(url, {
      cache: "no-store",
      ...init,
      headers,
    });
    if (response.status === 304 && cached) return cached.data as T;
    let body: ApiEnvelope;
    try {
      const parsed: unknown = await response.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(`接口返回了非对象内容（HTTP ${response.status}）`);
      }
      body = parsed as ApiEnvelope;
    } catch (reason) {
      if (reason instanceof Error && reason.message.startsWith("接口返回了非对象内容")) {
        throw reason;
      }
      throw new Error(`接口返回了非 JSON 内容（HTTP ${response.status}）`);
    }
    if (!response.ok || body?.ok === false) {
      throw new ApiError(
        body?.error?.message || `请求失败（HTTP ${response.status}）`,
        body?.error?.code,
        body?.error?.details,
      );
    }
    const etag = response.headers.get("etag");
    if (method === "GET" && etag) cache.set(cacheKey, { etag, data: body.data });
    return body.data as T;
  }

  async function callTool<T = unknown>(
    name: string,
    args?: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<T> {
    try {
      const result = await request<T>("api/dsh-env/tool", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, args }),
        signal: options?.signal,
      });
      if (isWriteTool(name, args)) notifyChanged();
      return result;
    } finally {
      // A write may have reached the server even when the response is an error
      // or malformed; never keep a read model from before the attempt.
      cache.clear();
    }
  }

  function subscribeChanges(listener: () => void): () => void {
    listeners.add(listener);
    ensureChannel();
    ensureEvents();
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        closeEvents();
        channel?.close();
        channel = undefined;
      }
    };
  }

  return { request, callTool, subscribeChanges };
}
