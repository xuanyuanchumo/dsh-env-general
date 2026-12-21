import { describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  EnvSystemService,
  planHostPathSync,
  syncHostPath,
  syncSystemScope,
  type EnvSystemDeps,
  type HostPathPlanInput,
  type SystemTarget,
} from "../src/index.js";

const config = {
  allowSystemWrite: false,
  pathLedger: true,
  protectCriticalKeys: true,
  sanitizeEnv: true,
};

function plan(input: Partial<HostPathPlanInput> & Pick<HostPathPlanInput, "hostEnv">) {
  return planHostPathSync({
    platform: "win32",
    scope: "user",
    before: {},
    set: {},
    unset: [],
    ...input,
  });
}

describe("R36 host process PATH reconciliation", () => {
  it("appends new Windows user segments with %VAR% expansion and keeps system/launcher entries", () => {
    const hostEnv = {
      Path: "C:\\Windows\\System32;D:\\DSH\\runtime\\node\\bin",
      R36_NODE_HOME: "D:\\Node26",
    };
    const result = syncHostPath({
      platform: "win32",
      scope: "user",
      before: { Path: "C:\\OldTools" },
      set: { Path: "C:\\OldTools;%R36_NODE_HOME%\\bin;D:\\Python" },
      unset: [],
      hostEnv,
    });
    expect(result).toEqual({ updated: true, added: 3, removed: 0 });
    expect(hostEnv.Path).toBe(
      "C:\\Windows\\System32;D:\\DSH\\runtime\\node\\bin;C:\\OldTools;D:\\Node26\\bin;D:\\Python",
    );
  });

  it("resolves variables from the opposite scope and updates existing key casing only", () => {
    const hostEnv: Record<string, string | undefined> = { Path: "C:\\Windows\\System32" };
    const detail = plan({
      hostEnv,
      scope: "user",
      before: { Path: "%NODE_HOME%\\bin" },
      set: { Path: "%NODE_HOME%\\bin;%NODE_HOME%\\npm" },
      otherScope: { NODE_HOME: "D:\\Node26" },
    });
    expect(detail?.updated).toBe(true);
    expect(detail?.pathKey).toBe("Path");
    expect(detail?.addedSegments).toEqual(["D:\\Node26\\bin", "D:\\Node26\\npm"]);
    expect(hostEnv).toEqual({ Path: "C:\\Windows\\System32" });
    const applied = syncHostPath({
      platform: "win32",
      scope: "user",
      before: { Path: "%NODE_HOME%\\bin" },
      set: { Path: "%NODE_HOME%\\bin;%NODE_HOME%\\npm" },
      unset: [],
      hostEnv,
      otherScope: { NODE_HOME: "D:\\Node26" },
    });
    expect(applied).toEqual({ updated: true, added: 2, removed: 0 });
    expect(hostEnv.Path).toBe("C:\\Windows\\System32;D:\\Node26\\bin;D:\\Node26\\npm");
    expect(Object.keys(hostEnv)).toEqual(["Path"]);
  });

  it("prepends system-scope additions before user/launcher segments", () => {
    const hostEnv = { PATH: "C:\\Users\\me\\bin;C:\\Windows\\System32" };
    const result = syncHostPath({
      platform: "win32",
      scope: "sys",
      before: { Path: "C:\\Windows\\System32" },
      set: { Path: "C:\\NewSystemBin;C:\\Windows\\System32" },
      unset: [],
      hostEnv,
    });
    expect(result).toEqual({ updated: true, added: 1, removed: 0 });
    expect(hostEnv.PATH).toBe("C:\\NewSystemBin;C:\\Users\\me\\bin;C:\\Windows\\System32");
  });

  it("removes only the dropped user-scope copy, protects critical/other-scope/launcher copies", () => {
    const hostEnv = {
      Path: "C:\\Windows\\System32;C:\\Shared;C:\\Launcher;C:\\OldUser;C:\\OldUser",
    };
    const result = syncHostPath({
      platform: "win32",
      scope: "user",
      before: { Path: "C:\\Windows\\System32;C:\\Shared;C:\\OldUser;C:\\OldUser" },
      set: { Path: "C:\\Windows\\System32;C:\\Shared" },
      unset: [],
      hostEnv,
      otherScope: { Path: "C:\\Shared;C:\\Windows\\System32" },
    });
    expect(result).toEqual({ updated: true, added: 0, removed: 2 });
    expect(hostEnv.Path).toBe("C:\\Windows\\System32;C:\\Shared;C:\\Launcher");
  });

  it("keeps duplicates when removing the other scope copy via a system-scope change", () => {
    const hostEnv = { Path: "C:\\OldSystem;C:\\Shared;C:\\UserShare" };
    const result = syncHostPath({
      platform: "win32",
      scope: "sys",
      before: { Path: "C:\\OldSystem;C:\\Shared" },
      set: { Path: "C:\\Windows\\System32" },
      unset: [],
      hostEnv,
      otherScope: { Path: "C:\\Shared" },
    });
    expect(result).toEqual({ updated: true, added: 1, removed: 1 });
    expect(hostEnv.Path).toBe("C:\\Windows\\System32;C:\\Shared;C:\\UserShare");
  });

  it("warns and skips unresolved variable segments while keeping resolved ones", () => {
    const hostEnv = { PATH: "C:\\Windows\\System32" };
    const result = syncHostPath({
      platform: "win32",
      scope: "user",
      before: {},
      set: { Path: "%UNKNOWN_HOME%\\bin;C:\\Resolved" },
      unset: [],
      hostEnv,
    });
    expect(result?.updated).toBe(true);
    expect(result?.added).toBe(1);
    expect(result?.warnings?.[0]).toContain("未解析变量");
    expect(hostEnv.PATH).toBe("C:\\Windows\\System32;C:\\Resolved");
  });

  it("supports POSIX anchors: prepend before $PATH, append after it, keep critical dirs", () => {
    const hostEnv = { PATH: "/usr/bin:/my/old:/opt/user" };
    const result = syncHostPath({
      platform: "linux",
      scope: "user",
      before: { PATH: "/my/old:$PATH:/opt/user" },
      set: { PATH: "/node/bin:$PATH:/opt/user:/opt/new" },
      unset: [],
      hostEnv,
    });
    expect(result?.updated).toBe(true);
    expect(hostEnv.PATH).toBe("/node/bin:/usr/bin:/opt/user:/opt/new");
    expect(result?.added).toBe(2);
    expect(result?.removed).toBe(1);
  });

  it("expands POSIX variables, skips unresolved segments and ignores $PATH anchors", () => {
    const hostEnv = { PATH: "/usr/bin", R36_HOME: "/srv/node" };
    const result = syncHostPath({
      platform: "linux",
      scope: "user",
      before: {},
      set: { PATH: "$R36_HOME/bin:$MISSING/bin:$PATH:/usr/bin" },
      unset: [],
      hostEnv,
    });
    expect(result).toEqual({
      updated: true,
      added: 1,
      removed: 0,
      warnings: ["PATH 段含未解析变量，已跳过这些段的当前进程同步"],
    });
    expect(hostEnv.PATH).toBe("/srv/node/bin:/usr/bin");
  });

  it("reports already-current, empty, missing and PATH-removal edge cases", () => {
    const hostEnv = { PATH: "/usr/bin" };
    expect(
      syncHostPath({
        platform: "linux",
        scope: "user",
        before: { PATH: "/usr/bin" },
        set: { PATH: "/usr/bin" },
        unset: [],
        hostEnv,
      }),
    ).toEqual({ updated: false, added: 0, removed: 0, reason: "already-current" });
    expect(
      syncHostPath({
        platform: "linux",
        scope: "user",
        before: {},
        set: { PATH: "   " },
        unset: [],
        hostEnv,
      }),
    ).toEqual({ updated: false, added: 0, removed: 0, reason: "empty-target" });
    expect(
      syncHostPath({
        platform: "linux",
        scope: "user",
        before: { PATH: "/usr/bin" },
        set: {},
        unset: ["PATH"],
        hostEnv,
      }),
    ).toEqual({ updated: false, added: 0, removed: 0, reason: "path-removal-not-supported" });
    expect(plan({ hostEnv, set: { OTHER: "1" } })).toBeUndefined();
  });

  it("creates PATH when the host process has none", () => {
    const hostEnv: Record<string, string | undefined> = {};
    const result = syncHostPath({
      platform: "win32",
      scope: "user",
      before: {},
      set: { Path: "C:\\Tools" },
      unset: [],
      hostEnv,
    });
    expect(result).toEqual({ updated: true, added: 1, removed: 0 });
    expect(hostEnv.Path).toBe("C:\\Tools");
  });

  it("service writeReport syncs the host env only after a verified OS write", async () => {
    const stores: Record<"user" | "sys", Record<string, string>> = {
      user: { Path: "C:\\OldTools" },
      sys: { Path: "C:\\Windows\\System32", NODE_HOME: "D:\\Node26" },
    };
    const hostEnv: Record<string, string | undefined> = {
      Path: "C:\\Windows\\System32;D:\\DSH\\runtime\\bin",
    };
    const deps: EnvSystemDeps = {
      platform: "win32",
      readWindows: vi.fn(async (scope) => ({ ...stores[scope] })),
      writeWindows: vi.fn(async (scope, changes) => {
        const next = { ...stores[scope] };
        for (const key of Object.keys(changes.set)) next[key] = changes.set[key]!;
        for (const key of changes.unset) delete next[key];
        stores[scope] = next;
      }),
      readOtherScope: vi.fn(async (scope) => ({ ...stores[scope] })),
      hostEnv: hostEnv as NodeJS.ProcessEnv,
      isElevated: vi.fn(async () => false),
    };
    const service = new EnvSystemService(new Context(), config, deps);
    const report = await service.writeReport("user", {
      set: { Path: "C:\\OldTools;D:\\Node26\\bin" },
      unset: [],
    });
    expect(report.livePath).toEqual({ updated: true, added: 2, removed: 0 });
    expect(hostEnv.Path).toBe(
      "C:\\Windows\\System32;D:\\DSH\\runtime\\bin;C:\\OldTools;D:\\Node26\\bin",
    );
    expect(deps.readOtherScope).toHaveBeenCalledWith("sys");
  });

  it("service reconcileHostPath adds missing OS segments without writing the OS", async () => {
    const stores: Record<"user" | "sys", Record<string, string>> = {
      user: { Path: "C:\\Existing" },
      sys: {},
    };
    const hostEnv: Record<string, string | undefined> = {
      Path: "C:\\Windows\\System32;C:\\Existing",
    };
    const writeWindows = vi.fn(async () => undefined);
    const service = new EnvSystemService(new Context(), config, {
      platform: "win32",
      readWindows: vi.fn(async (scope) => ({ ...stores[scope] })),
      writeWindows,
      hostEnv: hostEnv as NodeJS.ProcessEnv,
      isElevated: vi.fn(async () => false),
    });
    stores.user.Path = "C:\\Existing;C:\\Recovered";
    const live = await service.reconcileHostPath("user");
    expect(live).toEqual({ updated: true, added: 1, removed: 0 });
    expect(hostEnv.Path).toBe("C:\\Windows\\System32;C:\\Existing;C:\\Recovered");
    expect(writeWindows).not.toHaveBeenCalled();
  });

  it("service leaves the host env untouched when the OS write fails and rolls back", async () => {
    const hostEnv: Record<string, string | undefined> = { Path: "C:\\Windows\\System32" };
    const deps: EnvSystemDeps = {
      platform: "win32",
      readWindows: vi.fn(async () => ({ Path: "C:\\Windows\\System32" })),
      writeWindows: vi.fn(async () => {
        throw new Error("access denied");
      }),
      hostEnv: hostEnv as NodeJS.ProcessEnv,
      isElevated: vi.fn(async () => false),
    };
    const service = new EnvSystemService(new Context(), config, deps);
    await expect(
      service.writeReport("user", { set: { Path: "C:\\Windows\\System32;C:\\Tools" }, unset: [] }),
    ).rejects.toThrow(/access denied/);
    expect(hostEnv.Path).toBe("C:\\Windows\\System32");
  });

  it("syncSystemScope reconciles an already-matching PATH without an OS write", async () => {
    const reconcileHostPath = vi.fn(async () => ({ updated: true, added: 1, removed: 0 }));
    const writeReport = vi.fn();
    const system: SystemTarget = {
      capabilities: () => ({ platform: "win32", writes: ["user"] }),
      read: vi.fn(async () => ({ Path: "C:\\Tools" })),
      write: vi.fn(async () => undefined),
      writeReport,
      reconcileHostPath,
    };
    const result = await syncSystemScope(system, "user", [
      { key: "PATH", value: "C:\\Tools", strategy: "append" },
    ]);
    expect(result).toMatchObject({
      written: false,
      set: [],
      unset: [],
      livePath: { updated: true, added: 1, removed: 0 },
    });
    expect(writeReport).not.toHaveBeenCalled();
    expect(reconcileHostPath).toHaveBeenCalledWith("user");
  });

  it("syncSystemScope forwards livePath and warnings from writeReport", async () => {
    const system: SystemTarget = {
      capabilities: () => ({ platform: "win32", writes: ["user"] }),
      read: vi.fn(async () => ({ Path: "C:\\Old" })),
      write: vi.fn(async () => undefined),
      writeReport: vi.fn(async () => ({
        scope: "user" as const,
        warnings: ["guard note"],
        livePath: {
          updated: true,
          added: 1,
          removed: 0,
          warnings: ["sync note"],
        },
      })),
    };
    const result = await syncSystemScope(system, "user", [
      { key: "Path", value: "C:\\Old;C:\\New", strategy: "append" },
    ]);
    expect(result).toMatchObject({
      written: true,
      set: ["Path"],
      livePath: { updated: true, added: 1, removed: 0 },
    });
    expect(result?.warnings).toEqual(["guard note", "sync note"]);
  });
});
