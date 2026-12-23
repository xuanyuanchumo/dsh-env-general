import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvError, ErrorCode } from "dsh-env-core";
import {
  apply,
  buildEffectiveEntries,
  buildOverview,
  buildPaths,
  createRoutes,
  invokeTool,
  panelBodyLimit,
  panelTimeoutMs,
  requestAbortSignal,
  type ToolRegistry,
} from "../src/index.js";

const config = { enabled: true, maxBodyBytes: 128, timeoutMs: 60_000 };

interface FakeResponse {
  statusCode: number;
  headers: Record<string, string | number>;
  body: string;
  destroyed: boolean;
  writableEnded: boolean;
  setHeader(name: string, value: string | number): void;
  write(chunk: unknown): void;
  flushHeaders(): void;
  end(chunk?: unknown): void;
  once(event: string, listener: (...args: unknown[]) => void): FakeResponse;
  off(event: string, listener: (...args: unknown[]) => void): FakeResponse;
}

function response(): FakeResponse {
  const result: FakeResponse = {
    statusCode: 0,
    headers: {},
    body: "",
    destroyed: false,
    writableEnded: false,
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    write(chunk) {
      this.body += String(chunk);
    },
    flushHeaders() {},
    end(chunk) {
      this.writableEnded = true;
      this.body = chunk === undefined ? this.body : String(chunk);
    },
    once() {
      return this;
    },
    off() {
      return this;
    },
  };
  return result;
}

