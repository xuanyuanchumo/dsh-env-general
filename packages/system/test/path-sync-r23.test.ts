import { describe, expect, it } from "vitest";
import { ErrorCode } from "dsh-env-core";
import { guardSystemWrite } from "../src/safety.js";
import {
  mergeScopePath,
  syncSystemScope,
  type ScopeChange,
  type SystemTarget,
} from "../src/sync.js";

function fakeWindowsSystem(
  initial: Record<string, string>,
  options: { failNextWrite?: boolean } = {},
) {
  let values = { ...initial };
  let failNextWrite = options.failNextWrite === true;
  const writes: Array<{
    scope: "user" | "sys";
    set: Record<string, string>;
    unset: string[];
    allowPathShrink?: boolean;
  }> = [];
  const system: SystemTarget = {
    capabilities: () => ({ platform: "win32", reads: ["user", "sys"], writes: ["user", "sys"] }),
    read: async () => ({ ...values }),
    write: async () => undefined,
    writeReport: async (scope, changes) => {
      writes.push({
        scope,
        set: { ...changes.set },
        unset: [...changes.unset],
        ...(changes.allowPathShrink === true ? { allowPathShrink: true } : {}),
      });
      if (failNextWrite) {
        failNextWrite = false;
        throw new Error("simulated registry failure");
      }
      const next = { ...values };
      for (const [key, value] of Object.entries(changes.set)) next[key] = value;
      for (const key of changes.unset) delete next[key];
      values = next;
      return { scope, warnings: [] };
    },
  };
  return {
    system,
    writes,
    values: () => ({ ...values }),
  };
}

describe("mergeScopePath", () => {
  it("keeps the full current PATH for prepend and append", () => {
    const current = "C:\\Windows;C:\\Tools;C:\\Shared";
    expect(
      mergeScopePath({ current, value: "D:\\Bin", strategy: "prepend", windows: true }),
    ).toEqual({ value: "D:\\Bin;C:\\Windows;C:\\Tools;C:\\Shared" });
    expect(
      mergeScopePath({ current, value: "D:\\Bin", strategy: "append", windows: true }),
    ).toEqual({ value: "C:\\Windows;C:\\Tools;C:\\Shared;D:\\Bin" });
  });

  it("moves an existing segment instead of duplicating it", () => {
    const current = "C:\\Windows;C:\\Tools";
    expect(
      mergeScopePath({ current, value: "c:\\tools\\", strategy: "prepend", windows: true }),
    ).toEqual({ value: "c:\\tools\\;C:\\Windows" });
    expect(
      mergeScopePath({ current, value: "C:\\Windows", strategy: "append", windows: true }),
    ).toEqual({ value: "C:\\Windows;C:\\Tools" });
  });

  it("passes replace verbatim and refuses empty or masked updates with warnings", () => {
    expect(
      mergeScopePath({
        current: "C:\\Windows",
        value: "D:\\Only",
        strategy: "replace",
        windows: true,
      }),
    ).toEqual({ value: "D:\\Only" });
    expect(
      mergeScopePath({ current: "C:\\Windows", value: "", strategy: "replace", windows: true }),
    ).toMatchObject({ warning: expect.stringContaining("empty PATH replacement") });
    expect(
      mergeScopePath({ current: "C:\\Windows", value: "D:\\Bin", strategy: "mask", windows: true }),
    ).toMatchObject({ warning: expect.stringContaining("mask") });
    expect(
      mergeScopePath({ current: "C:\\Windows", value: " ; ", strategy: "append", windows: true }),
    ).toMatchObject({ warning: expect.stringContaining("empty PATH addition") });
  });

  it("deduplicates repeated incoming segments in append mode", () => {
    expect(
      mergeScopePath({
        current: "C:\\Windows",
        value: "D:\\Bin;d:\\bin;D:\\Other",
        strategy: "append",
        windows: true,
      }),
    ).toEqual({ value: "C:\\Windows;D:\\Bin;D:\\Other" });
  });
});

