import { describe, expect, it, vi } from "vitest";
import type { Context } from "@deepseek-ai/cordis";
import {
  PATH_INJECTION_BOUNDARY,
  RUNTIME_SHELL_ENV,
  RUNTIME_SHELL_ENV_DECLARATIONS,
  RuntimeShellEnvBridge,
  configureShellEnvContribution,
  createShellEnvBridge,
  pickRuntimeShellEnv,
} from "../src/shell-env.js";
import { envTools, type EnvToolOptions } from "../src/env-tools.js";
import type { EnvService } from "dsh-env-core";
import type { EnvRuntimeService } from "dsh-env-runtime";

const options: EnvToolOptions = {
  dryRunByDefault: true,
  revealRequiresApproval: true,
  defaultScope: "project",
  syncUserScope: true,
  allowSystemWrite: false,
  shellEnvContribution: true,
};

describe("managed runtime home mappings", () => {
  it("declares only non-reserved DSH_* keys", () => {
    const reserved = new Set([
      "DSH_HOME",
      "DSH_SHELL",
      "DSH_SESSION_ID",
      "DSH_PROFILE",
      "DSH_PROFILE_DIR",
      "DSH_INSTALL_DIR",
      "DSH_NODE_EXECUTABLE",
    ]);
    expect(RUNTIME_SHELL_ENV.length).toBeGreaterThanOrEqual(9);
    for (const row of RUNTIME_SHELL_ENV) {
      expect(row.key).toMatch(/^DSH_[A-Z][A-Z0-9_]*$/u);
      expect(reserved.has(row.key)).toBe(false);
      expect(RUNTIME_SHELL_ENV_DECLARATIONS[row.key]?.description).toBe(row.description);
    }
    expect(Object.keys(RUNTIME_SHELL_ENV_DECLARATIONS)).toHaveLength(RUNTIME_SHELL_ENV.length);
    expect(PATH_INJECTION_BOUNDARY).toMatchObject({
      key: "PATH",
      allowed: false,
      namespace: "DSH_*",
      reasonCode: "host_managed_namespace",
    });
    expect(PATH_INJECTION_BOUNDARY.options.length).toBeGreaterThanOrEqual(3);
  });

  it("prefers the configured envKey override, falls back to DSH_* and skips non-plain values", () => {
    const picked = pickRuntimeShellEnv(
      {
        NODE_HOME: { value: "C:\\Node22", kind: "plain" },
        DSH_NODE_HOME: { value: "C:\\Node24" },
        DSH_JAVA_HOME: { value: "secret", kind: "secret", secret: true },
        JAVA_HOME: { value: "${JAVA_HOME}", kind: "ref" },
        dsh_go_home: { value: "C:\\Go" },
        DSH_PYTHON_HOME: { value: "" },
        DSH_RUST_HOME: { value: "C:\\Rust" },
      },
      (runtimeId) =>
        runtimeId === "node"
          ? { envKey: "NODE_HOME" }
          : runtimeId === "java"
            ? { envKey: "JAVA_HOME" }
            : undefined,
      "win32",
    );
    expect(picked).toEqual({
      DSH_NODE_HOME: "C:\\Node22",
      DSH_GO_HOME: "C:\\Go",
      DSH_RUST_HOME: "C:\\Rust",
    });
  });
});

function makeBridgeContext(
  overrides: {
    registry?: {
      register: ReturnType<typeof vi.fn>;
      list?: () => unknown;
    };
    listeners?: Map<string, Array<(...args: unknown[]) => void>>;
    settings?: unknown;
  } = {},
) {
  const listeners = overrides.listeners ?? new Map<string, Array<(...args: unknown[]) => void>>();
  const registry = overrides.registry;
  const ctx = {
    fiber: { entry: { id: "dsh-env-tools" } },
    get: (name: string) => {
      if (name === "shellEnv") return registry;
      if (name === "settings") return overrides.settings;
      return undefined;
    },
    on: (event: string, listener: (...args: unknown[]) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return () => {
        const current = listeners.get(event) ?? [];
        listeners.set(
          event,
          current.filter((item) => item !== listener),
        );
      };
    },
  };
  return { ctx: ctx as unknown as Context, listeners, registry };
}

