import { describe, expect, it } from "vitest";
import { syncSystemScope, syncUserScope, type SystemTarget } from "../src/sync.js";

function fakeSystem(
  current: Record<string, string>,
  writes: Array<{ set: Record<string, string>; unset: string[] }> = [],
  writesEnabled = true,
): SystemTarget & { writes: typeof writes } {
  return {
    writes,
    capabilities: () => ({ writes: writesEnabled ? ["user"] : [] }),
    read: async () => ({ ...current }),
    write: async (_scope, changes) => {
      writes.push({ set: { ...changes.set }, unset: [...changes.unset] });
    },
  };
}

describe("syncUserScope", () => {
  it("writes changed keys and removes missing ones", async () => {
    const system = fakeSystem({ Path: "C:\\Windows", OLD: "1" });
    const result = await syncUserScope(system, "user", [
      { key: "PATH", value: "D:\\bin" },
      { key: "OLD" },
    ]);
    expect(result?.written).toBe(true);
    expect(system.writes).toEqual([{ set: { Path: "D:\\bin" }, unset: ["OLD"] }]);
  });

  it("does not write identical values twice", async () => {
    const system = fakeSystem({ FOO: "same" });
    const result = await syncUserScope(system, "user", [{ key: "FOO", value: "same" }]);
    expect(result?.written).toBe(false);
    expect(system.writes).toHaveLength(0);
  });

  it("ignores non-user scopes", async () => {
    const system = fakeSystem({});
    expect(
      await syncUserScope(system, "project:demo", [{ key: "FOO", value: "1" }]),
    ).toBeUndefined();
    expect(system.writes).toHaveLength(0);
  });

  it("reports disabled user writes without touching the OS", async () => {
    const system = fakeSystem({}, [], false);
    const result = await syncUserScope(system, "user", [{ key: "FOO", value: "1" }]);
    expect(result?.written).toBe(false);
    expect(result?.reason).toBe("user writes disabled");
    expect(system.writes).toHaveLength(0);
  });

  it("mirrors the machine scope when the provider allows sys writes", async () => {
    const writes: Array<{ set: Record<string, string>; unset: string[] }> = [];
    const system: SystemTarget = {
      capabilities: () => ({ writes: ["user", "sys"] }),
      read: async () => ({ Path: "C:\\Windows" }),
      write: async (_scope, changes) => {
        writes.push({ set: { ...changes.set }, unset: [...changes.unset] });
      },
    };
    const result = await syncSystemScope(system, "sys", [{ key: "FOO", value: "1" }]);
    expect(result?.scope).toBe("sys");
    expect(result?.written).toBe(true);
    expect(writes).toEqual([{ set: { FOO: "1" }, unset: [] }]);
  });
});