function request(options: {
  method?: string;
  url?: string;
  body?: string;
  headers?: Record<string, string>;
  remoteAddress?: string;
}): never {
  const stream = Readable.from(options.body === undefined ? [] : [Buffer.from(options.body)]);
  const headers: Record<string, string> = {
    host: "127.0.0.1",
    ...(options.method === "POST" ? { origin: "http://127.0.0.1" } : {}),
    ...options.headers,
  };
  return Object.assign(stream, {
    method: options.method ?? "GET",
    url: options.url ?? "/",
    headers,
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

const pathCalls: Array<Record<string, unknown>> = [];
let journalCalls = 0;
let runtimeCalls = 0;

const tools: ToolRegistry = {
  get(name) {
    if (name === "env_list") {
      return {
        execute: async (args) => {
          const scope = (args as { scope: string }).scope;
          return scope === "user"
            ? {
                revision: 7,
                entries: [{ key: "HOME", value: "/home" }],
                total: 1,
                truncated: false,
              }
            : scope === "project:demo"
              ? {
                  revision: 3,
                  entries: [{ key: "DEMO_MODE", value: "on" }],
                  total: 1,
                  truncated: false,
                }
              : { revision: 0, entries: [], total: 0 };
        },
      };
    }
    if (name === "env_project") {
      return {
        execute: async (args) => {
          const action = (args as { action?: string }).action;
          if (action === "list") {
            return {
              projects: [{ id: "project:demo", name: "demo", origin: "D:/work/demo", globs: [] }],
            };
          }
          return {};
        },
      };
    }
    if (name === "runtime_list") {
      return {
        execute: async () => {
          runtimeCalls += 1;
          return { runtimes: [{ id: "node" }] };
        },
      };
    }
    if (name === "env_journal")
      return {
        execute: async () => {
          journalCalls += 1;
          return { records: [], total: 0 };
        },
      };
    if (name === "runtime_path_config") {
      return {
        execute: async (args) => {
          const patch = args as { action?: string; addRoot?: string };
          if (patch.action === "show" || !patch.addRoot) {
            return { settings: { sources: ["process", "user"], roots: [], verify: true } };
          }
          return {
            settings: { sources: ["process", "user"], roots: [patch.addRoot], verify: true },
          };
        },
      };
    }
    if (name === "runtime_path_probe") {
      return {
        execute: async (args) => {
          pathCalls.push(args as Record<string, unknown>);
          return {
            platform: "win32",
            sources: [{ source: "user", available: true, count: 1 }],
            segments: [
              {
                index: 0,
                source: "user",
                dir: "C:\\node\\v24.11.0",
                exists: true,
                isDirectory: true,
                duplicate: false,
                hits: [{ runtimeId: "node", exe: "node.exe", version: "24.11.0" }],
              },
            ],
            conflicts: [],
            warnings: ["示例告警"],
            summary: { segments: 1, missing: 0, duplicates: 0, runtimes: 1, shadowed: 0 },
          };
        },
      };
    }
    if (name === "env_os") {
      return {
        execute: async (args) => {
          const patch = args as { action?: string };
          if (patch.action === "import") return { planId: "plan-os", keys: ["A"] };
          return {
            platform: "win32",
            scope: "user",
            domains: [{ id: "user", available: true, writable: true, count: 1, source: "HKCU" }],
            rows: [
              {
                key: "A",
                status: "differs",
                plugin: { value: "1" },
                os: { value: "2", domains: ["user"] },
              },
            ],
            summary: { same: 0, differs: 1, "os-only": 0, "plugin-only": 0 },
            osDuplicates: [],
          };
        },
      };
    }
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
  const paths = routes.find((route) => route.path === "/api/dsh-env/paths")!;
  const os = routes.find((route) => route.path === "/api/dsh-env/os")!;
  const tool = routes.find((route) => route.path === "/api/dsh-env/tool")!;

  it("serves the OS domain inventory and forwards the requested scope", async () => {
    const res = await call(
      os,
      request({
        url: "/api/dsh-env/os?scope=user&domains=user,sys",
        headers: { host: "127.0.0.1" },
      }),
    );
    expect(res.statusCode).toBe(200);
    const data = jsonBody(res).data as {
      scope: string;
      platform: string;
      domains: Array<{ id: string }>;
      rows: Array<{ key: string; status: string }>;
      summary: Record<string, number>;
      warnings: string[];
    };
    expect(data.scope).toBe("user");
    expect(data.platform).toBe("win32");
    expect(data.domains[0]?.id).toBe("user");
    expect(data.rows[0]).toMatchObject({ key: "A", status: "differs" });
    expect(data.warnings).toEqual([]);
  });

  it("serves a values-free scan status and attaches it to the inventory", async () => {
    const scan = {
      state: "ready",
      stale: false,
      refreshing: false,
      revision: 4,
      cacheMs: 30_000,
      domains: [{ id: "user", available: true, writable: true, count: 1 }],
      available: 1,
      unavailable: 0,
      total: 1,
      entries: 1,
      finishedAt: "2026-12-13T00:00:00.000Z",
    };
    const invalidate = vi.fn();
    const system = {
      scanStatus: vi.fn(async () => scan),
      invalidate,
    };
    const ctx = {
      tools,
      get: (name: string) => (name === "envSystem" ? system : undefined),
    } as unknown as Context;
    const routesWithSystem = createRoutes(ctx, config);
    const osRoute = routesWithSystem.find((route) => route.path === "/api/dsh-env/os")!;

    const statusRes = await call(osRoute, request({ url: "/api/dsh-env/os?status=1&scope=user" }));
    const statusData = jsonBody(statusRes).data as {
      scope: string;
      scan: { state: string };
      rows?: unknown;
    };
    expect(statusData.scope).toBe("user");
    expect(statusData.scan.state).toBe("ready");
    expect(statusData.rows).toBeUndefined();

    const inventoryRes = await call(
      osRoute,
      request({ url: "/api/dsh-env/os?scope=user&refresh=1" }),
    );
    const inventoryData = jsonBody(inventoryRes).data as {
      rows: unknown[];
      scan: { revision: number };
    };
    expect(inventoryData.rows[0]).toMatchObject({ key: "A" });
    expect(inventoryData.scan.revision).toBe(4);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("degrades the status response when the system scan throws", async () => {
    const system = {
      scanStatus: vi.fn(async () => {
        throw new Error("registry probe failed");
      }),
    };
    const ctx = {
      tools,
      get: (name: string) => (name === "envSystem" ? system : undefined),
    } as unknown as Context;
    const routesWithSystem = createRoutes(ctx, config);
    const osRoute = routesWithSystem.find((route) => route.path === "/api/dsh-env/os")!;
    const res = await call(osRoute, request({ url: "/api/dsh-env/os?status=1&scope=user" }));
    const data = jsonBody(res).data as { scan: unknown; warnings: string[] };
    expect(data.scan).toBeNull();
    expect(data.warnings[0]).toContain("registry probe failed");
  });

  it("filters unknown domains from a status request instead of scanning everything", async () => {
    const scanStatus = vi.fn(async () => ({ state: "idle" }));
    const ctx = {
      tools,
      get: (name: string) => (name === "envSystem" ? { scanStatus } : undefined),
    } as unknown as Context;
    const routesWithSystem = createRoutes(ctx, config);
    const osRoute = routesWithSystem.find((route) => route.path === "/api/dsh-env/os")!;

    const mixed = await call(
      osRoute,
      request({ url: "/api/dsh-env/os?status=1&domains=user,bogus" }),
    );
    const mixedData = jsonBody(mixed).data as { scan: unknown; warnings: string[] };
    expect(scanStatus).toHaveBeenCalledWith(["user"]);
    expect(mixedData.scan).toEqual({ state: "idle" });
    expect(mixedData.warnings[0]).toContain("bogus");

    scanStatus.mockClear();
    const invalid = await call(osRoute, request({ url: "/api/dsh-env/os?status=1&domains=bogus" }));
    const invalidData = jsonBody(invalid).data as { scan: unknown };
    expect(scanStatus).not.toHaveBeenCalled();
    expect(invalidData.scan).toBeNull();
  });

  it("rejects non-loopback requests to the OS inventory", async () => {
    const res = await call(
      os,
      request({ url: "/api/dsh-env/os", headers: { host: "evil.example" } }),
    );
    expect(res.statusCode).toBe(403);
  });

  it("turns a failed OS read into a warning instead of a silent empty table", async () => {
    const failing = {
      get: () => ({
        execute: async () => {
          throw new Error("domains unavailable");
        },
      }),
    } as unknown as ToolRegistry;
    const failingOs = createRoutes({ tools: failing } as unknown as Context, config).find(
      (route) => route.path === "/api/dsh-env/os",
    )!;
    const res = await call(
      failingOs,
      request({ url: "/api/dsh-env/os", headers: { host: "127.0.0.1" } }),
    );
    expect(res.statusCode).toBe(200);
    const data = jsonBody(res).data as { domains: unknown[]; warnings: string[] };
    expect(data.domains).toEqual([]);
    expect(data.warnings[0]).toContain("domains unavailable");
  });

  it("serves machine-write status and requires explicit human confirmation", async () => {
    const context = new Context();
    let enabled = false;
    let elevated = false;
    let elevationError = false;
    let capabilityError = false;
    context.provide("envCore", {
      machineWriteEnabled: () => enabled,
      machineWriteAllowed: () => enabled,
      setMachineWriteEnabled: async (next: boolean) => {
        enabled = next;
        return { enabled: next };
      },
    });
    context.provide("envSystem", {
      isElevated: async () => {
        if (elevationError) throw new Error("elevation probe failed");
        return elevated;
      },
      capabilities: () => {
        if (capabilityError) throw new Error("capability probe failed");
        return { platform: "win32" };
      },
    });
    const machineRoutes = createRoutes(context as unknown as Context, config);
    const machine = machineRoutes.find((route) => route.path === "/api/dsh-env/machine")!;

    const initial = await call(machine, request({ method: "GET", url: "/api/dsh-env/machine" }));
    expect(jsonBody(initial)).toMatchObject({
      ok: true,
      data: { enabled: false, elevated: false, supported: true, panel: false },
    });

    elevationError = true;
    const probeFailure = await call(
      machine,
      request({ method: "GET", url: "/api/dsh-env/machine" }),
    );
    expect(jsonBody(probeFailure)).toMatchObject({ ok: true, data: { elevated: false } });
    elevationError = false;

    capabilityError = true;
    const capabilityFailure = await call(
      machine,
      request({ method: "GET", url: "/api/dsh-env/machine" }),
    );
    expect(capabilityFailure.statusCode).toBe(500);
    capabilityError = false;

    elevated = true;
    const unconfirmed = await call(
      machine,
      request({
        method: "POST",
        body: JSON.stringify({ enabled: true }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(unconfirmed.statusCode).toBe(400);
    expect(jsonBody(unconfirmed).error).toMatchObject({ code: "E_CONFIRMATION_REQUIRED" });

    elevated = false;
    const denied = await call(
      machine,
      request({
        method: "POST",
        body: JSON.stringify({ enabled: true, confirm: "ENABLE_MACHINE_WRITE" }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(denied.statusCode).toBe(403);
    expect(jsonBody(denied).error).toMatchObject({ code: "E_ELEVATION_REQUIRED" });

    elevated = true;
    const enabledBody = await call(
      machine,
      request({
        method: "POST",
        body: JSON.stringify({ enabled: true, confirm: "ENABLE_MACHINE_WRITE" }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(enabledBody.statusCode).toBe(200);
    expect(jsonBody(enabledBody)).toMatchObject({ ok: true, data: { enabled: true, panel: true } });

    const disabledBody = await call(
      machine,
      request({
        method: "POST",
        body: JSON.stringify({ enabled: false }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(jsonBody(disabledBody)).toMatchObject({
      ok: true,
      data: { enabled: false, panel: false },
    });
  });

  it("adds values-free desktop elevation guidance to machine status", async () => {
    const context = new Context();
    context.provide("envCore", {
      machineWriteEnabled: () => false,
      machineWriteAllowed: () => false,
      setMachineWriteEnabled: async (next: boolean) => ({ enabled: next }),
    });
    context.provide("envSystem", {
      isElevated: async () => false,
      capabilities: () => ({ platform: "win32" }),
      elevation: async () => ({
        platform: "win32",
        mode: "desktop",
        elevated: false,
        appPath: "C:\\DSH\\DeepSeek Harness.exe",
        processName: "DeepSeek Harness",
        canRelaunch: true,
        command: "Start-Process -FilePath 'C:\\DSH\\DeepSeek Harness.exe' -Verb RunAs",
      }),
    });
    const machine = createRoutes(context as unknown as Context, config).find(
      (route) => route.path === "/api/dsh-env/machine",
    )!;
    const status = await call(machine, request({ method: "GET", url: "/api/dsh-env/machine" }));
    expect(jsonBody(status)).toMatchObject({
      ok: true,
      data: {
        mode: "desktop",
        canRelaunch: true,
        appPath: "C:\\DSH\\DeepSeek Harness.exe",
        command: "Start-Process -FilePath 'C:\\DSH\\DeepSeek Harness.exe' -Verb RunAs",
      },
    });
  });

  it("reports unsupported machine mode on non-Windows hosts", async () => {
    const context = new Context();
    context.provide("envCore", {
      machineWriteEnabled: () => false,
      machineWriteAllowed: () => false,
      setMachineWriteEnabled: async (next: boolean) => ({ enabled: next }),
    });
    context.provide("envSystem", {
      isElevated: async () => true,
      capabilities: () => ({ platform: "linux" }),
    });
    const machine = createRoutes(context as unknown as Context, config).find(
      (route) => route.path === "/api/dsh-env/machine",
    )!;
    const status = await call(machine, request({ method: "GET", url: "/api/dsh-env/machine" }));
    expect(jsonBody(status)).toMatchObject({
      ok: true,
      data: { enabled: false, supported: false, platform: "linux" },
    });
    const enable = await call(
      machine,
      request({
        method: "POST",
        body: JSON.stringify({ enabled: true, confirm: "ENABLE_MACHINE_WRITE" }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(enable.statusCode).toBe(501);
    expect(jsonBody(enable).error).toMatchObject({ code: "E_SCOPE_NOT_WRITABLE" });
  });

  it("rejects machine mode when no controller or valid boolean is exposed", async () => {
    const bare = new Context();
    const bareMachine = createRoutes(bare as unknown as Context, config).find(
      (route) => route.path === "/api/dsh-env/machine",
    )!;
    const missing = await call(
      bareMachine,
      request({
        method: "POST",
        body: JSON.stringify({ enabled: false }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(missing.statusCode).toBe(501);
    expect(jsonBody(missing).error).toMatchObject({ code: "E_SCOPE_NOT_WRITABLE" });

    const context = new Context();
    context.provide("envCore", { setMachineWriteEnabled: async () => ({ enabled: false }) });
    context.provide("envSystem", {
      isElevated: async () => true,
      capabilities: () => ({ platform: "win32" }),
    });
    const machine = createRoutes(context as unknown as Context, config).find(
      (route) => route.path === "/api/dsh-env/machine",
    )!;
    const malformed = await call(
      machine,
      request({
        method: "POST",
        body: JSON.stringify({ enabled: "yes" }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(malformed.statusCode).toBe(400);
    expect(jsonBody(malformed)).toMatchObject({ ok: false });
  });

  it("serves health on a loopback GET", async () => {
    const res = await call(health, request({ method: "GET", url: "/api/dsh-env/health" }));
    expect(res.statusCode).toBe(200);
    expect(jsonBody(res)).toMatchObject({ ok: true, data: { name: "dsh-env-client" } });
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["content-length"]).toBe(Buffer.byteLength(res.body));
    expect(res.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
  });

  it("attaches the host contract to health when a core is mounted", async () => {
    const report = {
      version: "0.4.1",
      tier: "unverified",
      capabilities: [{ id: "cordis", required: true, ok: true, detail: "ctx.get" }],
      missing: [],
      degraded: [],
      notes: ["宿主 0.4.1 不在实测矩阵内"],
      checkedAt: "2026-12-13T00:00:00.000Z",
    };
    const withCore = createRoutes(
      {
        tools,
        get: (name: string, required: boolean) =>
          required ? undefined : name === "envCore" ? { hostContract: () => report } : undefined,
      } as unknown as Context,
      config,
    );
    const route = withCore.find((item) => item.path === "/api/dsh-env/health")!;
    const res = await call(route, request({ method: "GET", url: "/api/dsh-env/health" }));
    expect(res.statusCode).toBe(200);
    const body = jsonBody(res) as { ok: boolean; data: { host?: unknown } };
    expect(body.data.host).toMatchObject({ version: "0.4.1", tier: "unverified" });
  });

  it("keeps health green when the host probe throws", async () => {
    const withCore = createRoutes(
      {
        tools,
        get: (name: string, required: boolean) =>
          required
            ? undefined
            : name === "envCore"
              ? {
                  hostContract: () => {
                    throw new Error("probe failed");
                  },
                }
              : undefined,
      } as unknown as Context,
      config,
    );
    const route = withCore.find((item) => item.path === "/api/dsh-env/health")!;
    const res = await call(route, request({ method: "GET", url: "/api/dsh-env/health" }));
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("probe failed");
    expect((jsonBody(res) as { data: { host?: unknown } }).data.host).toBeUndefined();
  });

  it("accepts the DSH desktop dsh-app://app origin on loopback", async () => {
    const healthResponse = await call(
      health,
      request({ headers: { host: "127.0.0.1:3000", origin: "dsh-app://app" } }),
    );
    expect(healthResponse.statusCode).toBe(200);

    const toolResponse = await call(
      tool,
      request({
        method: "POST",
        body: JSON.stringify({ name: "env_list", args: { scope: "user" } }),
        headers: {
          host: "127.0.0.1:3000",
          origin: "dsh-app://app",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
      }),
    );
    expect(toolResponse.statusCode).toBe(200);
    expect(jsonBody(toolResponse)).toMatchObject({ ok: true });
  });

  it("accepts the DSH desktop request when the custom protocol drops Origin", async () => {
    const toolResponse = await call(
      tool,
      request({
        method: "POST",
        body: JSON.stringify({ name: "env_list", args: { scope: "user" } }),
        headers: {
          host: "127.0.0.1:3000",
          origin: "",
          "content-type": "application/json",
          "x-dsh-env-desktop": "1",
        },
      }),
    );
    expect(toolResponse.statusCode).toBe(200);
    expect(jsonBody(toolResponse)).toMatchObject({ ok: true });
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

    const badHost = await call(health, request({ headers: { host: "evil.example" } }));
    expect(badHost.statusCode).toBe(403);

    const rebindingHost = await call(health, request({ headers: { host: "127.evil.example" } }));
    expect(rebindingHost.statusCode).toBe(403);

    const missingOrigin = await call(
      tool,
      request({
        method: "POST",
        body: JSON.stringify({ name: "env_list", args: {} }),
        headers: { host: "127.0.0.1:3000", "content-type": "application/json", origin: "" },
      }),
    );
    expect(missingOrigin.statusCode).toBe(403);

    const markerCrossOrigin = await call(
      tool,
      request({
        method: "POST",
        body: JSON.stringify({ name: "env_list", args: {} }),
        headers: {
          host: "127.0.0.1:3000",
          "content-type": "application/json",
          origin: "https://evil.example",
          "x-dsh-env-desktop": "1",
        },
      }),
    );
    expect(markerCrossOrigin.statusCode).toBe(403);

    const crossSite = await call(
      tool,
      request({
        method: "POST",
        body: JSON.stringify({ name: "env_list", args: {} }),
        headers: {
          "content-type": "application/json",
          origin: "http://127.0.0.1",
          "sec-fetch-site": "cross-site",
        },
      }),
    );
    expect(crossSite.statusCode).toBe(403);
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
    journalCalls = 0;
    runtimeCalls = 0;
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
    expect(journalCalls).toBe(0);
    expect(runtimeCalls).toBe(0);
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

  it("serves the PATH probe with the saved selection", async () => {
    pathCalls.length = 0;
    const res = await call(
      paths,
      request({
        url: "/api/dsh-env/paths?scope=user&sources=user,sys&verify=0",
        headers: { host: "127.0.0.1" },
      }),
    );
    expect(res.statusCode).toBe(200);
    const data = jsonBody(res).data as {
      scope: string;
      settings: { sources: string[] };
      segments: Array<{ dir: string; hits: Array<{ runtimeId: string }> }>;
      warnings: string[];
    };
    expect(data.scope).toBe("user");
    expect(data.settings.sources).toEqual(["process", "user"]);
    expect(data.segments[0]?.dir).toBe("C:\\node\\v24.11.0");
    expect(data.segments[0]?.hits[0]?.runtimeId).toBe("node");
    expect(data.warnings).toEqual(["示例告警"]);
    expect(pathCalls.at(-1)).toMatchObject({
      scope: "user",
      sources: ["user", "sys"],
      verify: false,
    });

    const named = await call(
      paths,
      request({
        url: "/api/dsh-env/paths?scope=project:demo",
        headers: { host: "127.0.0.1" },
      }),
    );
    expect((jsonBody(named).data as { scope: string }).scope).toBe("project:demo");
    expect(pathCalls.at(-1)).toMatchObject({ scope: "project:demo" });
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

describe("R39 health and error observability routes", () => {
  it("reports locked core, audit errors, recent failures and runtime persistence warnings", async () => {
    const lastFailure = {
      ts: "2026-12-23T01:02:03.000Z",
      traceId: "9f3c2a1b",
      source: "tool",
      op: "env_set",
      code: "E_UNSAFE_WRITE",
      message: "protected key refused",
    };
    const routes = createRoutes(
      {
        tools,
        get: (name: string, required: boolean) =>
          required
            ? undefined
            : name === "envCore"
              ? {
                  hostContract: () => ({ version: "0.3.0-rc.4", tier: "verified" }),
                  healthSnapshot: () => ({
                    status: "locked",
                    state: "locked",
                    ready: false,
                    warnings: ["state locked by another host"],
                    error: { code: "E_STATE_LOCKED", message: "state locked" },
                    auditArchive: {
                      enabled: true,
                      restored: false,
                      pending: 0,
                      errors: ["EIO: audit archive unreadable"],
                    },
                    diagnostics: { recentFailures: 2, lastFailure },
                  }),
                  recordFailure: vi.fn(),
                  recordDiagnostic: vi.fn(),
                }
              : name === "envRuntime"
                ? {
                    healthSnapshot: () => ({
                      status: "degraded",
                      persistenceFailure: "runtime.json disk full",
                      jobs: { total: 2, running: 1, failed: 1, interrupted: 0 },
                    }),
                  }
                : undefined,
      } as unknown as Context,
      config,
    );
    const health = routes.find((item) => item.path === "/api/dsh-env/health")!;
    const res = await call(health, request({ method: "GET", url: "/api/dsh-env/health" }));
    expect(res.statusCode).toBe(200);
    const body = jsonBody(res) as {
      ok: boolean;
      data: {
        status: string;
        degraded: boolean;
        ready: boolean;
        state: string;
        warnings: string[];
        auditArchiveErrors: string[];
        failures: number;
        lastFailure?: { code?: string; traceId?: string };
        runtime?: { status?: string; persistenceFailure?: string; jobs?: { failed?: number } };
        traceId: string;
      };
    };
    expect(body.ok).toBe(true);
    expect(body.data).toMatchObject({
      status: "locked",
      degraded: true,
      ready: false,
      state: "locked",
      failures: 2,
      auditArchiveErrors: ["EIO: audit archive unreadable"],
      lastFailure: { code: "E_UNSAFE_WRITE", traceId: "9f3c2a1b" },
      runtime: {
        status: "degraded",
        persistenceFailure: "runtime.json disk full",
        jobs: { failed: 1 },
      },
    });
    expect(body.data.warnings).toEqual(
      expect.arrayContaining([
        "state locked by another host",
        "runtime persistence: runtime.json disk full",
      ]),
    );
    expect(body.data.traceId).toMatch(/^[a-f0-9]{16}$/u);
  });

  it("degrades health with a generic warning when the host probe throws", async () => {
    const recordDiagnostic = vi.fn();
    const routes = createRoutes(
      {
        tools,
        get: (name: string, required: boolean) =>
          required
            ? undefined
            : name === "envCore"
              ? {
                  hostContract: () => {
                    throw new Error("probe failed with secret");
                  },
                  recordDiagnostic,
                }
              : undefined,
      } as unknown as Context,
      config,
    );
    const health = routes.find((item) => item.path === "/api/dsh-env/health")!;
    const res = await call(health, request({ method: "GET", url: "/api/dsh-env/health" }));
    const body = jsonBody(res) as {
      data: { status: string; degraded: boolean; host?: unknown; warnings: string[] };
    };
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("probe failed with secret");
    expect(body.data.host).toBeUndefined();
    expect(body.data.status).toBe("degraded");
    expect(body.data.degraded).toBe(true);
    expect(body.data.warnings).toContain("host capability probe unavailable");
    expect(recordDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "health.host_probe_failed",
        source: "http",
        message: "probe failed with secret",
      }),
    );
  });

  it("records local validation failures once with a trace id", async () => {
    const recordFailure = vi.fn();
    const routes = createRoutes(
      {
        tools,
        get: (name: string, required: boolean) =>
          required ? undefined : name === "envCore" ? { recordFailure } : undefined,
      } as unknown as Context,
      config,
    );
    const tool = routes.find((item) => item.path === "/api/dsh-env/tool")!;
    const res = await call(
      tool,
      request({
        method: "POST",
        url: "/api/dsh-env/tool",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: 42 }),
      }),
    );
    expect(res.statusCode).toBe(400);
    const body = jsonBody(res) as {
      error: { code: string; message: string; traceId: string };
    };
    expect(body.error).toMatchObject({ code: "E_VALUE_INVALID", message: "name is required" });
    expect(body.error.traceId).toMatch(/^[a-f0-9]{16}$/u);
    expect(recordFailure).toHaveBeenCalledTimes(1);
    expect(recordFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        traceId: body.error.traceId,
        source: "http",
        op: "http:POST /api/dsh-env/tool",
        code: "E_VALUE_INVALID",
        message: "name is required",
      }),
    );
  });

  it("preserves a tool-attached trace id without appending a duplicate failure", async () => {
    const recordFailure = vi.fn();
    const failingTools: ToolRegistry = {
      get: () => ({
        execute: async () => {
          throw new EnvError(ErrorCode.unsafeWrite, "protected key refused", {
            details: { traceId: "9f3c2a1b" },
          });
        },
      }),
    };
    const routes = createRoutes(
      {
        tools: failingTools,
        get: (name: string, required: boolean) =>
          required ? undefined : name === "envCore" ? { recordFailure } : undefined,
      } as unknown as Context,
      config,
    );
    const tool = routes.find((item) => item.path === "/api/dsh-env/tool")!;
    const res = await call(
      tool,
      request({
        method: "POST",
        url: "/api/dsh-env/tool",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "env_list", args: { scope: "user" } }),
      }),
    );
    expect(res.statusCode).toBe(400);
    const body = jsonBody(res) as {
      error: { code: string; message: string; traceId?: string; details?: { traceId?: string } };
    };
    expect(body.error).toMatchObject({
      code: "E_UNSAFE_WRITE",
      message: "protected key refused",
      traceId: "9f3c2a1b",
      details: { traceId: "9f3c2a1b" },
    });
    expect(recordFailure).not.toHaveBeenCalled();
  });

  it("classifies unknown and unregistered panel tools with stable EnvError codes", async () => {
    await expect(invokeTool(tools, "not_exposed", {})).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(invokeTool({}, "env_list", {})).rejects.toMatchObject({
      code: "E_STATE_INCONSISTENT",
    });
  });
});
