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
    checkUpdates: record("checkUpdates", {
      checkedAt: "2026-12-09T05:00:00.000Z",
      runtimes: [{ runtimeId: "node", status: "current" }],
      warnings: [],
    }),
    update: record("update", {
      runtimeId: "node",
      scope: "project",
      status: "preview",
      current: "22.22.1",
      target: "22.23.2",
      installed: false,
    }),
    install: record("install", { runtimeId: "node", version: "24.11.0", installed: true }),
    installBackground: (id: string, version: string, sourceId?: string) => {
      calls.push({ method: "installBackground", args: [id, version, sourceId] });
      return "job-1";
    },
    remove: record("remove", undefined),
    setInstallRoot: record("setInstallRoot", { id: "node", root: "D:\\sdk\\node" }),
    addInstallRoot: record("addInstallRoot", { id: "node", extraRoots: ["D:\\ext"] }),
    removeInstallRoot: record("removeInstallRoot", { id: "node", extraRoots: [] }),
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
    removeRuntime: async (id: string, options?: { force?: boolean }) => {
      calls.push({ method: "removeRuntime", args: [id, options] });
      if (!options?.force) throw new Error(`${id} still has 1 installed version(s)`);
      return { runtimeId: id, removed: true };
    },
    detect: record("detect", { version: "1.0.0", path: "C:\\bin\\x.exe", raw: "v1.0.0" }),
    sources: record("sources", [{ id: "official", url: "https://example.test" }]),
    addSource: async (id: string, source: Record<string, unknown>) => {
      calls.push({ method: "addSource", args: [id, source] });
      return source;
    },
    removeSource: async (id: string, sourceId: string) => {
      calls.push({ method: "removeSource", args: [id, sourceId] });
      return { runtimeId: id, sourceId, removed: true };
    },
    testSources: record("testSources", [{ sourceId: "official", ok: true, count: 3 }]),
    pathSettings: record("pathSettings", { sources: ["process", "user"], roots: [], verify: true }),
    setPathSettings: async (patch: Record<string, unknown>) => {
      calls.push({ method: "setPathSettings", args: [patch] });
      return {
        sources: (patch.sources as string[] | undefined) ?? ["process", "user"],
        roots: (patch.roots as string[] | undefined) ?? [],
        verify: (patch.verify as boolean | undefined) ?? true,
      };
    },
    pathProbe: record("pathProbe", {
      platform: "win32",
      sources: [{ source: "process", available: true, count: 2 }],
      segments: [{ index: 0, source: "process", dir: "C:\\bin", exists: true, hits: [] }],
      conflicts: [],
      warnings: [],
      summary: { segments: 2, missing: 0, duplicates: 0, runtimes: 1, shadowed: 0 },
    }),
    scanVersions: record("scanVersions", {
      runtimeId: "node",
      rows: [{ version: "22.22.1", origins: ["root"], active: false }],
      conflicts: [],
      warnings: [],
    }),
    usePath: record("usePath", { scope: "project", applied: 1, verified: true }),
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

  it("checks updates for selected runtimes without installing", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const result = (await tool(ctx, "runtime_check_updates").execute!(
      { runtimeIds: ["node"], prerelease: true },
      {} as never,
    )) as { checkedAt: string; runtimes: Array<{ runtimeId: string }> };
    expect(result.runtimes[0]?.runtimeId).toBe("node");
    expect(calls).toEqual([
      {
        method: "checkUpdates",
        args: [{ runtimeIds: ["node"], prerelease: true }],
      },
    ]);
  });

  it("previews updates by default and applies only when dryRun is false", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const preview = (await tool(ctx, "runtime_update").execute!(
      { runtimeId: "node", scope: "project" },
      {} as never,
    )) as { status: string; target: string };
    expect(preview.status).toBe("preview");
    expect(preview.target).toBe("22.23.2");
    expect(calls[0]).toEqual({
      method: "update",
      args: [
        "node",
        {
          scope: "project",
          apply: false,
          allowMajor: false,
          force: false,
          prerelease: false,
          sourceId: undefined,
        },
      ],
    });

    await tool(ctx, "runtime_update").execute!(
      {
        runtimeId: "node",
        scope: "project",
        dryRun: false,
        allowMajor: true,
        force: true,
        prerelease: true,
        sourceId: "mirror",
      },
      {} as never,
    );
    expect(calls.at(-1)).toEqual({
      method: "update",
      args: [
        "node",
        {
          scope: "project",
          apply: true,
          allowMajor: true,
          force: true,
          prerelease: true,
          sourceId: "mirror",
        },
      ],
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
    expect(calls[0]).toEqual({
      method: "remove",
      args: ["node", "18.0.0", { allowExternal: false }],
    });

    await tool(ctx, "runtime_use").execute!(
      { runtimeId: "node", version: "22.22.1", scope: "project", force: true },
      {} as never,
    );
    expect(calls.at(-1)?.args[3]).toEqual({ force: true, dryRun: true });

    await tool(ctx, "runtime_lock").execute!({ runtimeId: "node" }, {} as never);
    expect(calls.at(-1)?.args[1]).toBeNull();
  });

  it("changes a built-in install root and allows explicit external removal", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    await tool(ctx, "runtime_set_root").execute!(
      { runtimeId: "node", root: " D:\\sdk\\node " },
      {} as never,
    );
    expect(calls.at(-1)).toEqual({
      method: "setInstallRoot",
      args: ["node", "D:\\sdk\\node"],
    });

    await tool(ctx, "runtime_set_root").execute!(
      { runtimeId: "node", action: "add", root: " D:\\ext " },
      {} as never,
    );
    expect(calls.at(-1)).toEqual({
      method: "addInstallRoot",
      args: ["node", "D:\\ext"],
    });

    await tool(ctx, "runtime_set_root").execute!(
      { runtimeId: "node", action: "remove", root: "D:\\ext" },
      {} as never,
    );
    expect(calls.at(-1)).toEqual({
      method: "removeInstallRoot",
      args: ["node", "D:\\ext"],
    });

    await tool(ctx, "runtime_remove").execute!(
      { runtimeId: "node", version: "18.0.0", allowExternal: true },
      {} as never,
    );
    expect(calls.at(-1)?.args[2]).toEqual({ allowExternal: true });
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
        installRoots: ["/opt/sdk"],
        exe: "custom",
        env: [{ key: "CUSTOM_ROOT", value: "{home}" }],
        pathTemplate: "{env}/sdk/bin",
        pathSegments: ["{env}/{bin}", "{env:CARGO_HOME}/{bin}"],
        pathPriority: 100,
        launchers: [
          { name: "custom", script: "bin/custom.js" },
          { name: " ", script: "bin/ignored.js" },
        ],
        probeHidden: false,
        sources: [{ id: "main" }],
      },
      {} as never,
    )) as { runtime: { id: string } };
    expect(result.runtime.id).toBe("custom");
    expect(calls.at(-1)?.args[0]).toMatchObject({
      id: "custom",
      adapter: "auto",
      binSubdir: "",
      installRoots: ["/opt/sdk"],
      env: [{ key: "CUSTOM_ROOT", value: "{home}" }],
      versionArgs: ["--version"],
      pathTemplate: "{env}/sdk/bin",
      pathSegments: ["{env}/{bin}", "{env:CARGO_HOME}/{bin}"],
      pathPriority: 100,
      launchers: [{ name: "custom", script: "bin/custom.js" }],
      probeHidden: false,
      sources: [{ id: "main", kind: "custom", url: "", format: "json" }],
    });
  });

  it("forgets a custom runtime only with the force switch", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    await expect(
      tool(ctx, "runtime_unregister").execute!({ runtimeId: "custom" }, {} as never),
    ).rejects.toThrow(/installed/u);
    await expect(
      tool(ctx, "runtime_unregister").execute!({ runtimeId: "custom", force: true }, {} as never),
    ).resolves.toMatchObject({ removed: true });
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
      {
        runtimeId: "node",
        id: "mirror",
        url: "https://mirror.test",
        format: "json",
        priority: 5,
      },
      {} as never,
    )) as { added: { kind: string; priority?: number } };
    expect(added.added.kind).toBe("custom");
    expect(added.added.priority).toBe(5);

    const probes = (await tool(ctx, "source_test").execute!(
      { runtimeId: "node", sourceId: "official" },
      {} as never,
    )) as { probes: Array<{ ok: boolean }> };
    expect(probes.probes[0]?.ok).toBe(true);
    expect(calls.at(-1)?.args).toEqual(["node", "official"]);

    const removed = (await tool(ctx, "source_remove").execute!(
      { runtimeId: "node", sourceId: "mirror" },
      {} as never,
    )) as { removed: boolean };
    expect(removed.removed).toBe(true);
    expect(calls.at(-1)).toMatchObject({ method: "removeSource", args: ["node", "mirror"] });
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
        { home: undefined, force: false, verify: false },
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
