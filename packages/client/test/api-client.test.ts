import { describe, expect, it, vi } from "vitest";
import { ApiError, abortableDelay, createApiClient } from "../src/client/api.js";
import { errorText } from "../src/client/types.js";
describe("api client", () => {
  type Call = { url: string; init?: RequestInit };

  function jsonResponse(data: unknown, etag?: string): Response {
    return new Response(JSON.stringify({ ok: true, data }), {
      status: 200,
      headers: etag ? { etag } : undefined,
    });
  }

  it("resolves the origin, scopes by session and revalidates ETag", async () => {
    const calls: Call[] = [];
    let status = 200;
    const api = createApiClient({
      base: () => "https://host.example/session/s-1/",
      fetch: async (input, init) => {
        calls.push({ url: String(input), init });
        return status === 304
          ? new Response(null, { status: 304 })
          : jsonResponse({ count: 2 }, '"v1"');
      },
    });
    await expect(api.request("/api/dsh-env/overview")).resolves.toEqual({ count: 2 });
    status = 304;
    await expect(api.request("/api/dsh-env/overview")).resolves.toEqual({ count: 2 });

    expect(calls[0]?.url).toBe("https://host.example/api/dsh-env/overview");
    const first = new Headers(calls[0]?.init?.headers);
    expect(first.get("x-dsh-env-session")).toBe("s-1");
    expect(first.get("x-dsh-env-desktop")).toBe("1");
    expect(new Headers(calls[1]?.init?.headers).get("if-none-match")).toBe('"v1"');
  });

  it("posts tool calls and clears the read cache after a write", async () => {
    const calls: Call[] = [];
    const api = createApiClient({
      base: () => "https://host.example/",
      fetch: async (input, init) => {
        calls.push({ url: String(input), init });
        return jsonResponse({ ok: true }, '"v1"');
      },
    });
    await api.request("/api/dsh-env/overview");
    const controller = new AbortController();
    await expect(
      api.callTool("env_list", { scope: "user" }, { signal: controller.signal }),
    ).resolves.toEqual({ ok: true });
    await api.request("/api/dsh-env/overview");

    const post = calls[1]!;
    expect(post.url).toBe("https://host.example/api/dsh-env/tool");
    expect(post.init?.method).toBe("POST");
    expect(post.init?.signal).toBe(controller.signal);
    expect(new Headers(post.init?.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(post.init?.body))).toEqual({
      name: "env_list",
      args: { scope: "user" },
    });
    // The next GET must not revalidate a cache entry invalidated by the POST.
    expect(new Headers(calls[2]?.init?.headers).has("if-none-match")).toBe(false);
  });

  it("clears cached reads before waking subscribers after a write", async () => {
    const calls: Call[] = [];
    let listenerRequest: Promise<unknown> | undefined;
    const api = createApiClient({
      base: () => "https://host.example/",
      fetch: async (input, init) => {
        calls.push({ url: String(input), init });
        return jsonResponse({ revision: calls.length }, `"v${calls.length}"`);
      },
    });
    await api.request("/api/dsh-env/overview");
    const unsubscribe = api.subscribeChanges(() => {
      listenerRequest ??= api.request("/api/dsh-env/overview");
    });
    await api.callTool("env_set", { scope: "user", key: "A", value: "1" });
    await listenerRequest;
    const overviewCalls = calls.filter((call) => call.url.endsWith("/api/dsh-env/overview"));
    expect(overviewCalls).toHaveLength(2);
    // The listener runs inside notifyChanged, so its request must already see
    // an empty cache rather than revalidating the pre-write ETag.
    expect(new Headers(overviewCalls[1]?.init?.headers).has("if-none-match")).toBe(false);
    unsubscribe();
  });

  it("forwards an abort signal and normalizes malformed responses", async () => {
    const calls: Call[] = [];
    const api = createApiClient({
      base: () => "https://host.example/",
      fetch: async (input, init) => {
        calls.push({ url: String(input), init });
        return new Response("not json", { status: 200 });
      },
    });
    const controller = new AbortController();
    await expect(api.request("/api/x", { signal: controller.signal })).rejects.toThrow("非 JSON");
    expect(calls[0]?.init?.signal).toBe(controller.signal);
  });

  it("wakes subscribers after writes but not after polling reads", async () => {
    const api = createApiClient({
      base: () => "https://host.example/",
      fetch: async () =>
        new Response(JSON.stringify({ ok: true, data: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    let changes = 0;
    const unsubscribe = api.subscribeChanges(() => {
      changes += 1;
    });
    await api.callTool("env_list", { scope: "project" });
    await api.callTool("runtime_job", { action: "get", jobId: "j1" });
    await api.callTool("runtime_versions", { runtimeId: "node" });
    await api.callTool("env_terminal", { action: "read" });
    await api.callTool("env_terminal", { action: "sample" });
    expect(changes).toBe(0);
    await api.callTool("env_terminal", { action: "configure", samplingEnabled: true });
    expect(changes).toBe(1);
    await api.callTool("env_set", { scope: "project", key: "A", value: "1" });
    expect(changes).toBe(2);
    unsubscribe();
  });

  it("wakes subscribers from a cross-process SSE event and closes the stream", async () => {
    const listeners = new Map<string, () => void>();
    const source = {
      addEventListener(name: string, listener: () => void) {
        listeners.set(name, listener);
      },
      close: vi.fn(),
    };
    const api = createApiClient({
      base: () => "https://host.example/",
      fetch: async () => new Response(JSON.stringify({ ok: true, data: {} }), { status: 200 }),
      eventSource: () => source as unknown as EventSource,
    });
    let changes = 0;
    const unsubscribe = api.subscribeChanges(() => {
      changes += 1;
    });
    listeners.get("changed")?.();
    expect(changes).toBe(1);
    unsubscribe();
    expect(source.close).toHaveBeenCalled();
  });

  it("falls back to the JSON long poll when EventSource cannot open", async () => {
    const urls: string[] = [];
    let release: (() => void) | undefined;
    const stalled = new Promise<Response>((resolve) => {
      release = () =>
        resolve(
          new Response(JSON.stringify({ ok: true, data: { changed: false, cursor: 1 } }), {
            status: 200,
          }),
        );
    });
    const api = createApiClient({
      base: () => "https://host.example/",
      pollFallback: true,
      eventSource: () => {
        throw new Error("dsh-app:// has no EventSource");
      },
      fetch: async (input) => {
        urls.push(String(input));
        if (urls.length === 1) {
          return new Response(
            JSON.stringify({ ok: true, data: { changed: true, cursor: 1, reset: false } }),
            { status: 200 },
          );
        }
        return stalled;
      },
    });
    let changes = 0;
    const unsubscribe = api.subscribeChanges(() => {
      changes += 1;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(changes).toBe(1);
    expect(urls[0]).toContain("/api/dsh-env/changes?cursor=0");
    unsubscribe();
    release?.();
  });

  it("backs off after a failed change poll instead of spinning", async () => {
    let calls = 0;
    const api = createApiClient({
      base: () => "https://host.example/",
      pollFallback: true,
      eventSource: () => {
        throw new Error("no EventSource");
      },
      fetch: async () => {
        calls += 1;
        throw new Error("offline");
      },
    });
    const unsubscribe = api.subscribeChanges(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls).toBe(1);
    unsubscribe();
  });

  it("treats a cleanly closed change feed as retryable, not a tight loop", async () => {
    let calls = 0;
    const api = createApiClient({
      base: () => "https://host.example/",
      pollFallback: true,
      eventSource: () => {
        throw new Error("no EventSource");
      },
      fetch: async () => {
        calls += 1;
        return new Response(
          JSON.stringify({ ok: true, data: { changed: false, closed: true, cursor: 0 } }),
          { status: 200 },
        );
      },
    });
    const unsubscribe = api.subscribeChanges(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls).toBe(1);
    unsubscribe();
  });

  it("removes retry delay listeners on timeout and abort", async () => {
    const added: Array<() => void> = [];
    const removed: Array<() => void> = [];
    const signal = {
      aborted: false,
      addEventListener: (_event: string, listener: () => void) => added.push(listener),
      removeEventListener: (_event: string, listener: () => void) => removed.push(listener),
    } as unknown as AbortSignal;
    await abortableDelay(5, signal);
    expect(added).toHaveLength(1);
    expect(removed).toHaveLength(1);

    added.length = 0;
    removed.length = 0;
    const pending = abortableDelay(60_000, signal);
    expect(added).toHaveLength(1);
    added[0]!();
    await pending;
    expect(removed).toHaveLength(1);

    added.length = 0;
    const already = { ...signal, aborted: true };
    await abortableDelay(60_000, already as unknown as AbortSignal);
    expect(added).toHaveLength(0);
  });

  it("surfaces the server error message and non-object payloads", async () => {
    const errorApi = createApiClient({
      base: () => "https://host.example/",
      fetch: async () =>
        new Response(JSON.stringify({ ok: false, error: { message: "拒绝访问" } }), {
          status: 200,
        }),
    });
    await expect(errorApi.request("/api/x")).rejects.toThrow("拒绝访问");

    const detailApi = createApiClient({
      base: () => "https://host.example/",
      fetch: async () =>
        new Response(
          JSON.stringify({
            ok: false,
            error: {
              code: "E_STATE_INCONSISTENT",
              message: "configuration conflict",
              details: { conflicts: [{ path: "sources.node[mirror].url" }] },
            },
          }),
          { status: 409 },
        ),
    });
    await expect(detailApi.request("/api/x")).rejects.toMatchObject({
      code: "E_STATE_INCONSISTENT",
      details: { conflicts: [{ path: "sources.node[mirror].url" }] },
    });

    const arrayApi = createApiClient({
      base: () => "https://host.example/",
      fetch: async () => new Response(JSON.stringify([1, 2]), { status: 200 }),
    });
    await expect(arrayApi.request("/api/x")).rejects.toThrow("非对象");
  });

  it("preserves trace ids from API errors and keeps code/trace in errorText", async () => {
    const errorApi = createApiClient({
      base: () => "https://host.example/",
      fetch: async () =>
        new Response(
          JSON.stringify({
            ok: false,
            error: {
              code: "E_UNSAFE_WRITE",
              message: "protected key refused",
              details: { field: "PATH", traceId: "9f3c2a1b" },
            },
          }),
          { status: 400 },
        ),
    });
    let caught: unknown;
    try {
      await errorApi.request("/api/x");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect(caught).toMatchObject({
      code: "E_UNSAFE_WRITE",
      details: { field: "PATH", traceId: "9f3c2a1b" },
      traceId: "9f3c2a1b",
    });
    expect(errorText(caught)).toBe("protected key refused [E_UNSAFE_WRITE, trace 9f3c2a1b]");
    // Formatting is idempotent for already-decorated messages.
    expect(errorText(new Error(errorText(caught)))).toBe(errorText(caught));
    expect(errorText(new Error("plain"))).toBe("plain");
  });
});
