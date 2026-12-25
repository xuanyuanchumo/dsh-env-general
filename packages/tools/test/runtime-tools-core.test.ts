import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";

import { contextWithRuntime, fakeRuntime, tool } from "./runtime-tools-support.js";
import type { Call } from "./runtime-tools-support.js";
describe("runtime tool surface", () => {
  it("lists runtimes and optionally resolves the active scope version", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const rows = (await tool(ctx, "runtime_list").execute!({}, {} as never)) as {
      runtimes: Array<{ id: string; scopeVersion?: string }>;
    };
    expect(rows.runtimes).toHaveLength(1);
    expect(rows.runtimes[0]?.scopeVersion).toBeUndefined();

    const scoped = (await tool(ctx, "runtime_list").execute!(
      { scope: "project" },
      {} as never,
    )) as { runtimes: Array<{ scopeVersion?: string }> };
    expect(scoped.runtimes[0]?.scopeVersion).toBe("22.22.1");
    expect(calls.map((call) => call.method)).toEqual(["list", "list", "current"]);

    const batchedCalls: Call[] = [];
    const batchedCtx = new Context();
    batchedCtx.provide("envRuntime", {
      list: async () => [{ id: "node" }, { id: "python" }],
      current: async () => "fallback",
      currentMany: async (ids: string[], scope: string) => {
        batchedCalls.push({ method: "currentMany", args: [ids, scope] });
        return { node: "22.22.1", python: "3.12.0" };
      },
    } as never);
    const batched = (await tool(batchedCtx, "runtime_list").execute!(
      { scope: "user" },
      {} as never,
    )) as { runtimes: Array<{ scopeVersion?: string }> };
    expect(batched.runtimes.map((row) => row.scopeVersion)).toEqual(["22.22.1", "3.12.0"]);
    expect(batchedCalls).toEqual([{ method: "currentMany", args: [["node", "python"], "user"] }]);
  });

  it("previews ecosystem version files and resolves the project scope", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const result = (await tool(ctx, "runtime_import").execute!(
      { cwd: "D:\\demo", apply: false },
      {} as never,
    )) as { scope: string; files: Array<{ file: string }> };
    expect(result.scope).toBe("project:demo");
    expect(result.files[0]?.file).toBe(".nvmrc");
    expect(calls).toEqual([
      {
        method: "applyVersionFiles",
        args: ["D:\\demo", "project:demo", { apply: false, force: false }],
      },
    ]);
  });

  it("exports, verifies and applies a lock with resolved project scope", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    await tool(ctx, "runtime_lockfile").execute!(
      {
        action: "export",
        cwd: "D:\\demo",
        runtimes: ["node"],
        write: true,
      },
      {} as never,
    );
    await tool(ctx, "runtime_lockfile").execute!(
      { action: "verify", cwd: "D:\\demo" },
      {} as never,
    );
    await tool(ctx, "runtime_lockfile").execute!(
      {
        action: "apply",
        cwd: "D:\\demo",
        apply: true,
        force: true,
        strict: true,
      },
      {} as never,
    );
    expect(calls).toEqual([
      {
        method: "exportRuntimeLock",
        args: [
          {
            cwd: "D:\\demo",
            runtimes: ["node"],
            scope: "project:demo",
            write: true,
          },
        ],
      },
      {
        method: "verifyRuntimeLock",
        args: [{ cwd: "D:\\demo", scope: "project:demo" }],
      },
      {
        method: "applyRuntimeLock",
        args: [
          {
            cwd: "D:\\demo",
            scope: "project:demo",
            apply: true,
            force: true,
            strict: true,
          },
        ],
      },
    ]);
    await expect(
      tool(ctx, "runtime_lockfile").execute!({ action: "bogus" }, {} as never),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
  });

  it("handles lock defaults, explicit files and an unresolved project", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    await tool(ctx, "runtime_lockfile").execute!(
      { action: "export", cwd: "D:\\demo", scope: "session" },
      {} as never,
    );
    await tool(ctx, "runtime_lockfile").execute!(
      { action: "export", cwd: "D:\\demo", file: "custom.lock.json" },
      {} as never,
    );
    await tool(ctx, "runtime_lockfile").execute!(
      { action: "verify", cwd: "D:\\demo", file: "custom.lock.json" },
      {} as never,
    );
    await tool(ctx, "runtime_lockfile").execute!(
      { action: "apply", cwd: "D:\\demo", file: "custom.lock.json" },
      {} as never,
    );
    expect(calls.map((call) => call.method)).toEqual([
      "exportRuntimeLock",
      "exportRuntimeLock",
      "verifyRuntimeLock",
      "applyRuntimeLock",
    ]);
    expect(calls[0]?.args[0]).toMatchObject({ scope: "session", write: false });
    expect(calls[1]?.args[0]).toMatchObject({ file: "custom.lock.json", scope: "project:demo" });
    expect(calls[3]?.args[0]).toMatchObject({ apply: false, force: false, strict: false });

    const unresolved = new Context();
    unresolved.provide("envRuntime", fakeRuntime(calls) as never);
    unresolved.provide("envCore", { projectFor: async () => undefined } as never);
    await tool(unresolved, "runtime_lockfile").execute!(
      { action: "export", cwd: "D:\\demo" },
      {} as never,
    );
    expect(calls.at(-1)?.args[0]).toMatchObject({ scope: "project" });
  });
});
describe("runtime observability tool", () => {
  it("reads aggregate counters and exports canonical audit rows", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const counters = (await tool(ctx, "runtime_metrics").execute!({}, {} as never)) as {
      metrics: { signatureAttempts: number };
    };
    expect(counters.metrics.signatureAttempts).toBe(3);
    expect(calls.at(-1)?.method).toBe("metrics");

    const audit = (await tool(ctx, "runtime_metrics").execute!({ export: true }, {} as never)) as {
      audit: { generatedAt: string; rows: Array<{ metric: string; value: number }> };
    };
    expect(audit.audit.rows[0]).toMatchObject({ metric: "signatureAttempts", value: 3 });
    expect(audit.audit.generatedAt).toBeTruthy();
    expect(calls.at(-1)?.method).toBe("metricsAudit");
  });
});

