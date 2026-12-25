import { Context } from "@deepseek-ai/cordis";
import { runtimeTools } from "../src/runtime-tools.js";

export interface Call {
  method: string;
  args: unknown[];
}

export function fakeRuntime(calls: Call[]) {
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

export function contextWithRuntime(calls: Call[]): Context {
  const ctx = new Context();
  ctx.provide("envRuntime", fakeRuntime(calls) as never);
  ctx.provide("envCore", {
    projectFor: async () => ({ id: "project:demo", origin: "D:\\demo" }),
  } as never);
  return ctx;
}

export function tool(ctx: Context, name: string) {
  const found = runtimeTools(ctx).find((row) => row.name === name);
  if (!found?.execute) throw new Error(`missing tool ${name}`);
  return found;
}
