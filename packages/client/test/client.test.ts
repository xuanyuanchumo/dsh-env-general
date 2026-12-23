import { describe, expect, it, vi } from "vitest";
import type { Context } from "@deepseek-ai/cordis";
import { buildOverview, createRoutes, invokeTool, type ToolFace } from "../src/index.js";
import {
  ApiError,
  abortableDelay,
  apiUrl,
  createApiClient,
  sessionIdFromBase,
} from "../src/client/api.js";
import { errorText } from "../src/client/types.js";
import { runtimeUseArgs } from "../src/client/runtime-use.js";

const calls: Array<{ name: string; args: unknown }> = [];
let jobWarning: string | undefined;

const tools = {
  get(name: string): ToolFace | undefined {
    if (name === "env_list") {
      return {
        execute: async (args) => {
          calls.push({ name: "env_list", args });
          const scope = (args as { scope: string }).scope;
          return {
            scope,
            revision: 3,
            entries:
              scope === "project"
                ? [{ key: "FOO", value: "bar", kind: "string", masked: false }]
                : [],
            truncated: false,
          };
        },
      };
    }
    if (name === "runtime_list") {
      return {
        execute: async () => ({
          runtimes: [{ id: "node", adapter: "nvm", selected: true }],
        }),
      };
    }
    if (name === "runtime_select") {
      return { execute: async () => ({ selected: ["node"], runtimes: [] }) };
    }
    if (name === "env_rollback") {
      return {
        execute: async (args) => {
          calls.push({ name: "env_rollback", args });
          return { snapshots: [{ ref: "snap-1", scope: "project" }] };
        },
      };
    }
    if (name === "env_diagnose") {
      return {
        execute: async () => ({ diagnostics: [{ code: "PATH_DUP", severity: "warning" }] }),
      };
    }
    if (name === "env_journal") {
      return {
        execute: async () => ({
          records: [{ seq: 1, op: "apply", scope: "project", keys: ["A", 42, "B"] }],
          total: 1,
        }),
      };
    }
    if (name === "runtime_job") {
      return { execute: async () => ({ jobs: [], warning: jobWarning }) };
    }
    if (name === "env_project") {
      return {
        execute: async (args: any) =>
          args?.action === "current"
            ? {
                active: {
                  scope: "project:demo",
                  file: "D:/work/demo/.dshenv.toml",
                  cwd: "D:/work/demo",
                  activatedAt: "2026-12-09T00:00:00.000Z",
                },
                project: { id: "project:demo", origin: "D:/work/demo" },
                file: {
                  file: "D:/work/demo/.dshenv.toml",
                  root: "D:/work/demo",
                  name: "demo",
                  globs: ["packages/**"],
                  env: { FOO: "bar" },
                },
              }
            : {
                projects: [{ id: "project:demo", origin: "D:/work/demo", globs: ["packages/**"] }],
              },
      };
    }
    if (name === "runtime_set_root") {
      return {
        execute: async (args) => {
          calls.push({ name, args });
          return { runtime: { id: "node", installRoots: ["D:/tools"] } };
        },
      };
    }
    if (name === "runtime_import") {
      return {
        execute: async (args) => {
          calls.push({ name, args });
          return { pins: [{ runtimeId: "node", requested: "20.11.1" }] };
        },
      };
    }
    if (name === "env_set") {
      return {
        execute: async (args) => {
          calls.push({ name, args });
          return { planId: "plan-1", diff: [{ key: "FOO", action: "add", after: "bar" }] };
        },
      };
    }
    return undefined;
  },
};

const ctx = { tools } as unknown as Context;
const config = { enabled: true, maxBodyBytes: 262_144, timeoutMs: 60_000 };

