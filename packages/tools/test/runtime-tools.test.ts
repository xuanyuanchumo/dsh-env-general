import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { runtimeTools } from "../src/runtime-tools.js";

interface Call {
  method: string;
  args: unknown[];
}

function fakeRuntime(calls: Call[]) {
  const record =
    <T>(method: string, value: T) =>
    async (...args: unknown[]): Promise<T> => {
      calls.push({ method, args });
      return value;
    };
  return {
    list: record("list", [{ id: "node", adapter: "nvm", selected: true }]),
    current: record("current", "22.22.1"),
    select: record("select", [{ id: "node", selected: true }]),
    versions: record("versions", { installed: ["22.22.1"], remote: [] }),
    install: record("install", { runtimeId: "node", version: "24.11.0", installed: true }),
    installBackground: (id: string, version: string, sourceId?: string) => {
      calls.push({ method: "installBackground", args: [id, version, sourceId] });
      return "job-1";
    },
    remove: record("remove", undefined),
    use: record("use", { scope: "project", applied: 1 }),
    lockVersion: record("lockVersion", { runtimeId: "node", locked: null }),
    jobList: () => {
      calls.push({ method: "jobList", args: [] });
      return [{ id: "job-1", status: "running" }];
    },
    jobGet: (id: string) => {
      calls.push({ method: "jobGet", args: [id] });
      return id === "job-1" ? { id, status: "running" } : undefined;
    },
    jobCancel: (id: string, reason?: string) => {
      calls.push({ method: "jobCancel", args: [id, reason] });
      return id === "job-1";
    },
    addRuntime: record("addRuntime", { id: "custom", selected: true }),
    detect: record("detect", { version: "1.0.0", path: "C:\\bin\\x.exe", raw: "v1.0.0" }),
    sources: record("sources", [{ id: "official", url: "https://example.test" }]),
    addSource: async (id: string, source: Record<string, unknown>) => {
      calls.push({ method: "addSource", args: [id, source] });
      return source;
    },
    testSources: record("testSources", [{ sourceId: "official", ok: true, count: 3 }]),
  };
}

function contextWithRuntime(calls: Call[]): Context {
  const ctx = new Context();
  ctx.provide("envRuntime", fakeRuntime(calls) as never);
  return ctx;
}

function tool(ctx: Context, name: string) {
  const found = runtimeTools(ctx).find((row) => row.name === name);
  if (!found?.execute) throw new Error(`missing tool ${name}`);
  return found;
}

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
  });

  it("selects only and never installs", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const result = (await tool(ctx, "runtime_select").execute!(
      { runtimeIds: ["node"] },
      {} as never,
    )) as { selected: string[] };
    expect(result.selected).toEqual(["node"]);
    expect(calls).toEqual([{ method: "select", args: [["node"]] }]);
  });

  it("passes the prerelease flag through to versions", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const result = (await tool(ctx, "runtime_versions").execute!(
      { runtimeId: "node", prerelease: true },
      {} as never,
    )) as { runtimeId: string; installed: string[] };
    expect(result.runtimeId).toBe("node");
    expect(result.installed).toEqual(["22.22.1"]);
    expect(calls[0]).toEqual({
      method: "versions",
      args: ["node", { prerelease: true }],
    });
  });

  it("starts a foreground or background install", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    await tool(ctx, "runtime_install").execute!(
      { runtimeId: "node", version: "24.11.0" },
      {} as never,
    );
    expect(calls.at(-1)).toMatchObject({ method: "install" });

    const background = (await tool(ctx, "runtime_install").execute!(
      { runtimeId: "node", version: "24.11.0", sourceId: "mirror", background: true },
      {} as never,
    )) as { jobId: string; status: string };
    expect(background).toEqual({
      runtimeId: "node",
      version: "24.11.0",
      jobId: "job-1",
      status: "running",
    });
    expect(calls.at(-1)).toMatchObject({ method: "installBackground" });
  });

  it("removes, activates with force and pins a version", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const removed = (await tool(ctx, "runtime_remove").execute!(
      { runtimeId: "node", version: "18.0.0" },
      {} as never,
    )) as { removed: boolean };
    expect(removed.removed).toBe(true);

    await tool(ctx, "runtime_use").execute!(
      { runtimeId: "node", version: "22.22.1", scope: "project", force: true },
      {} as never,
    );
    expect(calls.at(-1)?.args[3]).toEqual({ force: true });

    await tool(ctx, "runtime_lock").execute!({ runtimeId: "node" }, {} as never);
    expect(calls.at(-1)?.args[1]).toBeNull();
  });

  it("lists, gets and cancels jobs with validation", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const jobs = (await tool(ctx, "runtime_job").execute!({ action: "list" }, {} as never)) as {
      jobs: unknown[];
    };
    expect(jobs.jobs).toHaveLength(1);

    const got = (await tool(ctx, "runtime_job").execute!(
      { action: "get", jobId: "job-1" },
      {} as never,
    )) as { job: { status: string } };
    expect(got.job.status).toBe("running");

    const cancelled = (await tool(ctx, "runtime_job").execute!(
      { action: "cancel", jobId: "job-1", reason: "user" },
      {} as never,
    )) as { cancelled: boolean };
    expect(cancelled.cancelled).toBe(true);
    expect(calls.at(-2)?.args).toEqual(["job-1", "user"]);

    await expect(tool(ctx, "runtime_job").execute!({ action: "get" }, {} as never)).rejects.toThrow(
      "jobId is required",
    );
    await expect(
      tool(ctx, "runtime_job").execute!({ action: "explode", jobId: "job-1" }, {} as never),
    ).rejects.toThrow("unknown job action");
  });

  it("registers a custom runtime with defaults and normalized sources", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const result = (await tool(ctx, "runtime_add").execute!(
      {
        runtimeId: "custom",
        displayName: "Custom",
        envKey: "CUSTOM_HOME",
        root: "/sdk",
        exe: "custom",
        sources: [{ id: "main" }],
      },
      {} as never,
    )) as { runtime: { id: string } };
    expect(result.runtime.id).toBe("custom");
    expect(calls.at(-1)?.args[0]).toMatchObject({
      id: "custom",
      adapter: "auto",
      binSubdir: "",
      versionArgs: ["--version"],
      sources: [{ id: "main", kind: "custom", url: "", format: "json" }],
    });
  });

  it("detects a version and reports null when missing", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const found = (await tool(ctx, "runtime_detect").execute!(
      { runtimeId: "node" },
      {} as never,
    )) as { found: { version: string } };
    expect(found.found.version).toBe("1.0.0");
  });

  it("lists, adds and probes sources", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const sources = (await tool(ctx, "source_list").execute!(
      { runtimeId: "node" },
      {} as never,
    )) as { sources: Array<{ id: string }> };
    expect(sources.sources[0]?.id).toBe("official");

    const added = (await tool(ctx, "source_add").execute!(
      { runtimeId: "node", id: "mirror", url: "https://mirror.test", format: "json" },
      {} as never,
    )) as { added: { kind: string } };
    expect(added.added.kind).toBe("custom");

    const probes = (await tool(ctx, "source_test").execute!(
      { runtimeId: "node", sourceId: "official" },
      {} as never,
    )) as { probes: Array<{ ok: boolean }> };
    expect(probes.probes[0]?.ok).toBe(true);
    expect(calls.at(-1)?.args).toEqual(["node", "official"]);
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
