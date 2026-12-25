import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";

import { createRoutes } from "../src/index.js";
import { call, config, jsonBody, pathCalls, request, tools } from "./routes-support.js";
describe("panel HTTP routes", () => {
  const routes = createRoutes({ tools } as unknown as Context, config);
  const health = routes.find((route) => route.path === "/api/dsh-env/health")!;
  const paths = routes.find((route) => route.path === "/api/dsh-env/paths")!;
  const tool = routes.find((route) => route.path === "/api/dsh-env/tool")!;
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
