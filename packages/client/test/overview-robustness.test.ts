import { describe, expect, it } from "vitest";

import {
  buildEffectiveEntries,
  buildOverview,
  buildPaths,
  createRoutes,
  invokeTool,
  type ToolRegistry,
} from "../src/index.js";
import { call, config, jsonBody, request, tools } from "./routes-support.js";
describe("overview robustness", () => {
  it("collects warnings when tools fail and core.resolve throws", async () => {
    const failing = {
      get: () => ({
        execute: async () => {
          throw new Error("boom");
        },
      }),
    } satisfies ToolRegistry;
    const overview = await buildOverview(failing, "project", {
      resolve: async () => {
        throw new Error("resolve failed");
      },
      listScopes: async () => {
        throw new Error("scopes failed");
      },
    });
    expect(overview.entries).toEqual([]);
    expect(overview.runtimes).toEqual([]);
    expect(overview.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("env_list: boom"),
        expect.stringContaining("envCore.resolve: resolve failed"),
        expect.stringContaining("envCore.listScopes: scopes failed"),
      ]),
    );
  });

  it("honours readOnly and origin overrides supplied by the core", async () => {
    const overview = await buildOverview(tools, "user", {
      listScopes: async () => [{ id: "user", kind: "user", readOnly: true, origin: "test" }],
    });
    const scopes = overview.scopes as Array<{ id: string; readOnly: boolean }>;
    expect(scopes.find((scope) => scope.id === "user")?.readOnly).toBe(true);
  });

  it("adds missing display keys and owned flags for inherited rows", async () => {
    const rows = await buildEffectiveEntries(
      {
        resolve: async () => ({
          values: {
            PATH: { value: "/usr/bin", kind: "path", secret: false, sources: ["user"] },
            SECRET: { value: "hidden", kind: "secret", secret: true, sources: ["user"] },
          },
        }),
      },
      "project",
      [{ id: "project", entries: [{ key: "PATH" }] }],
      [],
    );
    expect(rows[0]).toMatchObject({ key: "PATH", value: "/usr/bin", owned: true });
    expect(rows[1]).toMatchObject({ key: "SECRET", value: "****", masked: true });
  });

  it("degrades inherited rows with missing values, kinds and sources", async () => {
    const rows = await buildEffectiveEntries(
      {
        resolve: async () => ({
          values: {
            BLANK: {},
            REF: { kind: "ref", value: "vault-key" },
          },
        }),
      },
      "user",
      [{ id: "user", entries: [] }],
      ["existing"],
    );
    expect(rows[0]).toMatchObject({
      key: "BLANK",
      value: "",
      kind: "string",
      secret: false,
      sources: [],
      owned: false,
    });
    expect(rows[1]).toMatchObject({ key: "REF", value: "@vault-key", ref: true });
  });

  it("invokes allowlisted tools and rejects unknown or unregistered names", async () => {
    await expect(
      invokeTool(
        { get: () => ({ execute: async () => ({ ok: true }) }) } as ToolRegistry,
        "env_list",
        {},
      ),
    ).resolves.toMatchObject({ ok: true });
    await expect(invokeTool({}, "env_list", {})).rejects.toThrow("not registered");
    await expect(invokeTool({}, "shell_exec", {})).rejects.toThrow("not exposed");
  });

  it("builds an empty overview from a bare registry and missing core", async () => {
    const overview = await buildOverview({}, "project");
    expect(overview.scopes).toHaveLength(6);
    expect(overview.selectedScope).toBe("project");
    expect(overview.runtimes).toEqual([]);
    expect((overview.warnings as string[]).length).toBeGreaterThanOrEqual(6);
  });

  it("reuses the cached overview until a scope revision changes", async () => {
    let resolves = 0;
    const core = {
      resolve: async () => {
        resolves += 1;
        return { values: { FOO: { value: "1", sources: ["user"] } } };
      },
    };
    const cache = new Map<string, { signature: string; data: Record<string, unknown> }>();
    const first = await buildOverview(tools, "user", core, { cache });
    const second = await buildOverview(tools, "user", core, { cache });
    expect(second).toBe(first);
    expect(resolves).toBe(1);
  });

  it("does not cache an overview assembled with warnings", async () => {
    let failing = true;
    let countCalls = 0;
    const core = {
      count: async (scope: string) => {
        countCalls += 1;
        if (failing) throw new Error("inventory not ready");
        return { scope, revision: 3, total: 0 };
      },
    };
    const cache = new Map<string, { signature: string; data: Record<string, unknown> }>();
    const first = await buildOverview(tools, "user", core, { mode: "summary", cache });
    expect((first.warnings as string[]).length).toBeGreaterThan(0);
    expect(cache.size).toBe(0);

    failing = false;
    const second = await buildOverview(tools, "user", core, { mode: "summary", cache });
    expect(second).not.toBe(first);
    expect(second.warnings).toEqual([]);
    expect(cache.size).toBe(1);
    expect(countCalls).toBeGreaterThan(6);
  });

  it("does not share one cached overview between panel sessions", async () => {
    let resolves = 0;
    const core = {
      resolve: async () => {
        resolves += 1;
        return { values: { FOO: { value: "1", sources: ["user"] } } };
      },
    };
    const cache = new Map<string, { signature: string; data: Record<string, unknown> }>();
    const first = await buildOverview(tools, "user", core, { cache, session: "session-a" });
    const second = await buildOverview(tools, "user", core, { cache, session: "session-b" });
    expect(second).not.toBe(first);
    expect(resolves).toBe(2);
  });

  it("builds paths with defaults and tolerates malformed tool payloads", async () => {
    const paths = await buildPaths({
      get: (name) =>
        name === "runtime_path_config"
          ? { execute: async () => ({ settings: undefined }) }
          : {
              execute: async () => ({
                warnings: "not-an-array",
                segments: null,
                sources: undefined,
                conflicts: {},
                summary: undefined,
                platform: undefined,
              }),
            },
    });
    expect(paths.scope).toBe("project");
    expect(paths.settings).toBeNull();
    expect(paths.segments).toEqual([]);
    expect(paths.warnings).toEqual([]);
  });

  it("handles IPv6-mapped, missing and malformed Host values", async () => {
    const routes = createRoutes({ tools } as never, config);
    const health = routes.find((route) => route.path === "/api/dsh-env/health")!;
    expect((await call(health, request({ remoteAddress: "::ffff:127.0.0.1" }))).statusCode).toBe(
      200,
    );
    expect((await call(health, request({ remoteAddress: "" }))).statusCode).toBe(403);
    expect((await call(health, request({ headers: { host: "" } }))).statusCode).toBe(403);
    expect((await call(health, request({ headers: { host: "[::1" } }))).statusCode).toBe(403);
    expect((await call(health, request({ headers: { host: "127.300.0.1" } }))).statusCode).toBe(
      403,
    );
    expect((await call(health, request({ headers: { host: "127.0.0.2" } }))).statusCode).toBe(200);
  });

  it("accepts array content types and rejects a missing one", async () => {
    const routes = createRoutes({ tools } as never, config);
    const tool = routes.find((route) => route.path === "/api/dsh-env/tool")!;
    const missing = await call(
      tool,
      request({
        method: "POST",
        body: JSON.stringify({ name: "env_list", args: {} }),
        headers: { "content-type": "" },
      }),
    );
    expect(missing.statusCode).toBe(415);
    const array = await call(
      tool,
      request({
        method: "POST",
        body: JSON.stringify({ name: "env_list", args: {} }),
        headers: { "content-type": ["application/json"] as never },
      }),
    );
    expect(array.statusCode).toBe(200);
    const oversize = await call(
      tool,
      request({
        method: "POST",
        body: JSON.stringify({ name: "env_list", args: { pad: "x".repeat(200) } }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(oversize.statusCode).toBe(413);
    expect(jsonBody(oversize).error).toMatchObject({ code: "E_TOO_LARGE" });
  });
});
