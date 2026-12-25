import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";

import { createRoutes, panelBodyLimit, panelTimeoutMs, requestAbortSignal } from "../src/index.js";
import {
  call,
  config,
  jsonBody,
  request,
  resetToolCounters,
  response,
  toolCounters,
  tools,
} from "./routes-support.js";
describe("panel HTTP routes", () => {
  const routes = createRoutes({ tools } as unknown as Context, config);
  const health = routes.find((route) => route.path === "/api/dsh-env/health")!;
  const overview = routes.find((route) => route.path === "/api/dsh-env/overview")!;
  const tool = routes.find((route) => route.path === "/api/dsh-env/tool")!;
  it("rejects wrong methods and non-JSON tool posts", async () => {
    const method = await call(health, request({ method: "POST" }));
    expect(method.statusCode).toBe(405);

    const type = await call(
      tool,
      request({
        method: "POST",
        body: "{}",
        headers: { "content-type": "text/plain", host: "127.0.0.1" },
      }),
    );
    expect(type.statusCode).toBe(415);
    expect(jsonBody(type).error).toMatchObject({ code: "E_CONTENT_TYPE" });
  });

  it("rejects an oversized declared body before reading it", async () => {
    const res = await call(
      tool,
      request({
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": String(config.maxBodyBytes + 1),
          host: "127.0.0.1",
        },
        body: "{}",
      }),
    );
    expect(res.statusCode).toBe(413);
    expect(jsonBody(res).error).toMatchObject({ code: "E_TOO_LARGE" });
  });

  it("rejects an oversized streamed body even without Content-Length", async () => {
    const body = JSON.stringify({
      name: "env_list",
      args: { scope: "user", padding: "x".repeat(config.maxBodyBytes) },
    });
    const res = await call(
      tool,
      request({
        method: "POST",
        body,
        headers: { "content-type": "application/json", host: "127.0.0.1" },
      }),
    );
    expect(res.statusCode).toBe(413);
    expect(jsonBody(res).error).toMatchObject({ code: "E_TOO_LARGE" });
  });

  it("bounds body and timeout settings and tolerates invalid values", () => {
    expect(panelBodyLimit(undefined)).toBe(262_144);
    expect(panelBodyLimit(Number.NaN)).toBe(262_144);
    expect(panelBodyLimit(-1)).toBe(64);
    expect(panelBodyLimit(0)).toBe(64);
    expect(panelBodyLimit(1e12)).toBe(8 * 1024 * 1024);
    expect(panelTimeoutMs(undefined)).toBe(60_000);
    expect(panelTimeoutMs(Number.POSITIVE_INFINITY)).toBe(60_000);
    expect(panelTimeoutMs(0)).toBe(1_000);
    expect(panelTimeoutMs(1e12)).toBe(600_000);
    const abort = requestAbortSignal(request({}), response(), -1);
    expect(abort.signal.aborted).toBe(false);
    abort.dispose();
  });

  it("rejects malformed JSON, missing names and non-object args", async () => {
    const badJson = await call(
      tool,
      request({
        method: "POST",
        body: "{",
        headers: { "content-type": "application/json", host: "127.0.0.1" },
      }),
    );
    expect(badJson.statusCode).toBe(400);

    for (const body of [JSON.stringify({}), JSON.stringify({ name: "env_list", args: [] })]) {
      const res = await call(
        tool,
        request({
          method: "POST",
          body,
          headers: { "content-type": "application/json", host: "127.0.0.1" },
        }),
      );
      expect(res.statusCode).toBe(400);
    }
  });

  it("rejects non-allowlisted tools and forwards allowlisted ones", async () => {
    const denied = await call(
      tool,
      request({
        method: "POST",
        body: JSON.stringify({ name: "exec_shell", args: {} }),
        headers: { "content-type": "application/json", host: "127.0.0.1" },
      }),
    );
    expect(denied.statusCode).toBe(400);
    expect(jsonBody(denied).error).toMatchObject({
      message: expect.stringContaining("not exposed"),
    });

    const allowed = await call(
      tool,
      request({
        method: "POST",
        body: JSON.stringify({ name: "env_set", args: { key: "FOO" } }),
        headers: { "content-type": "application/json", host: "127.0.0.1" },
      }),
    );
    expect(allowed.statusCode).toBe(200);
    expect(jsonBody(allowed)).toEqual({ ok: true, data: { echo: { key: "FOO" } } });
  });

  it("runs overview and tool requests under the panel session header", async () => {
    const seen: Array<string | undefined> = [];
    const core = {
      runInSession: async <T>(id: string | undefined, run: () => T | Promise<T>): Promise<T> => {
        seen.push(id);
        return run();
      },
    };
    const context = {
      tools,
      get: (name: string) => (name === "envCore" ? core : undefined),
    } as unknown as Context;
    const sessionRoutes = createRoutes(context, config);
    const sessionOverview = sessionRoutes.find((route) => route.path === "/api/dsh-env/overview")!;
    const sessionTool = sessionRoutes.find((route) => route.path === "/api/dsh-env/tool")!;

    const overviewResult = await call(
      sessionOverview,
      request({
        url: "/api/dsh-env/overview?scope=user&mode=summary",
        headers: { host: "127.0.0.1", "x-dsh-env-session": "ses-1" },
      }),
    );
    expect(overviewResult.statusCode).toBe(200);

    const toolResult = await call(
      sessionTool,
      request({
        method: "POST",
        body: JSON.stringify({ name: "env_list", args: { scope: "user" } }),
        headers: {
          host: "127.0.0.1",
          "content-type": "application/json",
          "x-dsh-env-session": "ses-1",
        },
      }),
    );
    expect(toolResult.statusCode).toBe(200);
    expect(seen).toEqual(["ses-1", "ses-1"]);

    // A malformed marker is ignored instead of being forwarded to core.
    await call(
      sessionOverview,
      request({
        url: "/api/dsh-env/overview?scope=user&mode=summary",
        headers: { host: "127.0.0.1", "x-dsh-env-session": "../other" },
      }),
    );
    expect(seen).toEqual(["ses-1", "ses-1"]);
  });

  it("returns the selected scope and jobs/projects arrays from overview", async () => {
    const res = await call(
      overview,
      request({ url: "/api/dsh-env/overview?scope=user", headers: { host: "127.0.0.1" } }),
    );
    const data = jsonBody(res).data as {
      selectedScope: string;
      entries: unknown[];
      scopes: Array<{ id: string; count: number; entries?: unknown }>;
      jobs: unknown[];
      projects: unknown[];
    };
    expect(res.statusCode).toBe(200);
    expect(data.selectedScope).toBe("user");
    expect(data.entries).toEqual([{ key: "HOME", value: "/home" }]);
    expect(data.scopes.find((scope) => scope.id === "user")?.count).toBe(1);
    expect(data.scopes[0]).not.toHaveProperty("entries");
  });

  it("wires the overview page window and effective switch from the query", async () => {
    const res = await call(
      overview,
      request({
        url: "/api/dsh-env/overview?scope=user&entriesOffset=0&entriesLimit=0&effective=0",
        headers: { host: "127.0.0.1" },
      }),
    );
    const data = jsonBody(res).data as {
      entries: unknown[];
      entriesOffset: number;
      entriesLimit: number;
      entriesTotal: number;
      entriesCap: number;
      effective?: unknown[];
      effectiveTotal: number;
    };
    expect(res.statusCode).toBe(200);
    expect(data.entries).toEqual([]);
    expect(data.entriesOffset).toBe(0);
    expect(data.entriesLimit).toBe(0);
    expect(data.entriesTotal).toBe(1);
    expect(data.entriesCap).toBe(1);
    expect(data.effective).toBeUndefined();
    expect(data.effectiveTotal).toBe(0);
  });

  it("serves a lightweight first-paint summary", async () => {
    resetToolCounters();
    const res = await call(
      overview,
      request({
        url: "/api/dsh-env/overview?scope=user&mode=summary",
        headers: { host: "127.0.0.1" },
      }),
    );
    const data = jsonBody(res).data as {
      partial: boolean;
      entries: unknown[];
      effective?: unknown[];
      journal: unknown[];
      jobs: unknown[];
      scopes: Array<{ id: string; count: number }>;
      runtimes: unknown[];
    };
    expect(res.statusCode).toBe(200);
    expect(data.partial).toBe(true);
    expect(data.entries).toEqual([]);
    expect(data.effective).toBeUndefined();
    expect(data.journal).toEqual([]);
    expect(data.jobs).toEqual([]);
    expect(data.scopes.find((scope) => scope.id === "user")?.count).toBe(1);
    expect(data.runtimes).toEqual([]);
    expect(toolCounters()).toEqual({ journalCalls: 0, runtimeCalls: 0 });
  });

  it("returns 304 for an unchanged overview ETag", async () => {
    const first = await call(
      overview,
      request({ url: "/api/dsh-env/overview?scope=user", headers: { host: "127.0.0.1" } }),
    );
    const tag = first.headers.etag;
    expect(typeof tag).toBe("string");
    const second = await call(
      overview,
      request({
        url: "/api/dsh-env/overview?scope=user",
        headers: { host: "127.0.0.1", "if-none-match": String(tag) },
      }),
    );
    expect(second.statusCode).toBe(304);
    expect(second.body).toBe("");
    expect(second.headers.etag).toBe(tag);
    expect(second.headers["content-security-policy"]).toContain("default-src 'none'");
  });

  it("falls back to project for an unknown scope and serves named project scopes", async () => {
    const res = await call(
      overview,
      request({ url: "/api/dsh-env/overview?scope=../../etc", headers: { host: "127.0.0.1" } }),
    );
    expect((jsonBody(res).data as { selectedScope: string }).selectedScope).toBe("project");

    const named = await call(
      overview,
      request({
        url: "/api/dsh-env/overview?scope=project:demo",
        headers: { host: "127.0.0.1" },
      }),
    );
    const data = jsonBody(named).data as {
      selectedScope: string;
      entries: Array<{ key: string }>;
      scopes: Array<{ id: string; count: number }>;
    };
    expect(named.statusCode).toBe(200);
    expect(data.selectedScope).toBe("project:demo");
    expect(data.entries).toEqual([{ key: "DEMO_MODE", value: "on" }]);
    expect(data.scopes.find((scope) => scope.id === "project:demo")?.count).toBe(1);

    const unsafe = await call(
      overview,
      request({
        url: "/api/dsh-env/overview?scope=project:../etc",
        headers: { host: "127.0.0.1" },
      }),
    );
    expect((jsonBody(unsafe).data as { selectedScope: string }).selectedScope).toBe("project");
  });
});