function bridgeDeps(values: Record<string, { value?: string; kind?: string; secret?: boolean }>) {
  const core = { resolve: vi.fn(async () => ({ values })) } as unknown as EnvService;
  const runtime = {
    spec: vi.fn((id: string) => (id === "node" ? { envKey: "NODE_HOME" } : {})),
  } as unknown as EnvRuntimeService;
  return { core, runtime };
}

describe("RuntimeShellEnvBridge", () => {
  it("degrades to host_unavailable when the host exposes no shellEnv registry", () => {
    const { ctx } = makeBridgeContext();
    const { core, runtime } = bridgeDeps({});
    const bridge = createShellEnvBridge(ctx, {
      core: () => core,
      runtime: () => runtime,
      isEnabled: () => true,
    });
    const dispose = bridge.start();
    expect(() => dispose()).not.toThrow();
    expect(bridge.report()).toMatchObject({
      available: false,
      registered: false,
      reason: "host_unavailable",
      values: {},
      namespace: "DSH_*",
    });
    expect(bridge.resolve()).toEqual({});
  });

  it("registers declarations, refreshes on start and serves cached values", async () => {
    let enabled = true;
    let now = 0;
    const disposeRegistration = vi.fn();
    const register = vi.fn(() => disposeRegistration);
    const { ctx, listeners, registry } = makeBridgeContext({ registry: { register } });
    const { core, runtime } = bridgeDeps({
      NODE_HOME: { value: "/opt/node" },
      DSH_JAVA_HOME: { value: "/opt/java" },
    });
    const bridge = new RuntimeShellEnvBridge(ctx, {
      core: () => core,
      runtime: () => runtime,
      isEnabled: () => enabled,
      platform: "linux",
      refreshTtlMs: 100,
      now: () => now,
    });
    const dispose = bridge.start();
    expect(registry?.register).toHaveBeenCalledTimes(1);
    const contributor = register.mock.calls[0]![0] as {
      name: string;
      variables: Record<string, { description: string }>;
      resolve: () => Record<string, string>;
    };
    expect(contributor.name).toBe("dsh-env-general");
    expect(contributor.variables).toEqual(RUNTIME_SHELL_ENV_DECLARATIONS);
    await vi.waitFor(() =>
      expect(bridge.report().values).toEqual({
        DSH_NODE_HOME: "/opt/node",
        DSH_JAVA_HOME: "/opt/java",
      }),
    );
    expect(contributor.resolve()).toEqual({
      DSH_NODE_HOME: "/opt/node",
      DSH_JAVA_HOME: "/opt/java",
    });
    expect(bridge.report()).toMatchObject({
      available: true,
      registered: true,
      enabled: true,
      contributor: "dsh-env-general",
    });
    expect(bridge.report().updatedAt).toBeTypeOf("string");
    expect(bridge.report().declared).toHaveLength(RUNTIME_SHELL_ENV.length);
    expect(core.resolve).toHaveBeenCalledWith("user");

    enabled = false;
    expect(bridge.resolve()).toEqual({});
    expect(bridge.report()).toMatchObject({ enabled: false, values: {} });

    enabled = true;
    now = 500;
    contributor.resolve();
    await vi.waitFor(() => expect(core.resolve).toHaveBeenCalledTimes(2));
    // Coalesces overlapping refreshes into one in-flight request.
    const firstRefresh = bridge.refresh();
    const secondRefresh = bridge.refresh();
    expect(secondRefresh).toBe(firstRefresh);
    await Promise.all([firstRefresh, secondRefresh]);
    expect(core.resolve).toHaveBeenCalledTimes(3);

    const changeEvents = listeners.get("env/changed") ?? [];
    expect(changeEvents).toHaveLength(1);
    now = 1_000;
    changeEvents[0]?.();
    await vi.waitFor(() => expect(core.resolve).toHaveBeenCalledTimes(4));

    dispose();
    expect(disposeRegistration).toHaveBeenCalledTimes(1);
    expect(bridge.resolve()).toEqual({});
    expect(bridge.report().registered).toBe(false);
  });

  it("records refresh failures and keeps the previous snapshot", async () => {
    const register = vi.fn(() => () => {});
    const { ctx } = makeBridgeContext({ registry: { register } });
    let fail = false;
    const core = {
      resolve: vi.fn(async () => {
        if (fail) throw new Error("store locked");
        return { values: { DSH_RUST_HOME: { value: "/rust" } } };
      }),
    } as unknown as EnvService;
    const runtime = { spec: () => ({}) } as unknown as EnvRuntimeService;
    const bridge = new RuntimeShellEnvBridge(ctx, {
      core: () => core,
      runtime: () => runtime,
      isEnabled: () => true,
      platform: "linux",
      refreshTtlMs: 0,
    });
    bridge.start();
    await vi.waitFor(() => expect(bridge.report().values).toEqual({ DSH_RUST_HOME: "/rust" }));
    fail = true;
    await bridge.refresh();
    expect(bridge.report()).toMatchObject({
      registered: true,
      lastError: "store locked",
      values: { DSH_RUST_HOME: "/rust" },
    });
  });

  it("reports registration conflicts without throwing", () => {
    for (const [message, reason] of [
      ["contributor dsh-env-general already registered", "name_conflict"],
      ["DSH_NODE_HOME is already owned by another contributor", "key_conflict"],
      ["registry offline", "registration_failed"],
    ] as const) {
      const { ctx } = makeBridgeContext({
        registry: {
          register: vi.fn(() => {
            throw new Error(message);
          }),
        },
      });
      const { core, runtime } = bridgeDeps({});
      const bridge = createShellEnvBridge(ctx, {
        core: () => core,
        runtime: () => runtime,
        isEnabled: () => true,
      });
      const dispose = bridge.start();
      expect(bridge.report()).toMatchObject({
        available: true,
        registered: false,
        reason,
        lastError: message,
      });
      dispose();
    }
  });

  it("tolerates hosts without event support and stores switches via host settings", async () => {
    const { ctx } = makeBridgeContext({ registry: { register: vi.fn(() => () => {}) } });
    const { core, runtime } = bridgeDeps({});
    const bridge = new RuntimeShellEnvBridge(
      {
        get: (name: string) => (name === "shellEnv" ? { register: () => () => {} } : undefined),
      } as unknown as Context,
      { core: () => core, runtime: () => runtime, isEnabled: () => true },
    );
    expect(() => bridge.start()).not.toThrow();

    const mutate = vi.fn(async () => undefined);
    const settingsCtx = makeBridgeContext({
      settings: {
        describe: () => [{ ns: "dsh-env-tools", revision: 2 }],
        mutate,
      },
    }).ctx;
    await expect(configureShellEnvContribution(settingsCtx, false)).resolves.toEqual({
      updated: true,
      namespace: "dsh-env-tools",
    });
    expect(mutate).toHaveBeenCalledWith(
      "dsh-env-tools",
      [{ op: "set", path: ["shellEnvContribution"], value: false }],
      2,
    );
    expect(ctx).toBeDefined();
  });
});