describe("client host bridge", () => {
  it("exposes only the panel routes", () => {
    expect(createRoutes(ctx, config).map((route) => route.path)).toEqual([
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
  });

  it("resolves API paths against the origin, not the current route", () => {
    expect(apiUrl("api/dsh-env/overview", "http://127.0.0.1:3080/session/abc")).toBe(
      "http://127.0.0.1:3080/api/dsh-env/overview",
    );
    expect(apiUrl("/api/dsh-env/health", "http://127.0.0.1:3080/")).toBe(
      "http://127.0.0.1:3080/api/dsh-env/health",
    );
  });

  it("reads the session marker from a session route and ignores other pages", () => {
    expect(sessionIdFromBase("http://127.0.0.1:3080/session/ses-1")).toBe("ses-1");
    expect(sessionIdFromBase("http://127.0.0.1:3080/session/a%20b/")).toBe("a b");
    expect(sessionIdFromBase("http://127.0.0.1:3080/session/")).toBeUndefined();
    expect(sessionIdFromBase("dsh-app://app/")).toBeUndefined();
    expect(sessionIdFromBase("not a url")).toBeUndefined();
    expect(sessionIdFromBase(`http://127.0.0.1:3080/session/${"x".repeat(129)}`)).toBeUndefined();
  });

  it("rejects tools outside the allowlist", async () => {
    await expect(invokeTool(tools, "exec_shell", {})).rejects.toThrow("not exposed");
    await expect(invokeTool(tools, "env_missing", {})).rejects.toThrow("not exposed");
  });

  it("forwards allowed tool arguments unchanged", async () => {
    const result = await invokeTool(tools, "env_set", { scope: "project", key: "FOO" });
    expect(result).toMatchObject({ planId: "plan-1" });
    expect(calls.at(-1)).toMatchObject({ name: "env_set", args: { scope: "project" } });
    // A confirmed panel switch must opt out of runtime_use's agent-facing dry run.
    expect(runtimeUseArgs("node", "24.11.0", "user", true)).toEqual({
      runtimeId: "node",
      version: "24.11.0",
      scope: "user",
      force: true,
      dryRun: false,
    });
  });

  it("forwards runtime_set_root so the install-root dialog works", async () => {
    const result = await invokeTool(tools, "runtime_set_root", {
      runtimeId: "node",
      action: "add",
      root: "D:/tools",
    });
    expect(result).toMatchObject({ runtime: { id: "node" } });
    expect(calls.at(-1)).toMatchObject({
      name: "runtime_set_root",
      args: { runtimeId: "node", action: "add" },
    });
  });

  it("forwards runtime_import so the project version dialog works", async () => {
    const result = await invokeTool(tools, "runtime_import", { cwd: "D:/work/demo" });
    expect(result).toMatchObject({ pins: [{ runtimeId: "node" }] });
    expect(calls.at(-1)).toMatchObject({
      name: "runtime_import",
      args: { cwd: "D:/work/demo" },
    });
  });

  it("surfaces a job-history persistence warning in overview warnings", async () => {
    jobWarning = "job history not saved: disk full";
    try {
      const overview = await buildOverview(tools, "project");
      expect(overview.warnings).toContain("job history not saved: disk full");
    } finally {
      jobWarning = undefined;
    }
  });

  it("lists snapshots across every scope so the tab can filter locally", async () => {
    await buildOverview(tools, "project");
    const call = calls.find((entry) => entry.name === "env_rollback");
    expect(call?.args).toEqual({});
  });

  it("builds a six-scope overview from registered tools", async () => {
    const overview = await buildOverview(tools, "project");
    expect(overview.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(overview.selectedScope).toBe("project");
    expect((overview.scopes as unknown[]).length).toBe(6);
    expect(overview.entries).toEqual([{ key: "FOO", value: "bar", kind: "string", masked: false }]);
    expect(overview.effective).toEqual([]);
    expect(overview.runtimes).toEqual([{ id: "node", adapter: "nvm", selected: true }]);
    expect(overview.snapshots).toEqual([{ ref: "snap-1", scope: "project" }]);
    expect(overview.journal).toEqual([
      { seq: 1, op: "apply", scope: "project", keys: ["A", "B"], keyCount: 2 },
    ]);
    expect(overview.journalTotal).toBe(1);
    expect(overview.projects).toEqual([
      { id: "project:demo", origin: "D:/work/demo", globs: ["packages/**"] },
    ]);
    expect(overview.activeProject).toMatchObject({
      scope: "project:demo",
      file: "D:/work/demo/.dshenv.toml",
    });
    expect(overview.projectFile).toMatchObject({
      name: "demo",
      env: { FOO: "bar" },
    });
    expect(overview.warnings).toEqual([]);
    const projectList = calls
      .filter((call) => call.name === "env_list")
      .findLast((call) => (call.args as { scope?: string }).scope === "project");
    expect((projectList?.args as { limit?: number } | undefined)?.limit).toBe(2000);
  });

  it("pages the selected entries and omits the effective payload on request", async () => {
    const overview = await buildOverview(tools, "project", undefined, {
      entriesOffset: 0,
      entriesLimit: 0,
      includeEffective: false,
    });
    expect(overview.entries).toEqual([]);
    expect(overview.entriesOffset).toBe(0);
    expect(overview.entriesLimit).toBe(0);
    expect(overview.entriesTotal).toBe(1);
    expect(overview.entriesCap).toBe(1);
    expect(overview.effective).toBeUndefined();
    expect(overview.effectiveTotal).toBe(0);
  });

  it("caps oversized page requests instead of trusting the query string", async () => {
    const overview = await buildOverview(tools, "project", undefined, {
      entriesOffset: -3,
      entriesLimit: 99_999,
      effectiveOffset: -1,
      effectiveLimit: 99_999,
    });
    expect(overview.entriesOffset).toBe(0);
    expect(overview.entriesLimit).toBe(2_000);
    expect(overview.effectiveOffset).toBe(0);
    expect(overview.effectiveLimit).toBe(2_000);
  });

  it("counts summary scopes through the core fast path", async () => {
    const counted: string[] = [];
    const core = {
      count: async (scope: string) => {
        counted.push(scope);
        return { scope, revision: 4, total: scope === "user" ? 3 : 0 };
      },
      listScopes: async () => [],
    };
    const before = calls.filter((call) => call.name === "env_list").length;
    const overview = await buildOverview(tools, "user", core, { mode: "summary" });
    expect(calls.filter((call) => call.name === "env_list").length).toBe(before);
    expect(counted).toEqual(["sys", "user", "dshGlobal", "profile", "session", "project"]);
    expect(
      (overview.scopes as Array<{ id: string; count: number }>).find((row) => row.id === "user")
        ?.count,
    ).toBe(3);
  });

  it("adds a merged effective view without leaking secrets", async () => {
    const core = {
      async resolve() {
        return {
          values: {
            FOO: { value: "bar", kind: "string", secret: false, sources: ["user", "project"] },
            TOKEN: { value: "plain-text", kind: "secret", secret: true, sources: ["user"] },
            API_TOKEN: {
              value: "DSH_ENV_PROJECT_API_TOKEN",
              kind: "ref",
              secret: true,
              sources: ["project"],
            },
          },
        };
      },
    };
    const overview = await buildOverview(tools, "project", core);
    expect(overview.effectiveCount).toBe(3);
    expect(overview.effective).toEqual([
      {
        key: "API_TOKEN",
        value: "****",
        kind: "ref",
        secret: true,
        masked: true,
        sources: ["project"],
        owned: false,
        ref: true,
      },
      {
        key: "FOO",
        value: "bar",
        kind: "string",
        secret: false,
        masked: false,
        sources: ["user", "project"],
        owned: true,
        ref: false,
      },
      {
        key: "TOKEN",
        value: "****",
        kind: "secret",
        secret: true,
        masked: true,
        sources: ["user"],
        owned: false,
        ref: false,
      },
    ]);
  });
});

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