describe("runtime path inspection tools", () => {
  it("shows the saved selection and writes it back", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const shown = (await tool(ctx, "runtime_path_config").execute!({}, {} as never)) as {
      settings: { sources: string[]; verify: boolean };
    };
    expect(shown.settings.sources).toEqual(["process", "user"]);
    expect(calls.map((call) => call.method)).toEqual(["pathSettings"]);

    const saved = (await tool(ctx, "runtime_path_config").execute!(
      { action: "addRoot", addRoot: "D:\\sdk\\node", verify: false },
      {} as never,
    )) as { settings: { verify: boolean } };
    expect(saved.settings.verify).toBe(false);
    expect(calls.at(-1)).toMatchObject({
      method: "setPathSettings",
      args: [{ addRoot: "D:\\sdk\\node", verify: false }],
    });
  });

  it("probes the selected scopes and merges the saved settings", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const result = (await tool(ctx, "runtime_path_probe").execute!(
      { sources: ["user", "sys"], verify: false },
      {} as never,
    )) as { settings: { sources: string[] }; summary: { segments: number } };
    expect(result.settings.sources).toEqual(["process", "user"]);
    expect(result.summary.segments).toBe(2);
    expect(calls.at(-1)).toMatchObject({
      method: "pathProbe",
      args: [{ sources: ["user", "sys"], verify: false }],
    });
  });

  it("scans every origin and switches to a discovered directory", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const scan = (await tool(ctx, "runtime_scan").execute!(
      { runtimeId: "node", verify: true, includePath: true },
      {} as never,
    )) as { runtimeId: string; rows: Array<{ version: string }> };
    expect(scan.rows[0]?.version).toBe("22.22.1");

    const preview = await tool(ctx, "runtime_use_path").execute!(
      { runtimeId: "node", dir: "D:\\sdk\\v24.11.0", scope: "project", dryRun: true },
      {} as never,
    );
    expect(preview).toBeDefined();
    expect(calls.at(-1)).toMatchObject({
      method: "usePath",
      args: [
        "node",
        "D:\\sdk\\v24.11.0",
        "project",
        { home: undefined, force: false, verify: undefined, dryRun: true },
      ],
    });

    const switched = (await tool(ctx, "runtime_use_path").execute!(
      { runtimeId: "node", dir: "D:\\sdk\\v24.11.0", scope: "project", verify: false },
      {} as never,
    )) as { verified: boolean };
    expect(switched.verified).toBe(true);
    expect(calls.at(-1)).toMatchObject({
      method: "usePath",
      args: [
        "node",
        "D:\\sdk\\v24.11.0",
        "project",
        { home: undefined, force: false, verify: false, dryRun: false },
      ],
    });
  });
});

describe("runtime tool failures", () => {
  it("fails loudly when envRuntime is not composed", async () => {
    const ctx = new Context();
    await expect(tool(ctx, "runtime_list").execute!({}, {} as never)).rejects.toMatchObject({
      code: "E_STATE_INCONSISTENT",
    });
  });
});

describe("runtime tool defaults", () => {
  it("fills registration defaults and tolerates missing job ids", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    await tool(ctx, "runtime_add").execute!(
      {
        runtimeId: "custom",
        displayName: "Custom",
        envKey: "CUSTOM_HOME",
        root: "D:\\sdk\\custom",
        exe: "custom.exe",
      },
      {} as never,
    );
    const spec = calls.findLast((call) => call.method === "addRuntime")!.args[0] as Record<
      string,
      unknown
    >;
    expect(spec).toMatchObject({
      adapter: "auto",
      binSubdir: "",
      versionArgs: ["--version"],
      probeHidden: true,
      pathSegments: [],
      sources: [],
    });

    await tool(ctx, "runtime_versions").execute!({ runtimeId: "node" }, {} as never);
    const versions = calls.findLast((call) => call.method === "versions")!;
    expect(versions.args[1]).toMatchObject({ prerelease: false });
    await tool(ctx, "runtime_versions").execute!(
      { runtimeId: "node", prerelease: true, refresh: true },
      {} as never,
    );
    expect(calls.at(-1)?.args[1]).toMatchObject({ prerelease: true, force: true });

    const job = (await tool(ctx, "runtime_job").execute!(
      { action: "get", jobId: "missing" },
      {} as never,
    )) as { job: unknown };
    expect(job.job).toBeNull();
  });
});
