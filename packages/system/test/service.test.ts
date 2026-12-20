import { describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvSystemService, apply, type EnvSystemDeps } from "../src/index.js";

const config = {
  allowSystemWrite: false,
  pathLedger: true,
  protectCriticalKeys: true,
  sanitizeEnv: true,
};

function fakeDeps(platform: NodeJS.Platform): EnvSystemDeps {
  return {
    platform,
    readWindows: vi.fn(async (scope) => ({ PATH: `${scope}-path` })),
    writeWindows: vi.fn(async () => undefined),
    readPosix: vi.fn(async () => ({ PATH: "/usr/bin" })),
    writePosix: vi.fn(async () => undefined),
    readShell: vi.fn(async () => ({
      files: ["profile.ps1"],
      values: { SHELL_ONLY: "1" },
      unresolved: [],
    })),
    isElevated: vi.fn(async () => false),
  };
}

describe("EnvSystemService", () => {
  it("reads machine permission from the core session opt-in and reports elevation", async () => {
    const ctx = new Context();
    ctx.provide("envCore", { machineWriteAllowed: () => true });
    const deps = fakeDeps("win32");
    deps.isElevated = vi.fn(async () => true);
    const service = new EnvSystemService(ctx, config, deps);
    expect(service.capabilities().writes).toEqual(["user", "sys"]);
    await expect(service.isElevated()).resolves.toBe(true);
    await service.write("sys", { set: { A: "1" }, unset: [] });
    expect(deps.writeWindows).toHaveBeenCalledWith("sys", { set: { A: "1" }, unset: [] });
  });

  it("skips the startup warmup when it is disabled", () => {
    const service = new EnvSystemService(
      new Context(),
      { ...config, inventoryWarmup: false },
      fakeDeps("win32"),
    );
    const stop = service.start();
    expect(() => stop()).not.toThrow();
  });

  it("swallows a rejected startup scan instead of surfacing an unhandled rejection", async () => {
    const service = new EnvSystemService(
      new Context(),
      { ...config, inventoryWarmup: true },
      fakeDeps("win32"),
    );
    const inventory = vi.spyOn(service, "inventory").mockRejectedValueOnce(new Error("denied"));
    const stop = service.start();
    await vi.waitFor(() => expect(inventory).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    stop();
    expect(inventory).toHaveBeenCalledTimes(1);
  });

  it("applies a live inventory cache setting without restarting the service", async () => {
    const live = { ...config, inventoryCacheMs: 100 };
    const service = new EnvSystemService(new Context(), live, fakeDeps("win32"));
    const first = await service.inventory(["user"]);
    expect(first.scan.cacheMs).toBe(100);
    live.inventoryCacheMs = 0;
    const second = await service.inventory(["user"]);
    expect(second.scan.cacheMs).toBe(0);
    expect(second.scan.revision).toBe(2);
  });

  it("invalidates on demand and swallows a failed background status scan", async () => {
    const service = new EnvSystemService(new Context(), config, fakeDeps("win32"));
    service.invalidate();
    const inventory = vi.spyOn(service, "inventory").mockRejectedValueOnce(new Error("denied"));
    await expect(service.scanStatus()).resolves.toMatchObject({ state: "idle" });
    await Promise.resolve();
    expect(inventory).toHaveBeenCalledTimes(1);
  });

  it("reports Windows capabilities for read and write scopes", async () => {
    const ctx = new Context();
    const service = new EnvSystemService(ctx, config, fakeDeps("win32"));
    expect(service.capabilities()).toEqual({
      platform: "win32",
      reads: ["user", "sys", "volatile", "shell"],
      writes: ["user"],
    });
    await expect(service.isElevated()).resolves.toBe(false);
    const allowedCtx = new Context();
    allowedCtx.provide("envCore", { machineWriteAllowed: () => true });
    const elevated = new EnvSystemService(allowedCtx, config, fakeDeps("win32"));
    expect(elevated.capabilities().writes).toEqual(["user", "sys"]);
    const legacy = new EnvSystemService(
      new Context(),
      { ...config, allowSystemWrite: true },
      fakeDeps("win32"),
    );
    expect(legacy.capabilities().writes).toEqual(["user"]);
  });

  it("reports POSIX capabilities and reads the shell profile", async () => {
    const deps = fakeDeps("linux");
    const service = new EnvSystemService(new Context(), config, deps);
    await expect(service.isElevated()).resolves.toBe(
      typeof process.getuid === "function" && process.getuid() === 0,
    );
    expect(service.capabilities()).toEqual({
      platform: "linux",
      reads: ["user", "shell"],
      writes: ["user"],
    });
    await expect(service.read("user")).resolves.toEqual({ PATH: "/usr/bin" });
    await expect(service.read("sys")).rejects.toMatchObject({ code: "E_SCOPE_NOT_WRITABLE" });
    await service.write("user", { set: { A: "1" }, unset: [] });
    expect(deps.writePosix).toHaveBeenCalledWith({ set: { A: "1" }, unset: [] });
    await expect(service.write("sys", { set: {}, unset: [] })).rejects.toMatchObject({
      code: "E_SCOPE_NOT_WRITABLE",
    });
  });

  it("reads both Windows scopes and blocks sys writes until enabled", async () => {
    const deps = fakeDeps("win32");
    const service = new EnvSystemService(new Context(), config, deps);
    await expect(service.read("user")).resolves.toEqual({ PATH: "user-path" });
    await expect(service.read("sys")).resolves.toEqual({ PATH: "sys-path" });
    await service.write("user", { set: { A: "1" }, unset: [] });
    expect(deps.writeWindows).toHaveBeenCalledWith("user", { set: { A: "1" }, unset: [] });
    await expect(service.write("sys", { set: {}, unset: [] })).rejects.toMatchObject({
      code: "E_SCOPE_NOT_WRITABLE",
    });

    const ctx = new Context();
    ctx.provide("envCore", { machineWriteAllowed: () => true });
    const elevated = new EnvSystemService(ctx, config, deps);
    await elevated.write("sys", { set: { B: "2" }, unset: [] });
    expect(deps.writeWindows).toHaveBeenCalledWith("sys", { set: { B: "2" }, unset: [] });
  });

  it("restores previous OS values when a write fails midway", async () => {
    const deps = fakeDeps("win32");
    const state: Record<string, string> = { PATH: "user-path", OLD: "old", GONE: "gone" };
    deps.readWindows = vi.fn(async () => ({ ...state }));
    let calls = 0;
    deps.writeWindows = vi.fn(async (_scope, changes) => {
      calls += 1;
      for (const [key, value] of Object.entries(changes.set)) state[key] = value;
      for (const key of changes.unset) delete state[key];
      if (calls === 1) throw new Error("registry write failed");
    });
    const service = new EnvSystemService(new Context(), config, deps);
    await expect(
      service.write("user", { set: { NEW: "new", OLD: "changed" }, unset: ["GONE"] }),
    ).rejects.toThrow(/previous values were restored/u);
    expect(state).toEqual({ PATH: "user-path", OLD: "old", GONE: "gone" });
    expect(deps.writeWindows).toHaveBeenCalledTimes(2);
    expect(deps.writeWindows).toHaveBeenLastCalledWith("user", {
      set: { OLD: "old", GONE: "gone" },
      unset: ["NEW"],
    });
  });

  it("reports both failures when automatic OS restore also fails", async () => {
    const deps = fakeDeps("win32");
    deps.readWindows = vi.fn(async () => ({ KEEP: "1" }));
    deps.writeWindows = vi.fn(async () => {
      throw new Error("access denied");
    });
    const service = new EnvSystemService(new Context(), config, deps);
    await expect(service.write("user", { set: { NEW: "1" }, unset: [] })).rejects.toMatchObject({
      code: "E_PROVIDER_FAILED",
      message: expect.stringMatching(/automatic restore also failed/u),
    });
  });

  it("rejects control characters before touching the OS", async () => {
    const deps = fakeDeps("win32");
    const service = new EnvSystemService(new Context(), config, deps);
    await expect(
      service.write("user", { set: { MULTILINE: "line1\nline2" }, unset: [] }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    expect(deps.writeWindows).not.toHaveBeenCalled();
  });

  it("returns a sanitized or raw child environment", () => {
    process.env.DSH_ENV_TEST_SECRET = "do-not-copy";
    const sanitized = new EnvSystemService(new Context(), config, fakeDeps("linux")).childEnv();
    expect(sanitized).not.toHaveProperty("DSH_ENV_TEST_SECRET");
    const raw = new EnvSystemService(
      new Context(),
      { ...config, sanitizeEnv: false },
      fakeDeps("linux"),
    ).childEnv();
    expect(raw).toHaveProperty("DSH_ENV_TEST_SECRET");
    delete process.env.DSH_ENV_TEST_SECRET;
  });

  it("rejects sys writes on POSIX even when the panel opt-in is active", async () => {
    const ctx = new Context();
    ctx.provide("envCore", { machineWriteAllowed: () => true });
    const service = new EnvSystemService(ctx, config, fakeDeps("darwin"));
    await expect(service.write("sys", { set: {}, unset: [] })).rejects.toMatchObject({
      code: "E_SCOPE_NOT_WRITABLE",
    });
  });

  it("defaults adapters to the current platform and mounts on a context", async () => {
    const ctx = new Context();
    apply(ctx, config);
    const service = new EnvSystemService(new Context(), config);
    expect(service.capabilities().platform).toBe(process.platform);
    expect(service.childEnv()).toHaveProperty("PATH");
    expect(ctx.envSystem).toBeInstanceOf(EnvSystemService);
    if (process.platform === "win32") {
      // Exercises the plugin wiring (broadcast-enabled write adapter) with an
      // empty change set, so the registry is only read, never modified.
      await expect(ctx.envSystem.write("user", { set: {}, unset: [] })).resolves.toBeUndefined();
    }
  }, 20_000);

  it("warms one inventory scan after start without blocking registration", async () => {
    vi.useFakeTimers();
    try {
      const deps = fakeDeps("win32");
      const service = new EnvSystemService(
        new Context(),
        { ...config, inventoryWarmup: true, inventoryCacheMs: 60_000 },
        deps,
      );
      const dispose = service.start();
      expect(deps.readWindows).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60);
      const status = await service.scanStatus();
      expect(status).toMatchObject({
        state: "ready",
        available: 4,
        total: 4,
        stale: false,
      });
      expect(deps.readWindows).toHaveBeenCalledTimes(3);
      expect(deps.readShell).toHaveBeenCalledTimes(1);
      dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries a failed inventory from the next status request", async () => {
    const service = new EnvSystemService(new Context(), config, fakeDeps("win32"));
    const inventory = vi.spyOn(service, "inventory").mockResolvedValue({} as never);
    // Keep the test at the service seam: a cached failure is represented by a
    // stale error projection, and scanStatus must start exactly one retry.
    (service as unknown as { inventoryCache: unknown }).inventoryCache = {
      status: () => ({
        state: "error",
        stale: true,
        refreshing: false,
        revision: 0,
        available: 0,
        unavailable: 3,
        total: 3,
        entries: 0,
        domains: [],
        error: "registry probe failed",
      }),
    };
    const view = await service.scanStatus(["user"]);
    expect(view.state).toBe("error");
    expect(inventory).toHaveBeenCalledWith(["user"], { trigger: "request" });
  });

  it("cancels the deferred scan when the plugin effect is disposed", async () => {
    vi.useFakeTimers();
    try {
      const deps = fakeDeps("win32");
      const service = new EnvSystemService(
        new Context(),
        { ...config, inventoryWarmup: true },
        deps,
      );
      service.start()();
      await vi.advanceTimersByTimeAsync(60);
      expect(deps.readWindows).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("terminal management", () => {
  it("projects terminal inventory, shell capabilities and sampling state", async () => {
    const deps: EnvSystemDeps = {
      ...fakeDeps("linux"),
      readTerminal: vi.fn(async () => ({
        shells: [
          {
            id: "bash:/bin/bash",
            kind: "bash" as const,
            label: "Bash",
            path: "/bin/bash",
            source: "known-path" as const,
            sampleCapable: true,
          },
        ],
        profiles: [
          {
            path: "/home/u/.profile",
            group: "profile" as const,
            exists: true,
            readable: true,
            writable: true,
            managed: true,
            managedKeys: 2,
          },
        ],
      })),
    };
    const service = new EnvSystemService(new Context(), config, deps);
    const info = await service.terminalInfo();
    expect(info).toMatchObject({
      platform: "linux",
      profileWritable: true,
      sampling: { enabled: false, mode: "clean", capable: true, shell: "/bin/bash" },
    });
    expect(info.shells).toHaveLength(1);
    expect(info.profiles[0]).toMatchObject({ managed: true, managedKeys: 2 });
    expect(info.capabilities.reads).toContain("shell");
    expect(deps.readTerminal).toHaveBeenCalledTimes(1);
  });

  it("returns a structured error when the terminal reader fails", async () => {
    const service = new EnvSystemService(new Context(), config, {
      ...fakeDeps("win32"),
      readTerminal: async () => {
        throw new Error("probe offline");
      },
    });
    const info = await service.terminalInfo();
    expect(info).toMatchObject({
      platform: "win32",
      shells: [],
      profiles: [],
      error: "probe offline",
      profileWritable: false,
      sampling: { enabled: false, mode: "clean", capable: false },
    });
    expect(info.sampling.shell).toBeUndefined();
  });

  it("refuses an explicit sample when sampling is disabled", async () => {
    const runShellSample = vi.fn();
    const service = new EnvSystemService(
      new Context(),
      { ...config, sampleShell: false, shellSampleMode: "login" },
      { ...fakeDeps("linux"), runShellSample },
    );
    await expect(service.sampleTerminal()).resolves.toEqual({
      sampled: false,
      reason: "disabled",
      mode: "login",
    });
    expect(runShellSample).not.toHaveBeenCalled();
  });

  it("samples through the bounded runner and returns counts only", async () => {
    const runShellSample = vi.fn(async () => ({
      shell: "/bin/bash",
      values: { PATH: "/usr/bin:/bin:", HOME: "/home/u" },
      truncated: true,
    }));
    const service = new EnvSystemService(
      new Context(),
      { ...config, sampleShell: true, shellSampleMode: "login" },
      { ...fakeDeps("linux"), runShellSample },
    );
    await expect(service.sampleTerminal()).resolves.toEqual({
      sampled: true,
      mode: "login",
      shell: "/bin/bash",
      count: 2,
      truncated: true,
      pathSegments: 2,
    });
    expect(runShellSample).toHaveBeenCalledWith({ platform: "linux", mode: "login" });
  });

  it("persists sampling fields through host settings and invalidates the cache", async () => {
    const mutate = vi.fn(async () => undefined);
    const ctx = new Context();
    ctx.provide("settings", {
      describe: () => [{ ns: "dsh-env-system", revision: 7 }],
      mutate,
    });
    Object.assign(ctx.fiber, { entry: { id: "dsh-env-system" } });
    const service = new EnvSystemService(ctx, config, fakeDeps("linux"));
    const invalidate = vi.spyOn(service, "invalidate");
    const result = await service.configureSampling({ enabled: true, mode: "login" });
    expect(result).toEqual({ updated: true, namespace: "dsh-env-system" });
    expect(mutate).toHaveBeenCalledWith(
      "dsh-env-system",
      [
        { op: "set", path: ["sampleShell"], value: true },
        { op: "set", path: ["shellSampleMode"], value: "login" },
      ],
      7,
    );
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("returns empty_patch without writing and degrades when settings are absent", async () => {
    const service = new EnvSystemService(new Context(), config, fakeDeps("linux"));
    await expect(service.configureSampling({})).resolves.toEqual({
      updated: false,
      reason: "empty_patch",
    });
    const host = new Context();
    Object.assign(host.fiber, { entry: { id: "dsh-env-system" } });
    const withHost = new EnvSystemService(host, config, fakeDeps("linux"));
    await expect(withHost.configureSampling({ enabled: false })).resolves.toEqual({
      updated: false,
      reason: "host_settings_unavailable",
    });
  });
});
