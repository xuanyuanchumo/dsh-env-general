import { describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";

import { createRoutes, type ToolRegistry } from "../src/index.js";
import { call, config, jsonBody, request, tools } from "./routes-support.js";
describe("panel HTTP routes", () => {
  const routes = createRoutes({ tools } as unknown as Context, config);
  const os = routes.find((route) => route.path === "/api/dsh-env/os")!;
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
});