describe("syncSystemScope R23 PATH reconciliation", () => {
  it("merges raw prepend/append entries into the live registry PATH", async () => {
    const fake = fakeWindowsSystem({ Path: "C:\\Windows;C:\\Tools", OTHER: "1" });
    const appended = await syncSystemScope(fake.system, "user", [
      { key: "PATH", value: "D:\\Bin", strategy: "append" },
    ]);
    expect(appended).toMatchObject({ scope: "user", written: true, set: ["Path"] });
    expect(fake.writes[0]?.set.Path).toBe("C:\\Windows;C:\\Tools;D:\\Bin");
    expect(fake.writes[0]?.allowPathShrink).toBeUndefined();

    const prepended = await syncSystemScope(fake.system, "user", [
      { key: "PATH", value: "D:\\First", strategy: "prepend" },
    ]);
    expect(prepended?.written).toBe(true);
    expect(fake.writes[1]?.set.Path).toBe("D:\\First;C:\\Windows;C:\\Tools;D:\\Bin");
  });

  it("detaches a removed PATH entry without clearing the OS PATH", async () => {
    const fake = fakeWindowsSystem({ Path: "C:\\Windows;C:\\Tools" });
    const result = await syncSystemScope(fake.system, "user", [{ key: "PATH" }]);
    expect(result).toMatchObject({ written: false, set: [], unset: [] });
    expect(result?.warnings?.[0]).toContain("保留");
    expect(fake.writes).toHaveLength(0);
    expect(fake.values().Path).toBe("C:\\Windows;C:\\Tools");
  });

  it("skips masked or empty PATH updates with a warning", async () => {
    const fake = fakeWindowsSystem({ Path: "C:\\Windows;C:\\Tools" });
    const changes: ScopeChange[] = [
      { key: "PATH", value: "D:\\Bin", strategy: "mask" },
      { key: "PATH", value: "  ", strategy: "append" },
    ];
    const result = await syncSystemScope(fake.system, "user", changes);
    expect(result?.written).toBe(false);
    expect(result?.warnings).toHaveLength(2);
    expect(fake.writes).toHaveLength(0);
  });

  it("forwards an explicit shrink opt-in for confirmed replace writes", async () => {
    const fake = fakeWindowsSystem({ Path: "C:\\Windows;C:\\Tools" });
    const result = await syncSystemScope(fake.system, "user", [
      { key: "PATH", value: "D:\\Only", strategy: "replace", allowPathShrink: true },
    ]);
    expect(result?.written).toBe(true);
    expect(fake.writes[0]).toMatchObject({
      set: { Path: "D:\\Only" },
      allowPathShrink: true,
    });
  });

  it("keeps ordinary replace writes without an explicit shrink opt-in", async () => {
    const fake = fakeWindowsSystem({ Path: "C:\\Windows;C:\\Tools" });
    await syncSystemScope(fake.system, "user", [
      { key: "PATH", value: "D:\\Only", strategy: "replace" },
    ]);
    expect(fake.writes[0]?.set.Path).toBe("D:\\Only");
    expect(fake.writes[0]?.allowPathShrink).toBeUndefined();
  });
});

describe("guardSystemWrite R23 PATH shrink protection", () => {
  it("refuses to collapse a multi-segment PATH without explicit opt-in", () => {
    let error: unknown;
    try {
      guardSystemWrite(
        "win32",
        { set: { Path: "D:\\Only" }, unset: [] },
        {
          Path: "C:\\Tools;C:\\Apps;C:\\Other",
        },
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({
      code: ErrorCode.unsafeWrite,
      details: { reason: "path-shrink", before: 3, after: 1 },
    });
  });

  it("allows the same shrink when the caller opts in explicitly", () => {
    expect(() =>
      guardSystemWrite(
        "win32",
        { set: { Path: "D:\\Only" }, unset: [], allowPathShrink: true },
        {
          Path: "C:\\Tools;C:\\Apps;C:\\Other",
        },
      ),
    ).not.toThrow();
  });

  it("allows adding or reordering entries without shrinking", () => {
    expect(() =>
      guardSystemWrite(
        "win32",
        { set: { Path: "C:\\Windows;D:\\New;C:\\Tools;C:\\Other" }, unset: [] },
        {
          Path: "C:\\Tools;C:\\Apps;C:\\Other",
        },
      ),
    ).not.toThrow();
  });
});
