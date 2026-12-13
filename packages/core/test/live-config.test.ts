import { describe, expect, it, vi } from "vitest";
import { configureSettings, liveConfig, type VolatileValue } from "../src/live-config.js";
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
