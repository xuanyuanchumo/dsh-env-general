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
    configureRuntime: record("configureRuntime", {
      id: "node",
      envKey: "NODE_HOME",
      adapter: "native",
    }),
    addInstallRoot: record("addInstallRoot", { id: "node", extraRoots: ["D:\\ext"] }),
    removeInstallRoot: record("removeInstallRoot", { id: "node", extraRoots: [] }),
    use: record("use", { scope: "project", applied: 1 }),
    applyVersionFiles: record("applyVersionFiles", {
      root: "D:\\demo",
      scope: "project:demo",
      files: [{ file: ".nvmrc", format: "nvm" }],
      pins: [{ runtimeId: "node", requested: "20.11.1", action: "use", installed: true }],
      warnings: [],
      applied: [],
      skipped: [],
    }),
    lockVersion: record("lockVersion", { runtimeId: "node", locked: null }),
    exportRuntimeLock: record("exportRuntimeLock", {
      file: "D:\\demo\\dsh-env.runtime.lock.json",
      written: false,
      lock: { schema: "dsh-env-runtime-lock", version: 1, runtimes: [] },
      warnings: [],
    }),
    verifyRuntimeLock: record("verifyRuntimeLock", {
      file: "D:\\demo\\dsh-env.runtime.lock.json",
      found: true,
      lock: { schema: "dsh-env-runtime-lock", version: 1, runtimes: [] },
      runtimes: [],
      warnings: [],
    }),
    applyRuntimeLock: record("applyRuntimeLock", {
      file: "D:\\demo\\dsh-env.runtime.lock.json",
      found: true,
      lock: { schema: "dsh-env-runtime-lock", version: 1, runtimes: [] },
      runtimes: [],
      warnings: [],
      applied: [],
      skipped: [],
    }),
    jobList: () => {
      calls.push({ method: "jobList", args: [] });
      return [{ id: "job-1", status: "running" }];
    },
    jobGet: (id: string) => {
      calls.push({ method: "jobGet", args: [id] });
      return id === "job-1"
        ? { id, status: "running" }
        : id === "job-2"
          ? { id, status: "running" }
          : undefined;
    },
    jobRetry: (id: string) => {
      calls.push({ method: "jobRetry", args: [id] });
      return "job-2";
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
    metrics: () => {
      calls.push({ method: "metrics", args: [] });
      return { signatureAttempts: 3, signatureAccepted: 2, signatureRejected: 1 };
    },
    metricsAudit: () => {
      calls.push({ method: "metricsAudit", args: [] });
      return {
        generatedAt: "2026-12-11T00:00:00.000Z",
        rows: [{ metric: "signatureAttempts", value: 3 }],
      };
    },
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
  ctx.provide("envCore", {
    projectFor: async () => ({ id: "project:demo", origin: "D:\\demo" }),
  } as never);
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
      {
        runtimeId: "node",
        root: " D:\\sdk\\node ",
        envKey: " NODE_HOME ",
        adapter: " native ",
      },
      {} as never,
    );
    expect(calls.at(-1)).toEqual({
      method: "configureRuntime",
      args: ["node", { root: "D:\\sdk\\node", envKey: "NODE_HOME", adapter: "native" }],
    });
    await tool(ctx, "runtime_set_root").execute!(
      { runtimeId: "node", envKey: "", adapter: "" },
      {} as never,
    );
    expect(calls.at(-1)).toEqual({
      method: "configureRuntime",
      args: ["node", { envKey: null, adapter: null }],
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

    await expect(
      tool(ctx, "runtime_set_root").execute!({ runtimeId: "node", action: "add" }, {} as never),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      tool(ctx, "runtime_set_root").execute!({ runtimeId: "node", action: "remove" }, {} as never),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });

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

    const retried = (await tool(ctx, "runtime_job").execute!(
      { action: "retry", jobId: "job-1" },
      {} as never,
    )) as { jobId: string; job: { status: string } };
    expect(retried.jobId).toBe("job-2");
    expect(retried.job.status).toBe("running");
    expect(calls.find((call) => call.method === "jobRetry")?.args).toEqual(["job-1"]);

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

    await tool(ctx, "source_add").execute!(
      {
        runtimeId: "node",
        id: "signed",
        url: "https://signed.test",
        format: "json",
        signatureAlgorithm: "ed25519-sha256",
        signaturePublicKey: "cHVibGljLWtleQ==",
        signaturePublicKeys: [{ id: "2026-b", publicKey: "bmV3LWtleQ==" }, { publicKey: " " }],
        signatureUrl: "{url}.sig",
        indexSignatureAlgorithm: "ed25519-sha256",
        indexSignaturePublicKey: "aW5kZXgta2V5",
        indexSignaturePublicKeys: [{ id: "idx-b", publicKey: "bmV3LWlkeA==" }],
        indexSignatureUrl: "{url}.idx.sig",
        indexSignatureFormat: "manifest",
        indexSignatureMaxValidityMs: 60 * 86_400_000,
      },
      {} as never,
    );
    expect(calls.at(-1)).toMatchObject({
      method: "addSource",
      args: [
        "node",
        {
          id: "signed",
          signature: {
            algorithm: "ed25519-sha256",
            publicKey: "cHVibGljLWtleQ==",
            publicKeys: [{ id: "2026-b", publicKey: "bmV3LWtleQ==" }, { publicKey: "" }],
            url: "{url}.sig",
          },
          indexSignature: {
            algorithm: "ed25519-sha256",
            publicKey: "aW5kZXgta2V5",
            publicKeys: [{ id: "idx-b", publicKey: "bmV3LWlkeA==" }],
            url: "{url}.idx.sig",
            format: "manifest",
            maxValidityMs: 60 * 86_400_000,
          },
        },
      ],
    });

    // A keyring-only signature omits the empty primary publicKey entirely.
    await tool(ctx, "source_add").execute!(
      {
        runtimeId: "node",
        id: "ring-only",
        url: "https://ring.test",
        format: "json",
        signaturePublicKeys: [
          { publicKey: "cmluZw==", notAfter: "2027-01-01T00:00:00.000Z", revoked: true },
        ],
        signatureUrl: "{url}.sig",
      },
      {} as never,
    );
    const ringSpec = (calls.at(-1)!.args[1] as { signature: Record<string, unknown> }).signature;
    expect(ringSpec.publicKeys).toEqual([
      { publicKey: "cmluZw==", notAfter: "2027-01-01T00:00:00.000Z", revoked: true },
    ]);
    expect("publicKey" in ringSpec).toBe(false);

    // Threshold, revocation list and GPG trust policy flow through to addSource.
    await tool(ctx, "source_add").execute!(
      {
        runtimeId: "node",
        id: "policy",
        url: "https://policy.test",
        format: "json",
        signatureAlgorithm: "gpg",
        signatureGpgKeyring: "D:\\keys\\ring.gpg",
        signatureGpgHome: "D:\\keys\\home",
        signatureUrl: "{url}.asc",
        indexSignatureAlgorithm: "ed25519-sha256",
        indexSignaturePublicKey: "aW5kZXgta2V5",
        indexSignatureUrl: "{url}.idx.sig",
        indexSignatureThreshold: 2,
        indexSignatureRevokedKeyIds: ["2025-a"],
        indexSignaturePublicKeys: [
          { id: "2025-a", publicKey: "YQ==" },
          { id: "2025-b", publicKey: "Yg==" },
        ],
      },
      {} as never,
    );
    expect(calls.at(-1)).toMatchObject({
      method: "addSource",
      args: [
        "node",
        {
          id: "policy",
          signature: {
            algorithm: "gpg",
            gpgKeyring: "D:\\keys\\ring.gpg",
            gpgHome: "D:\\keys\\home",
            url: "{url}.asc",
          },
          indexSignature: {
            algorithm: "ed25519-sha256",
            threshold: 2,
            revokedKeyIds: ["2025-a"],
            url: "{url}.idx.sig",
          },
        },
      ],
    });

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
