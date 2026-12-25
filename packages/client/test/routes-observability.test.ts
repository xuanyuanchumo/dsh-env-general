import { describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvError, ErrorCode } from "dsh-env-core";
import { createRoutes, invokeTool, type ToolRegistry } from "../src/index.js";
import { call, config, jsonBody, request, tools } from "./routes-support.js";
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
