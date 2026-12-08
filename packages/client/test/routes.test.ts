import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { Context } from "@deepseek-ai/cordis";
import {
  apply,
  buildEffectiveEntries,
  buildOverview,
  createRoutes,
  type ToolRegistry,
} from "../src/index.js";

const config = { enabled: true, maxBodyBytes: 128, timeoutMs: 60_000 };

interface FakeResponse {
  statusCode: number;
  headers: Record<string, string | number>;
  body: string;
  setHeader(name: string, value: string | number): void;
  end(chunk?: unknown): void;
}

function response(): FakeResponse {
  return {
    statusCode: 0,
    headers: {},
    body: "",
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    end(chunk) {
      this.body = chunk === undefined ? "" : String(chunk);
    },
  };
}

function request(options: {
  method?: string;
  url?: string;
  body?: string;
  headers?: Record<string, string>;
  remoteAddress?: string;
}): never {
  const stream = Readable.from(options.body === undefined ? [] : [Buffer.from(options.body)]);
  return Object.assign(stream, {
    method: options.method ?? "GET",
    url: options.url ?? "/",
    headers: options.headers ?? {},
    socket: { remoteAddress: options.remoteAddress ?? "127.0.0.1" },
  }) as never;
}

async function call(
  route: ReturnType<typeof createRoutes>[number],
  req: ReturnType<typeof request>,
): Promise<FakeResponse> {
  const res = response();
  await route.handler(req, res as never);
  return res;
}

function jsonBody(res: FakeResponse): { ok: boolean; data?: unknown; error?: unknown } {
  return JSON.parse(res.body) as { ok: boolean; data?: unknown; error?: unknown };
}

const tools: ToolRegistry = {
  get(name) {
    if (name === "env_list") {
      return {
        execute: async (args) => {
          const scope = (args as { scope: string }).scope;
          return scope === "user"
            ? { revision: 7, entries: [{ key: "HOME", value: "/home" }], truncated: false }
            : { revision: 0, entries: [] };
        },
      };
    }
    if (name === "runtime_list") return { execute: async () => ({ runtimes: [{ id: "node" }] }) };
    if (name === "env_journal") return { execute: async () => ({ records: [], total: 0 }) };
    if (name === "env_set") {
      return {
        execute: async (args) => ({ echo: args }),
      };
    }
    return { execute: async () => ({}) };
  },
};

describe("panel HTTP routes", () => {
  const routes = createRoutes({ tools } as unknown as Context, config);
  const health = routes.find((route) => route.path === "/api/dsh-env/health")!;
  const overview = routes.find((route) => route.path === "/api/dsh-env/overview")!;
  const tool = routes.find((route) => route.path === "/api/dsh-env/tool")!;

  it("serves health on a loopback GET", async () => {
    const res = await call(health, request({ method: "GET", url: "/api/dsh-env/health" }));
    expect(res.statusCode).toBe(200);
    expect(jsonBody(res)).toMatchObject({ ok: true, data: { name: "dsh-env-client" } });
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["content-length"]).toBe(Buffer.byteLength(res.body));
  });

  it("rejects non-loopback callers and cross-origin requests", async () => {
    const remote = await call(
      health,
      request({ remoteAddress: "10.0.0.2", headers: { host: "127.0.0.1:3000" } }),
    );
    expect(remote.statusCode).toBe(403);
    expect(jsonBody(remote).error).toMatchObject({ code: "E_FORBIDDEN" });

    const cross = await call(
      health,
      request({
        headers: { host: "127.0.0.1:3000", origin: "https://evil.example" },
      }),
    );
    expect(cross.statusCode).toBe(403);
  });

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

  it("falls back to project for an unknown scope", async () => {
    const res = await call(
      overview,
      request({ url: "/api/dsh-env/overview?scope=../../etc", headers: { host: "127.0.0.1" } }),
    );
    expect((jsonBody(res).data as { selectedScope: string }).selectedScope).toBe("project");
  });
});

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
      [{ id: "project", entries: [{ key: "Path" }] }],
      [],
    );
    expect(rows[0]).toMatchObject({ key: "Path", value: "/usr/bin", owned: true });
    expect(rows[1]).toMatchObject({ key: "SECRET", value: "****", masked: true });
  });
});

describe("panel mounting", () => {
  it("registers three exact routes and disposes them", () => {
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
      "/api/dsh-env/overview",
      "/api/dsh-env/tool",
    ]);
    expect(disposed).toHaveLength(1);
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
