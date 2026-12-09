import { describe, expect, it, vi } from "vitest";
import type { Context } from "@deepseek-ai/cordis";
import { apply, Config, inject, name } from "../src/index.js";

describe("tools plugin", () => {
  it("registers all thirty-seven tools through one effect and disposes them", () => {
    const disposers = Array.from({ length: 37 }, () => vi.fn());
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
    expect(register).toHaveBeenCalledTimes(37);
    disposeAll?.();
    for (const dispose of disposers) expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("exposes stable plugin metadata and defaults", () => {
    expect(name).toBe("dsh-env-tools");
    expect(inject).toContain("envCore");
    expect(inject).toContain("envRuntime");
    expect(Config({})).toMatchObject({
      dryRunByDefault: true,
      revealRequiresApproval: true,
      defaultScope: "project",
      syncUserScope: true,
      allowSystemWrite: false,
    });
  });
});
