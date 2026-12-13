import { describe, expect, it, vi } from "vitest";
import type { Context } from "@deepseek-ai/cordis";
import { currentSession, liveConfig } from "dsh-env-core";
import { apply, Config, inject, name } from "../src/index.js";
import { coreOf, renderJson, runtimeOf } from "../src/helpers.js";

describe("tools plugin", () => {
  it("registers all forty-two tools through one effect and disposes them", () => {
    const disposers = Array.from({ length: 43 }, () => vi.fn());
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
    expect(register).toHaveBeenCalledTimes(43);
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
    });
  });

  it("renders JSON and fails loudly when a service is missing", () => {
    expect(renderJson({}, { a: 1 })[0]).toEqual({ type: "text", text: '{\n  "a": 1\n}' });
    expect(() => coreOf({})).toThrow("envCore service is not available");
    expect(() => runtimeOf({})).toThrow("envRuntime service is not available");
  });
});
