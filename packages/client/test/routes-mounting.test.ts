import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";

import { apply, createRoutes, requestAbortSignal } from "../src/index.js";
import { call, config, jsonBody, request, tools } from "./routes-support.js";
describe("panel mounting", () => {
  it("registers nine exact routes and disposes them", () => {
    const register = vi.fn((route: { path: string }) => () => route);
    const disposed: unknown[] = [];
    const fake = {
      tools,
      get: (name: string) =>
        name === "webServer"
          ? { register: (route: { path: string }) => register(route) }
          : undefined,
      effect: (factory: () => () => void) => {
        disposed.push(factory());
      },
    };
    apply(fake as unknown as Context, config);
    expect(register.mock.calls.map(([route]) => route.path)).toEqual([
      "/api/dsh-env/health",
      "/api/dsh-env/machine",
      "/api/dsh-env/overview",
      "/api/dsh-env/paths",
      "/api/dsh-env/os",
      "/api/dsh-env/tool",
      "/api/dsh-env/changes",
      "/api/dsh-env/events",
      "/api/dsh-env/conflict",
    ]);
    expect(disposed).toHaveLength(1);
    (disposed[0] as () => void)();
  });

  it("opens an SSE change stream with security and no-cache headers", async () => {
    const routes = createRoutes({ tools } as unknown as Context, config);
    const events = routes.find((route) => route.path === "/api/dsh-env/events")!;
    const res = await call(
      events,
      request({ url: "/api/dsh-env/events", headers: { host: "127.0.0.1" } }),
    );
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");
    expect(res.headers["cache-control"]).toContain("no-cache");
    expect(res.body).toContain("event: ready");
  });

  it("streams a changed event when a watched document changes", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-sse-"));
    const lifecycle = new AbortController();
    const context = {
      tools,
      get: (name: string) => (name === "envRuntime" ? { config: { dataDir } } : undefined),
    } as unknown as Context;
    const routes = createRoutes(
      context,
      { ...config, eventPollMs: 100, eventHeartbeatMs: 1_000 },
      lifecycle.signal,
    );
    const events = routes.find((route) => route.path === "/api/dsh-env/events")!;
    const res = await call(
      events,
      request({ url: "/api/dsh-env/events", headers: { host: "127.0.0.1" } }),
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    await writeFile(join(dataDir, "state.json"), '{"revision":2}\n');
    await new Promise((resolve) => setTimeout(resolve, 260));
    expect(res.body).toContain("event: changed");
    lifecycle.abort();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("answers a long poll when a watched document moves", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-changes-"));
    const lifecycle = new AbortController();
    const context = {
      tools,
      get: (name: string) => (name === "envRuntime" ? { config: { dataDir } } : undefined),
    } as unknown as Context;
    const routes = createRoutes(
      context,
      { ...config, eventPollMs: 100, eventWaitMs: 2_000 },
      lifecycle.signal,
    );
    const changes = routes.find((route) => route.path === "/api/dsh-env/changes")!;
    const pending = call(changes, request({ url: "/api/dsh-env/changes?cursor=0&timeoutMs=600" }));
    await new Promise((resolve) => setTimeout(resolve, 80));
    await writeFile(join(dataDir, "state.json"), '{"revision":2}\n');
    const res = await pending;
    const body = jsonBody(res) as {
      ok: boolean;
      data: {
        changed: boolean;
        cursor: number;
        revision: number;
        reset: boolean;
        watch: string;
        watchRetries: number;
        watchNextRetryAt: number | null;
      };
    };
    expect(body.ok).toBe(true);
    expect(body.data.changed).toBe(true);
    expect(body.data.reset).toBe(false);
    expect(body.data.cursor).toBeGreaterThan(0);
    expect(["watch", "poll"]).toContain(body.data.watch);
    expect(typeof body.data.watchRetries).toBe("number");
    expect(
      body.data.watchNextRetryAt === null || typeof body.data.watchNextRetryAt === "number",
    ).toBe(true);
    lifecycle.abort();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("wakes a long poll from the in-process env/changed bus", async () => {
    let handler: (() => void) | undefined;
    let off: (() => boolean) | undefined;
    const context = {
      tools,
      get: () => undefined,
      on: (name: string, listener: () => void) => {
        if (name === "env/changed") handler = listener;
        off = () => true;
        return off;
      },
    };
    const routes = createRoutes(context as unknown as Context, {
      ...config,
      eventWaitMs: 2_000,
    });
    const changes = routes.find((route) => route.path === "/api/dsh-env/changes")!;
    const pending = call(changes, request({ url: "/api/dsh-env/changes?cursor=0&timeoutMs=600" }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    handler?.();
    const body = jsonBody(await pending) as {
      data: { changed: boolean; cursor: number; revision: number };
    };
    expect(body.data).toMatchObject({ changed: true, cursor: 1, revision: 1 });
    expect(typeof off).toBe("function");
  });

  it("rebuilds the feed when the effective data directory changes", async () => {
    let dir = join(tmpdir(), "dsh-env-dir-a");
    const context = {
      tools,
      get: (name: string) => (name === "envRuntime" ? { dataDir: dir } : undefined),
    };
    const routes = createRoutes(context as unknown as Context, config);
    const changes = routes.find((route) => route.path === "/api/dsh-env/changes")!;
    const first = await call(
      changes,
      request({ url: "/api/dsh-env/changes?cursor=9&timeoutMs=200" }),
    );
    expect(jsonBody(first)).toMatchObject({ ok: true, data: { reset: true } });
    dir = join(tmpdir(), "dsh-env-dir-b");
    const second = await call(
      changes,
      request({ url: "/api/dsh-env/changes?cursor=9&timeoutMs=200" }),
    );
    expect(jsonBody(second)).toMatchObject({ ok: true, data: { reset: true } });
  });

  it("closes a feed created after its lifecycle already aborted", async () => {
    let disposed = 0;
    const context = {
      tools,
      get: () => undefined,
      on: () => () => {
        disposed += 1;
        return true;
      },
    };
    const lifecycle = new AbortController();
    lifecycle.abort();
    const routes = createRoutes(context as unknown as Context, config, lifecycle.signal);
    const changes = routes.find((route) => route.path === "/api/dsh-env/changes")!;
    const res = await call(
      changes,
      request({ url: "/api/dsh-env/changes?cursor=9&timeoutMs=200" }),
    );
    expect(jsonBody(res)).toMatchObject({ ok: true, data: { closed: true } });
    expect(disposed).toBe(1);
  });

  it("disposes the env/changed listener when the lifecycle aborts later", async () => {
    let handler: (() => void) | undefined;
    let disposed = 0;
    const context = {
      tools,
      get: () => undefined,
      on: (name: string, listener: () => void) => {
        if (name === "env/changed") handler = listener;
        return () => {
          disposed += 1;
          return true;
        };
      },
    };
    const lifecycle = new AbortController();
    const routes = createRoutes(context as unknown as Context, config, lifecycle.signal);
    const changes = routes.find((route) => route.path === "/api/dsh-env/changes")!;
    await call(changes, request({ url: "/api/dsh-env/changes?cursor=9&timeoutMs=200" }));
    expect(disposed).toBe(0);
    lifecycle.abort();
    expect(disposed).toBe(1);
    expect(typeof handler).toBe("function");
    handler?.();
  });

  it("resets a cursor ahead of this process and rejects a negative cursor", async () => {
    const routes = createRoutes({ tools } as unknown as Context, config);
    const changes = routes.find((route) => route.path === "/api/dsh-env/changes")!;
    const ahead = await call(
      changes,
      request({ url: "/api/dsh-env/changes?cursor=9&timeoutMs=500" }),
    );
    expect(jsonBody(ahead)).toMatchObject({
      ok: true,
      data: { changed: true, reset: true, revision: 0 },
    });
    const invalid = await call(changes, request({ url: "/api/dsh-env/changes?cursor=-1" }));
    expect(invalid.statusCode).toBe(400);
    const fractional = await call(changes, request({ url: "/api/dsh-env/changes?cursor=1.5" }));
    expect(fractional.statusCode).toBe(400);
  });

  it("invalidates the overview cache when runtime.json changes", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-stamp-"));
    let runtimeVersion = 1;
    const localTools = {
      get(name: string) {
        if (name === "env_list") {
          return { execute: async () => ({ revision: 5, entries: [], total: 0 }) };
        }
        if (name === "env_project") {
          return {
            execute: async (args: { action?: string }) =>
              args?.action === "list" ? { projects: [] } : {},
          };
        }
        if (name === "runtime_list") {
          return { execute: async () => ({ runtimes: [{ id: `node-v${runtimeVersion}` }] }) };
        }
        return { execute: async () => ({}) };
      },
    };
    const context = {
      tools: localTools,
      get: (name: string) => (name === "envRuntime" ? { config: { dataDir } } : undefined),
    } as unknown as Context;
    const routes = createRoutes(context, config);
    const overview = routes.find((route) => route.path === "/api/dsh-env/overview")!;
    const first = jsonBody(
      await call(overview, request({ url: "/api/dsh-env/overview?scope=user" })),
    ) as { data: { runtimes: Array<{ id: string }> } };
    expect(first.data.runtimes[0]?.id).toBe("node-v1");

    runtimeVersion = 2;
    await writeFile(join(dataDir, "runtime.json"), '{"sources":[]}\n');
    const second = jsonBody(
      await call(overview, request({ url: "/api/dsh-env/overview?scope=user" })),
    ) as { data: { runtimes: Array<{ id: string }> } };
    expect(second.data.runtimes[0]?.id).toBe("node-v2");
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("resolves field-level conflicts through the runtime controller", async () => {
    const resolve = vi.fn(async () => ({ resolved: ["sources.node[mirror].url"] }));
    const discard = vi.fn(async () => undefined);
    const fake = {
      tools,
      get: (name: string) =>
        name === "envRuntime"
          ? { resolveConfigConflict: resolve, discardConfigChanges: discard }
          : undefined,
    };
    const routes = createRoutes(fake as unknown as Context, config);
    const conflict = routes.find((route) => route.path === "/api/dsh-env/conflict")!;
    const resolved = await call(
      conflict,
      request({
        method: "POST",
        url: "/api/dsh-env/conflict",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "resolve",
          choices: { "sources.node[mirror].url": "disk" },
        }),
      }),
    );
    expect(jsonBody(resolved)).toMatchObject({
      ok: true,
      data: { resolved: ["sources.node[mirror].url"] },
    });
    expect(resolve).toHaveBeenCalledWith({ "sources.node[mirror].url": "disk" });

    const discarded = await call(
      conflict,
      request({
        method: "POST",
        url: "/api/dsh-env/conflict",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "discard" }),
      }),
    );
    expect(jsonBody(discarded)).toMatchObject({ ok: true, data: { discarded: true } });
    expect(discard).toHaveBeenCalled();

    const invalid = await call(
      conflict,
      request({
        method: "POST",
        url: "/api/dsh-env/conflict",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "resolve", choices: { x: "other" } }),
      }),
    );
    expect(invalid.statusCode).toBe(400);
    expect(jsonBody(invalid).ok).toBe(false);

    const badAction = await call(
      conflict,
      request({
        method: "POST",
        url: "/api/dsh-env/conflict",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "unknown" }),
      }),
    );
    expect(badAction.statusCode).toBe(400);

    const missingChoices = await call(
      conflict,
      request({
        method: "POST",
        url: "/api/dsh-env/conflict",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "resolve", choices: null }),
      }),
    );
    expect(missingChoices.statusCode).toBe(400);

    const unavailable = createRoutes({ tools } as unknown as Context, config).find(
      (route) => route.path === "/api/dsh-env/conflict",
    )!;
    const missing = await call(
      unavailable,
      request({
        method: "POST",
        url: "/api/dsh-env/conflict",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "discard" }),
      }),
    );
    expect(missing.statusCode).toBe(501);
  });

  it("aborts a tool when the client closes the request", () => {
    const req = new EventEmitter();
    const res = new EventEmitter();
    const bridge = requestAbortSignal(req as never, res as never, 60_000);
    expect(bridge.signal.aborted).toBe(false);
    res.emit("close");
    expect(bridge.signal.aborted).toBe(true);
    bridge.dispose();
  });

  it("aborts immediately when the request was already aborted", () => {
    const req = Object.assign(new EventEmitter(), { aborted: true });
    const res = new EventEmitter();
    const bridge = requestAbortSignal(req as never, res as never, 60_000);
    expect(bridge.signal.aborted).toBe(true);
    bridge.dispose();
  });

  it("does nothing when disabled or no web server is mounted", () => {
    const register = vi.fn();
    const ctx = {
      tools,
      get: (name: string) => (name === "webServer" ? { register } : undefined),
      effect: vi.fn(),
    };
    apply(ctx as unknown as Context, { ...config, enabled: false });
    apply({ tools, get: () => undefined } as unknown as Context, config);
    expect(register).not.toHaveBeenCalled();
  });
});
