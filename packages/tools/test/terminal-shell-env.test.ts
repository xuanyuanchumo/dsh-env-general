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

import type { EnvService } from "dsh-env-core";
import type { EnvRuntimeService } from "dsh-env-runtime";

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
