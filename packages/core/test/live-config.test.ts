import { describe, expect, it, vi } from "vitest";
import {
  configureSettings,
  liveConfig,
  ownSettingsNamespace,
  updateOwnVolatileSettings,
  type VolatileValue,
} from "../src/live-config.js";
import { Config } from "../src/service.js";

function ref<T>(value: T): VolatileValue<T> & { set(next: T): void } {
  let current = value;
  return {
    get: () => current,
    set: (next: T) => {
      current = next;
    },
  };
}

describe("liveConfig", () => {
  it("unwraps nested volatile fields on every read", () => {
    const timeout = ref(10);
    const config = liveConfig({ runtime: { timeout, nested: { enabled: ref(true) } } });
    expect(config.runtime.timeout).toBe(10);
    expect(config.runtime.nested.enabled).toBe(true);
    timeout.set(25);
    expect(config.runtime.timeout).toBe(25);
  });

  it("keeps arrays readable and preserves plain values", () => {
    const config = liveConfig({
      runtimes: [ref("node"), "python"],
      count: 2,
      empty: undefined,
    });
    expect(config.runtimes).toEqual(["node", "python"]);
    expect(config.count).toBe(2);
    expect(config.empty).toBeUndefined();
  });

  it("returns the same proxy for a repeated object", () => {
    const child = { value: ref(1) };
    const config = liveConfig({ left: child, right: child });
    expect(config.left).toBe(config.right);
    expect(config.left.value).toBe(1);
  });

  it("reads values from the real schemastery volatile projection", () => {
    const parsed = Config({ planTtlMs: 123, activeProfile: "desktop" }) as unknown as {
      planTtlMs: unknown;
      activeProfile: unknown;
      maxSnapshots: number;
    };
    const config = liveConfig(parsed);
    expect(config.planTtlMs).toBe(123);
    expect(config.activeProfile).toBe("desktop");
    expect(config.maxSnapshots).toBe(5);
  });
});

describe("configureSettings", () => {
  it("does nothing when the host has no settings service", () => {
    expect(() => configureSettings({}, "test")).not.toThrow();
    expect(() => configureSettings(undefined, "test")).not.toThrow();
  });

  it("registers through ctx.effect and releases the page on cleanup", () => {
    const dispose = vi.fn();
    const configure = vi.fn(() => dispose);
    let cleanup: (() => void) | undefined;
    const effect = vi.fn((factory: () => () => void) => {
      cleanup = factory();
    });
    const ctx = {
      get: (name: string) => (name === "settings" ? { configure } : undefined),
      effect,
    };
    configureSettings(ctx, "dsh-env-core: settings");
    expect(effect).toHaveBeenCalledWith(expect.any(Function), "dsh-env-core: settings");
    expect(configure).toHaveBeenCalledWith({ auto: true });
    cleanup?.();
    expect(dispose).toHaveBeenCalled();
  });

  it("falls back to direct registration when the host has no effect", () => {
    const configure = vi.fn(() => () => {});
    configureSettings(
      { get: (name: string) => (name === "settings" ? { configure } : undefined) },
      "test",
    );
    expect(configure).toHaveBeenCalledWith({ auto: true });
  });

  it("survives duplicate registration and an older effect signature", () => {
    const configure = vi.fn(() => {
      throw new Error("already registered");
    });
    const ctx = {
      get: (name: string) => (name === "settings" ? { configure } : undefined),
      effect: () => {
        throw new Error("unsupported effect");
      },
    };
    expect(() => configureSettings(ctx, "test")).not.toThrow();
    expect(configure).toHaveBeenCalledTimes(1);
  });
});

