import { describe, expect, it, vi } from "vitest";
import type { Context } from "@deepseek-ai/cordis";
import { currentSession, liveConfig } from "dsh-env-core";
import { apply, Config, inject, name } from "../src/index.js";
import { coreOf, renderJson, runtimeOf } from "../src/helpers.js";

describe("tools plugin", () => {
  it("registers all forty-four tools through one effect and disposes them", () => {
    const disposers = Array.from({ length: 44 }, () => vi.fn());
    let index = 0;
    const register = vi.fn(() => disposers[index++]!);
    let disposeAll: (() => void) | undefined;
    const fake = {
      tools: { register },
      effect: (factory: () => () => void) => {
        disposeAll = factory();
      },
    };
    apply(fake as unknown as Context, {
      dryRunByDefault: true,
      revealRequiresApproval: true,
      defaultScope: "project",
      syncUserScope: true,
      allowSystemWrite: false,
    });
    expect(register).toHaveBeenCalledTimes(44);
    disposeAll?.();
    for (const dispose of disposers) expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("binds every tool execution to the calling session", async () => {
    const definitions: Array<{
      name: string;
      execute: (args: unknown, exec: unknown) => Promise<unknown>;
    }> = [];
    let seen: object | undefined;
    const core = {
      list: async () => {
        seen = currentSession();
        return { scope: "project", revision: 0, entries: [], total: 0 };
      },
    };
    const fake = {
      envCore: core,
      tools: {
        register: (definition: {
          name: string;
          execute: (args: unknown, exec: unknown) => Promise<unknown>;
        }) => {
          definitions.push(definition);
          return () => {};
        },
      },
      effect: (factory: () => () => void) => {
        factory();
      },
    };
    apply(fake as unknown as Context, {
      dryRunByDefault: true,
      revealRequiresApproval: true,
      defaultScope: "project",
      syncUserScope: true,
      allowSystemWrite: false,
    });
    const list = definitions.find((definition) => definition.name === "env_list");
    const session = {};
    await list!.execute({ scope: "project" }, { agent: { session } } as never);
    expect(seen).toBe(session);
  });

  it("wires the shellEnv contributor to live core/runtime lookup and tolerates missing services", async () => {
    const definitions: Array<{
      name: string;
      execute: (args: unknown, exec: unknown) => Promise<unknown>;
    }> = [];
    let contributor:
      | {
          name: string;
          variables: Record<string, { description: string }>;
          resolve: () => Record<string, string>;
        }
      | undefined;
    let disposeRegistration: ReturnType<typeof vi.fn>;
    let services: Record<string, unknown> = {};
    const fake = {
      get: (name: string) => services[name],
      tools: {
        register: (definition: {
          name: string;
          execute: (args: unknown, exec: unknown) => Promise<unknown>;
        }) => {
          definitions.push(definition);
          return () => {};
        },
      },
      effect: (factory: () => () => void) => factory(),
      on: () => () => {},
    };
    fake.get = (name: string) => {
      if (name === "shellEnv") {
        return {
          register: (next: typeof contributor) => {
            contributor = next;
            disposeRegistration = vi.fn();
            return disposeRegistration;
          },
        };
      }
      return services[name];
    };
    const config = {
      dryRunByDefault: true,
      revealRequiresApproval: true,
      defaultScope: "project",
      syncUserScope: true,
      allowSystemWrite: false,
      vaultMaxAgeDays: 90,
      shellEnvContribution: true,
    };
    apply(fake as unknown as Context, config);
    expect(contributor?.name).toBe("dsh-env-general");
    expect(contributor?.variables).toHaveProperty("DSH_NODE_HOME");
    // Missing core is caught inside refresh and reported through env_terminal.
    await contributor!.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const terminal = definitions.find((definition) => definition.name === "env_terminal")!;
    const missing = (await terminal.execute({ action: "read" }, {} as never)) as {
      hostShell: { shellEnv: { lastError?: string; registered: boolean } };
    };
    expect(missing.hostShell.shellEnv.registered).toBe(true);
    expect(missing.hostShell.shellEnv.lastError).toContain("envCore service is not available");

    // With core present but runtime absent, the runtime lookup throws inside
    // the per-binding guard and refresh still publishes canonical fallbacks.
    services = {
      envCore: {
        resolve: async () => ({
          values: {
            DSH_NODE_HOME: { value: "/node" },
            NODE_HOME: { value: "/override" },
          },
        }),
      },
    };
    contributor!.resolve();
    await vi.waitFor(async () => {
      const out = (await terminal.execute({ action: "read" }, {} as never)) as {
        hostShell: { shellEnv: { values: Record<string, string>; lastError?: string } };
      };
      expect(out.hostShell.shellEnv.values).toEqual({ DSH_NODE_HOME: "/node" });
      expect(out.hostShell.shellEnv.lastError).toBeUndefined();
    });

    services = {
      envCore: { resolve: async () => ({ values: {} }) },
      envRuntime: { spec: () => ({ envKey: "NODE_HOME" }) },
    };
    contributor!.resolve();
    await vi.waitFor(async () => {
      const out = (await terminal.execute({ action: "read" }, {} as never)) as {
        hostShell: { shellEnv: { values: Record<string, string> } };
      };
      expect(out.hostShell.shellEnv.values).toEqual({});
    });
  });

  it("exposes stable plugin metadata and defaults", () => {
    expect(name).toBe("dsh-env-tools");
    expect(inject).toContain("envCore");
    expect(inject).toContain("envRuntime");
    expect(liveConfig(Config({}))).toMatchObject({
      dryRunByDefault: true,
      revealRequiresApproval: true,
      defaultScope: "project",
      syncUserScope: true,
      allowSystemWrite: false,
      shellEnvContribution: true,
    });
  });

  it("renders JSON and fails loudly when a service is missing", () => {
    expect(renderJson({}, { a: 1 })[0]).toEqual({ type: "text", text: '{\n  "a": 1\n}' });
    expect(() => coreOf({})).toThrow("envCore service is not available");
    expect(() => runtimeOf({})).toThrow("envRuntime service is not available");
  });
});