describe("env_terminal tool", () => {
  const exec = {} as never;

  it("reports fallback terminal state and PATH boundary when no system service exists", async () => {
    const ctx = { get: () => undefined } as unknown as Context;
    const tool = envTools(ctx, options).find((row) => row.name === "env_terminal")!;
    const out = (await tool.execute!({}, exec)) as {
      action: string;
      terminal: { error?: string; shells: unknown[] };
      hostShell: { shellEnv: { reason?: string }; pathInjection: { allowed: boolean } };
    };
    expect(out.action).toBe("read");
    expect(out.terminal.error).toBe("terminal_service_unavailable");
    expect(out.terminal.shells).toEqual([]);
    expect(out.hostShell.shellEnv.reason).toBe("host_unavailable");
    expect(out.hostShell.pathInjection.allowed).toBe(false);
    expect((out.hostShell as { launchEnvironment?: unknown }).launchEnvironment).toEqual({
      available: false,
      reason: "host_unavailable",
      keys: [],
    });
  });

  it("reports launch environment provenance without leaking values", async () => {
    const secret = "TOP-SECRET-LAUNCH-VALUE";
    const entries: Record<
      string,
      { value: string; source: "process" | "project-env" | "user-env"; path?: string }
    > = {
      DSH_HOME: { value: secret, source: "process" },
      PATH: { value: secret, source: "project-env", path: "/repo/.env" },
      DSH_ENV_NVM_BIN: { value: secret, source: "user-env", path: "/home/u/.dsh/.env" },
      SSH_CONNECTION: { value: "10.0.0.1 1234 10.0.0.2 22", source: "process" },
    };
    const launch = {
      get: (name: string) => entries[name.toUpperCase()],
      getFrom: (name: string, sources: readonly string[]) => {
        const entry = entries[name.toUpperCase()];
        return entry && sources.includes(entry.source) ? entry : undefined;
      },
    };
    const ctx = {
      get: (name: string) => (name === "launchEnvironment" ? launch : undefined),
    } as unknown as Context;
    const tool = envTools(ctx, options).find((row) => row.name === "env_terminal")!;
    const out = (await tool.execute!({ action: "read" }, exec)) as {
      hostShell: {
        launchEnvironment: {
          available: boolean;
          ssh?: boolean;
          keys: Array<{ key: string; found: boolean; source?: string; path?: string }>;
        };
      };
    };
    expect(out.hostShell.launchEnvironment.available).toBe(true);
    expect(out.hostShell.launchEnvironment.ssh).toBe(true);
    const byKey = new Map(
      out.hostShell.launchEnvironment.keys.map((row) => [row.key, row] as const),
    );
    expect(byKey.get("DSH_HOME")).toEqual({ key: "DSH_HOME", found: true, source: "process" });
    expect(byKey.get("PATH")).toEqual({
      key: "PATH",
      found: true,
      source: "project-env",
      path: "/repo/.env",
    });
    expect(byKey.get("DSH_ENV_NVM_BIN")).toEqual({
      key: "DSH_ENV_NVM_BIN",
      found: true,
      source: "user-env",
      path: "/home/u/.dsh/.env",
    });
    expect(byKey.has("DSH_ENV_RUSTUP_BIN")).toBe(true);
    expect(JSON.stringify(out)).not.toContain(secret);
  });

  it("reads live terminal and contributor reports through injected services", async () => {
    const terminal = {
      platform: "win32",
      shells: [],
      profiles: [],
      sampling: { enabled: true, mode: "clean", capable: false },
      capabilities: { platform: "win32", reads: ["user", "shell"], writes: ["user"] },
      profileWritable: false,
    };
    const system = { terminalInfo: vi.fn(async () => terminal) };
    const shellEnv = {
      refresh: vi.fn(async () => undefined),
      report: vi.fn(() => ({
        available: true,
        registered: true,
        enabled: true,
        contributor: "dsh-env-general",
        namespace: "DSH_*",
        declared: [],
        values: { DSH_NODE_HOME: "/node" },
        pathInjection: PATH_INJECTION_BOUNDARY,
      })),
    };
    const ctx = {
      get: (name: string) => (name === "envSystem" ? system : undefined),
    } as unknown as Context;
    const tool = envTools(ctx, options, shellEnv as never).find(
      (row) => row.name === "env_terminal",
    )!;
    const out = (await tool.execute!({ action: "read" }, exec)) as {
      terminal: unknown;
      hostShell: { shellEnv: { values: Record<string, string> } };
    };
    expect(out.terminal).toEqual(terminal);
    expect(out.hostShell.shellEnv.values).toEqual({ DSH_NODE_HOME: "/node" });
    expect(shellEnv.refresh).toHaveBeenCalled();
  });

  it("samples only through the system service and surfaces its summary", async () => {
    const sample = vi.fn(async () => ({
      sampled: true,
      mode: "clean",
      shell: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
      count: 3,
      truncated: false,
      pathSegments: 4,
    }));
    const system = { sampleTerminal: sample };
    const ctx = {
      get: (name: string) => (name === "envSystem" ? system : undefined),
    } as unknown as Context;
    const tool = envTools(ctx, options).find((row) => row.name === "env_terminal")!;
    const out = (await tool.execute!({ action: "sample" }, exec)) as {
      action: string;
      sampled: boolean;
      hint: string;
    };
    expect(out).toMatchObject({ action: "sample", sampled: true });
    expect(out.hint).toMatch(/Raw sampled values are not returned/u);
    await expect(
      envTools({ get: () => undefined } as unknown as Context, options).find(
        (row) => row.name === "env_terminal",
      )!.execute!({ action: "sample" }, exec),
    ).rejects.toMatchObject({ code: "E_PROVIDER_FAILED" });
  });

  it("validates configure requests before touching services", async () => {
    const ctx = { get: () => undefined } as unknown as Context;
    const tool = envTools(ctx, options).find((row) => row.name === "env_terminal")!;
    await expect(tool.execute!({ action: "nope" }, exec)).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(tool.execute!({ action: "configure" }, exec)).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(
      tool.execute!(
        { action: "configure", samplingEnabled: true, samplingMode: "interactive" },
        exec,
      ),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
  });

  it("combines sampling and contributor writes with structured outcomes", async () => {
    const mutate = vi.fn(async () => undefined);
    const configureSampling = vi.fn(async () => ({
      updated: true,
      namespace: "dsh-env-system",
      reason: "revision_refreshed",
    }));
    const terminal = {
      platform: "linux",
      shells: [],
      profiles: [],
      sampling: { enabled: true, mode: "login", capable: true, shell: "/bin/bash" },
      capabilities: { platform: "linux", reads: ["user", "shell"], writes: ["user"] },
      profileWritable: true,
    };
    const system = {
      configureSampling,
      terminalInfo: vi.fn(async () => terminal),
    };
    const shellEnv = {
      refresh: vi.fn(async () => undefined),
      report: vi.fn(() => ({
        available: true,
        registered: true,
        enabled: false,
        contributor: "dsh-env-general",
        namespace: "DSH_*",
        declared: [],
        values: {},
        pathInjection: PATH_INJECTION_BOUNDARY,
      })),
    };
    const ctx = {
      fiber: { entry: { id: "dsh-env-tools" } },
      get: (name: string) => {
        if (name === "envSystem") return system;
        if (name === "settings") {
          return {
            describe: () => [{ ns: "dsh-env-tools", revision: 3 }],
            mutate,
          };
        }
        return undefined;
      },
    } as unknown as Context;
    const tool = envTools(ctx, options, shellEnv as never).find(
      (row) => row.name === "env_terminal",
    )!;
    const out = (await tool.execute!(
      {
        action: "configure",
        samplingEnabled: true,
        samplingMode: "login",
        shellEnvContribution: false,
      },
      exec,
    )) as {
      action: string;
      updated: boolean;
      results: Array<{ field: string; updated: boolean; reason?: string }>;
      sampling: { enabled: boolean; mode: string; capable: boolean };
      shellEnv: { enabled: boolean };
    };
    expect(configureSampling).toHaveBeenCalledWith({ enabled: true, mode: "login" });
    expect(mutate).toHaveBeenCalledWith(
      "dsh-env-tools",
      [{ op: "set", path: ["shellEnvContribution"], value: false }],
      3,
    );
    expect(out).toMatchObject({
      action: "configure",
      updated: true,
      sampling: { enabled: true, mode: "login", capable: true },
      shellEnv: { enabled: false },
    });
    expect(out.results.map((row) => [row.field, row.updated])).toEqual([
      ["sampling", true],
      ["shellEnvContribution", true],
    ]);
    expect(shellEnv.refresh).toHaveBeenCalled();
  });

  it("reports host_service_unavailable when configuration services are missing", async () => {
    const ctx = { get: () => undefined } as unknown as Context;
    const tool = envTools(ctx, options).find((row) => row.name === "env_terminal")!;
    const out = (await tool.execute!(
      { action: "configure", samplingEnabled: true, shellEnvContribution: true },
      exec,
    )) as {
      updated: boolean;
      results: Array<{ field: string; updated: boolean; reason?: string }>;
    };
    expect(out.updated).toBe(false);
    expect(out.results).toEqual([
      { field: "sampling", updated: false, reason: "host_service_unavailable" },
      { field: "shellEnvContribution", updated: false, reason: "host_service_unavailable" },
    ]);
  });
});