describe("updateOwnVolatileSettings", () => {
  const settings = (
    describe: (() => Array<{ ns?: unknown; revision?: unknown }>) | undefined,
    mutate: ((ns: string, ops: unknown, revision?: number) => Promise<void>) | undefined,
  ) => ({ get: (name: string) => (name === "settings" ? { describe, mutate } : undefined) });

  it("resolves the namespace from entry id or options.id", () => {
    expect(ownSettingsNamespace({ fiber: { entry: { id: "dsh-env-tools" } } })).toBe(
      "dsh-env-tools",
    );
    expect(ownSettingsNamespace({ fiber: { entry: { options: { id: "dsh-env-system" } } } })).toBe(
      "dsh-env-system",
    );
    expect(
      ownSettingsNamespace({
        fiber: { entry: { id: "include:dsh-env-system", options: { id: "dsh-env-system" } } },
      }),
    ).toBe("dsh-env-system");
    expect(ownSettingsNamespace({ fiber: { entry: { id: "include:dsh-env-system" } } })).toBe(
      "dsh-env-system",
    );
    expect(ownSettingsNamespace({ fiber: {} })).toBeUndefined();
    expect(ownSettingsNamespace(undefined)).toBeUndefined();
  });

  it("reports structured reasons instead of throwing when settings are unavailable", async () => {
    expect(await updateOwnVolatileSettings({}, {})).toEqual({
      updated: false,
      reason: "empty_patch",
    });
    expect(
      await updateOwnVolatileSettings({ get: () => undefined }, { sampleShell: true }),
    ).toEqual({ updated: false, reason: "host_settings_unavailable" });
    expect(
      await updateOwnVolatileSettings(
        { get: () => ({ mutate: async () => undefined, describe: () => [] }) },
        { sampleShell: true },
      ),
    ).toEqual({ updated: false, reason: "namespace_unavailable" });
  });

  it("writes filtered volatile fields with the current revision", async () => {
    const mutate = vi.fn(async () => undefined);
    const ctx = {
      fiber: { entry: { id: "dsh-env-system" } },
      ...settings(() => [{ ns: "dsh-env-system", revision: 4 }], mutate),
    };
    const result = await updateOwnVolatileSettings(ctx, {
      sampleShell: true,
      shellSampleMode: undefined,
    });
    expect(result).toEqual({ updated: true, namespace: "dsh-env-system" });
    expect(mutate).toHaveBeenCalledWith(
      "dsh-env-system",
      [{ op: "set", path: ["sampleShell"], value: true }],
      4,
    );
  });

  it("distinguishes missing namespace, describe failures and declined writes", async () => {
    const base = { fiber: { entry: { id: "dsh-env-system" } } };
    expect(
      await updateOwnVolatileSettings(
        {
          ...base,
          ...settings(
            () => [],
            async () => undefined,
          ),
        },
        { a: 1 },
      ),
    ).toMatchObject({ updated: false, reason: "namespace_not_exposed" });
    expect(
      await updateOwnVolatileSettings(
        {
          ...base,
          ...settings(
            () => {
              throw new Error("describe offline");
            },
            async () => undefined,
          ),
        },
        { a: 1 },
      ),
    ).toMatchObject({
      updated: false,
      reason: "settings_describe_failed",
      message: "describe offline",
    });
    expect(
      await updateOwnVolatileSettings(
        {
          ...base,
          ...settings(
            () => [{ ns: "dsh-env-system", revision: 1 }],
            async () => {
              throw new Error("read-only");
            },
          ),
        },
        { a: 1 },
      ),
    ).toMatchObject({ updated: false, reason: "settings_write_failed", message: "read-only" });
  });

  it("retries once with a fresh revision after SETTINGS_CONFLICT", async () => {
    const mutate = vi
      .fn<(ns: string, ops: unknown, revision?: number) => Promise<void>>()
      .mockRejectedValueOnce(
        Object.assign(new Error("changed since it was read"), {
          code: "SETTINGS_CONFLICT",
        }),
      )
      .mockResolvedValueOnce(undefined);
    const describe = vi
      .fn<() => Array<{ ns?: unknown; revision?: unknown }>>()
      .mockReturnValueOnce([{ ns: "dsh-env-system", revision: 1 }])
      .mockReturnValueOnce([{ ns: "dsh-env-system", revision: 2 }]);
    const result = await updateOwnVolatileSettings(
      { fiber: { entry: { id: "dsh-env-system" } }, ...settings(describe, mutate) },
      { sampleShell: false },
    );
    expect(result).toEqual({
      updated: true,
      namespace: "dsh-env-system",
      reason: "revision_refreshed",
    });
    expect(mutate).toHaveBeenNthCalledWith(1, "dsh-env-system", expect.any(Array), 1);
    expect(mutate).toHaveBeenNthCalledWith(2, "dsh-env-system", expect.any(Array), 2);
  });

  it("reports settings_conflict when the retry also fails", async () => {
    const mutate = vi.fn(async () => {
      throw new Error("revision changed since it was read");
    });
    const result = await updateOwnVolatileSettings(
      {
        fiber: { entry: { id: "dsh-env-system" } },
        ...settings(() => [{ ns: "dsh-env-system", revision: 1 }], mutate),
      },
      { sampleShell: true },
    );
    expect(result).toMatchObject({
      updated: false,
      reason: "settings_conflict",
      conflict: true,
    });
    expect(mutate).toHaveBeenCalledTimes(2);
  });
});
