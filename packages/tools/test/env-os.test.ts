import { describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "dsh-env-core";
import type { OsDomainRead } from "dsh-env-system";
import { envTools, importCaseConflict, osValueUnresolved } from "../src/env-tools.js";

const options = {
  dryRunByDefault: true,
  revealRequiresApproval: true,
  defaultScope: "user",
  syncUserScope: false,
  allowSystemWrite: false,
};

function defaultDomains(platform: NodeJS.Platform): OsDomainRead[] {
  return [
    {
      id: "user",
      available: true,
      writable: true,
      source: "HKCU\\Environment",
      values: { EDITOR: "vim", Shared: "from-user" },
    },
    {
      id: "sys",
      available: true,
      writable: false,
      source: "HKLM",
      values: { Shared: "from-sys", SystemOnly: "yes" },
    },
    {
      id: "volatile",
      available: true,
      writable: false,
      source: "HKCU\\Volatile Environment",
      values: { LOGONSERVER: "\\\\dc01" },
    },
    {
      id: "shell",
      available: true,
      writable: false,
      source: platform === "win32" ? "PowerShell / Git Bash profiles" : "~/.profile",
      values: { FROM_RC: "$HOME/bin", LITERAL: "/opt/x" },
      unresolved: ["FROM_RC"],
    },
  ];
}

interface HarnessOptions {
  platform?: NodeJS.Platform;
  rows?: OsDomainRead[];
  seed?: boolean;
  withInventory?: boolean;
  inventoryError?: Error;
}

async function harness(input: HarnessOptions = {}) {
  const platform = input.platform ?? "win32";
  const rows = input.rows ?? defaultDomains(platform);
  const inventory = vi.fn(async (ids?: readonly string[], opts?: { trigger?: string }) => {
    if (input.inventoryError) throw input.inventoryError;
    return {
      domains: ids?.length ? rows.filter((row) => ids.includes(row.id)) : rows,
      scan: { state: "ready", revision: 2, trigger: opts?.trigger ?? "request" },
    };
  });
  const invalidate = vi.fn();
  const safetyCalls: Array<{ extraUserDirs?: readonly string[] } | undefined> = [];
  const ctx = new Context();
  const core = new EnvService(
    ctx,
    {
      storageBackend: "json",
      defaultProjectFile: ".dshenv.toml",
      planTtlMs: 600_000,
      maxSnapshots: 5,
      journalLimit: 100,
    },
    { store: new MemoryStateStore() },
  );
  await core.ready();
  if (input.seed !== false) {
    await core.apply((await core.planSet("user", "EDITOR", "nano")).id, "test");
    await core.apply((await core.planSet("user", "PLUGIN_ONLY", "local")).id, "test");
  }
  ctx.provide("envSystem", {
    read: async () => ({}),
    write: async () => undefined,
    capabilities: () => ({
      platform,
      reads: platform === "win32" ? ["user", "sys", "volatile", "shell"] : ["user", "shell"],
      writes: ["user"],
    }),
    domains: async (ids?: readonly string[]) =>
      ids?.length ? rows.filter((row) => ids.includes(row.id)) : rows,
    invalidate,
    ...(input.withInventory === false ? {} : { inventory }),
    scanStatus: async () => ({
      state: "ready",
      stale: false,
      refreshing: false,
      revision: 1,
      available: rows.filter((row) => row.available).length,
      unavailable: rows.filter((row) => !row.available).length,
      total: rows.length,
      entries: rows.reduce((total, row) => total + Object.keys(row.values).length, 0),
    }),
    safetyReport: async (reportOptions?: { extraUserDirs?: readonly string[] }) => {
      safetyCalls.push(reportOptions);
      return {
        platform,
        guard: "strict" as const,
        protectedKeys: platform === "win32" ? ["SystemRoot"] : ["HOME"],
        limits: { maxValueBytes: 32_767, maxPathBytes: 32_767, warnPathBytes: 8_191 },
        machineWritable: false,
        elevated: false,
        risk: "ok" as const,
        paths: [
          {
            scope: "user" as const,
            present: true,
            segments: 2,
            bytes: 24,
            risk: "ok" as const,
            findings: [],
          },
        ],
      };
    },
    osSnapshots: async (scope?: "user" | "sys") => {
      const all = [
        {
          scope: "user" as const,
          revision: 2,
          createdAt: "2026-12-18T00:00:00.000Z",
          reason: "write",
          bytes: 512,
          keys: 3,
          redacted: 1,
        },
        {
          scope: "sys" as const,
          revision: 1,
          createdAt: "2026-12-18T00:00:00.000Z",
          reason: "write",
          bytes: 256,
          keys: 2,
          redacted: 0,
        },
      ];
      return scope ? all.filter((row) => row.scope === scope) : all;
    },
    restoreOsSnapshot: async (
      scope: "user" | "sys",
      revision?: number,
      restoreOptions?: { dryRun?: boolean },
    ) => {
      if (restoreOptions?.dryRun === true) {
        return {
          scope,
          restored: false,
          restoredFrom: revision ?? 1,
          dryRun: true,
          changes: { set: ["EDITOR"], unset: ["OLD"] },
          warnings: [],
          skippedRedacted: [],
        };
      }
      return {
        scope,
        restored: true,
        restoredFrom: revision ?? 1,
        snapshot: { revision: 3, createdAt: "2026-12-18T00:00:00.000Z" },
        warnings: [],
        skippedRedacted: [],
      };
    },
  });
  const tool = envTools(ctx, options).find((row) => row.name === "env_os");
  const run = (args: Record<string, unknown>, exec: unknown = {}) =>
    tool!.execute!(args, exec as never) as Promise<Record<string, any>>;
  return { ctx, core, run, inventory, invalidate, safetyCalls };
}

describe("env_os read", () => {
  it("compares OS domains with a scope and marks drift", async () => {
    const { core, run } = await harness();
    const result = await run({ scope: "user", domains: ["user", "sys", "volatile"] });
    expect(result.platform).toBe(process.platform);
    expect(result.scan).toMatchObject({ state: "ready", revision: 1, available: 4 });
    expect(result.domains.map((row: { id: string }) => row.id)).toEqual([
      "user",
      "sys",
      "volatile",
    ]);
    const byKey = new Map(result.rows.map((row: { key: string }) => [row.key, row]));
    expect(byKey.get("EDITOR")).toMatchObject({
      status: "differs",
      plugin: { value: "nano", masked: false },
      os: { value: "vim", masked: false, domains: ["user"] },
    });
    expect(byKey.get("PLUGIN_ONLY")).toMatchObject({ status: "plugin-only" });
    expect(byKey.get("PLUGIN_ONLY")).not.toHaveProperty("os");
    expect(byKey.get("SystemOnly")).toMatchObject({ status: "os-only" });
    expect(byKey.get("Shared")).toMatchObject({
      status: "os-only",
      os: { value: "from-user", domains: ["user", "sys"] },
    });
    expect(result.summary).toMatchObject({ differs: 1, "plugin-only": 1, "os-only": 3 });
    await core.dispose();
  });

  it("defaults to the domains the host reports", async () => {
    const { core, run } = await harness({ platform: process.platform });
    const result = await run({});
    expect(result.domains.map((row: { id: string }) => row.id)).toEqual(
      process.platform === "win32" ? ["user", "sys", "volatile", "shell"] : ["user", "shell"],
    );
    await core.dispose();
  });

  it("forces a fresh inventory read when refresh is requested", async () => {
    const { core, run, inventory } = await harness();
    const result = await run({ domains: ["user"], refresh: true });
    expect(inventory).toHaveBeenCalledWith(["user"], { force: true, trigger: "refresh" });
    expect(result.scan).toMatchObject({ revision: 2, trigger: "refresh" });
    expect(result.domains.map((row: { id: string }) => row.id)).toEqual(["user"]);
    await core.dispose();
  });

  it("invalidates before a forced read on providers without inventory", async () => {
    const { core, run, invalidate } = await harness({ withInventory: false });
    const result = await run({ domains: ["user"], refresh: true });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(result.scan).toMatchObject({ revision: 1 });
    expect(result.domains.map((row: { id: string }) => row.id)).toEqual(["user"]);
    await core.dispose();
  });

  it("falls back to domains when a forced inventory read rejects", async () => {
    const { core, run, invalidate } = await harness({
      inventoryError: new Error("transient registry failure"),
    });
    const result = await run({ domains: ["user"], refresh: true });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(result.domains.map((row: { id: string }) => row.id)).toEqual(["user"]);
    expect(result.scan).toMatchObject({ revision: 1 });
    await core.dispose();
  });

  it("masks sensitive names and keeps reveal behind approval", async () => {
    const { core, run } = await harness({
      seed: false,
      rows: [
        {
          id: "user",
          available: true,
          writable: true,
          values: { API_TOKEN: "super-secret", PLAIN: "visible" },
        },
      ],
    });
    const result = await run({ domains: ["user"] });
    const byKey = new Map(result.rows.map((row: { key: string }) => [row.key, row]));
    expect(byKey.get("API_TOKEN")?.os).toMatchObject({ value: "****", masked: true });
    expect(byKey.get("PLAIN")?.os).toMatchObject({ value: "visible", masked: false });

    const revealed = await run({ domains: ["user"], reveal: true, confirmReveal: true });
    expect(revealed.reveal).toBe(true);
    expect(revealed.rows.find((row: { key: string }) => row.key === "API_TOKEN")?.os?.value).toBe(
      "super-secret",
    );
    const audit = await core.journal({ op: "reveal" });
    expect(audit.records).toHaveLength(1);
    expect(audit.records[0]).toMatchObject({
      op: "reveal",
      scope: "user",
      actor: "tool:env_os",
      keys: ["API_TOKEN"],
    });

    const denied = await run({ domains: ["user"], reveal: true });
    expect(denied.reveal).toBe(false);
    expect(denied.hint).toContain("not approved");
    expect((await core.journal({ op: "reveal" })).records).toHaveLength(1);
    await core.dispose();
  });

  it("reports an unreadable domain without failing the inventory", async () => {
    const { core, run } = await harness({
      seed: false,
      rows: [
        { id: "sys", available: false, reason: "Access is denied", writable: false, values: {} },
      ],
    });
    const result = await run({ domains: ["sys"] });
    expect(result.domains[0]).toMatchObject({
      id: "sys",
      available: false,
      reason: "Access is denied",
    });
    await core.dispose();
  });

  it("rejects unknown domain names", async () => {
    const { core, run } = await harness();
    await expect(run({ domains: ["registry"] })).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await core.dispose();
  });

  it("flags OS keys that only differ by case", async () => {
    const { core, run } = await harness({
      seed: false,
      rows: [
        {
          id: "user",
          available: true,
          writable: true,
          values: { PATH: "a", Path: "b" },
        },
      ],
    });
    const result = await run({ domains: ["user"] });
    expect(result.osDuplicates).toEqual(process.platform === "win32" ? ["Path"] : []);
    await core.dispose();
  });
});

describe("env_os import", () => {
  it("stages OS-only keys by default and imports through the plan path", async () => {
    const { core, run } = await harness();
    const staged = await run({ action: "import", scope: "user" });
    expect(staged.keys).toEqual(["LITERAL", "LOGONSERVER", "Shared", "SystemOnly"]);
    expect(
      staged.diff
        .filter((row: { action: string }) => row.action !== "unchanged")
        .map((row: { action: string }) => row.action),
    ).toEqual(["add", "add", "add", "add"]);

    const applied = await run({ action: "import", scope: "user", dryRun: false });
    expect(applied).toMatchObject({ applied: 4 });
    const listed = await core.list("user");
    expect(listed.entries.map((row) => row.key)).toContain("SystemOnly");
    await core.dispose();
  });

  it("imports explicit keys including a plugin override", async () => {
    const { core, run } = await harness();
    const staged = await run({ action: "import", scope: "user", keys: ["EDITOR"] });
    expect(staged.keys).toEqual(["EDITOR"]);
    expect(staged.diff[0]).toMatchObject({ key: "EDITOR", action: "update", after: "vim" });
    await core.dispose();
  });

  it("fails closed for sensitive keys unless secret is set", async () => {
    const { core, run } = await harness({
      seed: false,
      rows: [
        {
          id: "user",
          available: true,
          writable: true,
          values: { API_TOKEN: "super-secret" },
        },
      ],
    });
    await expect(run({ action: "import", scope: "user" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });

    const staged = await run({ action: "import", scope: "user", secret: true });
    expect(staged.diff[0]).toMatchObject({ key: "API_TOKEN", after: "****", masked: true });
    await core.dispose();
  });

  it("skips unresolved shell expressions and reports why", async () => {
    const { core, run } = await harness({ platform: "linux" });
    const result = await run({
      action: "import",
      scope: "user",
      domains: ["shell"],
      keys: ["FROM_RC", "LITERAL"],
    });
    expect(result.keys).toEqual(["LITERAL"]);
    expect(result.skipped[0]).toContain("FROM_RC");
    await core.dispose();
  });

  it("matches unresolved shell keys case-insensitively on Windows", () => {
    expect(osValueUnresolved(["Path"], "PATH", true)).toBe(true);
    expect(osValueUnresolved(["Path"], "PATH", false)).toBe(false);
    expect(osValueUnresolved(["Path"], "OTHER", true)).toBe(false);
  });

  it("reports when the requested keys have no OS value", async () => {
    const { core, run } = await harness();
    await expect(run({ action: "import", scope: "user", keys: ["MISSING"] })).rejects.toMatchObject(
      {
        code: "E_VALUE_INVALID",
      },
    );
    await core.dispose();
  });

  it("rejects control characters in OS values", async () => {
    const { core, run } = await harness({
      seed: false,
      rows: [
        {
          id: "user",
          available: true,
          writable: true,
          values: { MULTI: "one\ntwo", OK: "fine" },
        },
      ],
    });
    const staged = await run({ action: "import", scope: "user", keys: ["MULTI", "OK"] });
    expect(staged.keys).toEqual(["OK"]);
    expect(staged.skipped[0]).toContain("MULTI");
    await core.dispose();
  });

  it("imports only one of two OS keys that differ by case", async () => {
    const { core, run } = await harness({
      seed: false,
      rows: [
        {
          id: "user",
          available: true,
          writable: true,
          values: { PATH: "a", Path: "b" },
        },
      ],
    });
    const staged = await run({ action: "import", scope: "user", keys: ["PATH", "Path"] });
    if (process.platform === "win32") {
      expect(staged.keys).toEqual(["PATH"]);
      expect(staged.skipped[0]).toContain("Path");
    } else {
      expect(staged.keys).toEqual(expect.arrayContaining(["PATH", "Path"]));
      expect(staged.keys).toHaveLength(2);
      expect(staged.skipped).toEqual([]);
    }
    await core.dispose();
  });

  it("refuses to shadow a differently-cased scope entry on Windows", async () => {
    const { core, run } = await harness({
      seed: false,
      rows: [
        {
          id: "user",
          available: true,
          writable: true,
          values: { PATH: "from-os", OK: "yes" },
        },
      ],
    });
    await core.apply((await core.planSet("user", "Path", "local")).id, "test");
    const staged = await run({ action: "import", scope: "user", keys: ["PATH", "OK"] });
    if (process.platform === "win32") {
      expect(staged.keys).toEqual(["OK"]);
      expect(staged.skipped[0]).toContain("Path");
    } else {
      // POSIX keys are case-sensitive: `Path` and `PATH` are distinct.
      expect(staged.keys).toEqual(expect.arrayContaining(["PATH", "OK"]));
      expect(staged.keys).toHaveLength(2);
      expect(staged.skipped).toEqual([]);
    }
    await core.dispose();
  });

  it("explains case conflicts only where the OS treats names as equal", () => {
    expect(importCaseConflict(true, "PATH", "Path", undefined)).toContain("大小写重复");
    expect(importCaseConflict(true, "PATH", undefined, "Path")).toContain("作用域已有 Path");
    expect(importCaseConflict(true, "PATH", undefined, "PATH")).toBeUndefined();
    expect(importCaseConflict(false, "PATH", "Path", "Path")).toBeUndefined();
  });

  it("fails loudly when the host has no envSystem service", async () => {
    const ctx = new Context();
    const core = new EnvService(
      ctx,
      {
        storageBackend: "json",
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const tool = envTools(ctx, options).find((row) => row.name === "env_os");
    await expect(tool!.execute!({}, {} as never)).rejects.toMatchObject({
      code: "E_PROVIDER_FAILED",
    });
    await core.dispose();
  });
});

describe("env_os safety", () => {
  it("returns the write guard's posture without reading domains", async () => {
    const { run, inventory } = await harness();
    const result = await run({ action: "safety" });
    expect(result).toMatchObject({ guard: "strict", risk: "ok", machineWritable: false });
    expect(result.protectedKeys).toContain("SystemRoot");
    expect(result.paths[0]).toMatchObject({ scope: "user", present: true });
    expect(inventory).not.toHaveBeenCalled();
  });

  it("R22 forwards validated extraUserDirs to the safety report", async () => {
    const { run, safetyCalls, inventory } = await harness();
    await run({ action: "safety", extraUserDirs: ["D:\\Tools", "D:\\Shared"] });
    expect(safetyCalls.at(-1)).toEqual({ extraUserDirs: ["D:\\Tools", "D:\\Shared"] });
    await run({ action: "safety" });
    expect(safetyCalls.at(-1)).toBeUndefined();
    await expect(run({ action: "safety", extraUserDirs: ["D:\\Tools", 7] })).rejects.toThrow();
    await expect(run({ action: "safety", extraUserDirs: "D:\\Tools" })).rejects.toThrow();
    expect(inventory).not.toHaveBeenCalled();
  });

  it("reports a host without the guard as a provider failure", async () => {
    const ctx = new Context();
    const core = new EnvService(
      ctx,
      {
        storageBackend: "json",
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    ctx.provide("envSystem", { read: async () => ({}), write: async () => undefined });
    const tool = envTools(ctx, options).find((row) => row.name === "env_os");
    await expect(tool!.execute!({ action: "safety" }, {} as never)).rejects.toMatchObject({
      code: "E_PROVIDER_FAILED",
    });
    await core.dispose();
  });
});

describe("env_os snapshots and restore", () => {
  it("lists values-free snapshot metadata for all scopes or one scope", async () => {
    const { run, core, inventory } = await harness();
    const all = await run({ action: "snapshots" });
    expect(all.snapshots.map((row: { scope: string }) => row.scope)).toEqual(["user", "sys"]);
    const user = await run({ action: "snapshots", scope: "user" });
    expect(user.snapshots).toEqual([
      expect.objectContaining({ scope: "user", revision: 2, keys: 3, redacted: 1 }),
    ]);
    expect(inventory).not.toHaveBeenCalled();
    await expect(run({ action: "snapshots", scope: "project" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await core.dispose();
  });

  it("requires an explicit positive revision and a valid OS scope for restore", async () => {
    const { run, core, inventory } = await harness();
    await expect(run({ action: "restore" })).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(run({ action: "restore", revision: 0 })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(run({ action: "restore", revision: 1.5 })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(run({ action: "restore", scope: "project", revision: 1 })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    const restored = await run({ action: "restore", scope: "user", revision: 2 });
    expect(restored).toMatchObject({ scope: "user", restored: true, restoredFrom: 2 });
    expect(inventory).not.toHaveBeenCalled();
    await core.dispose();
  });

  it("passes dryRun to restoreOsSnapshot for previews without applying", async () => {
    const { run, core, inventory } = await harness();
    const preview = await run({ action: "restore", scope: "user", revision: 2, dryRun: true });
    expect(preview).toMatchObject({
      scope: "user",
      restored: false,
      restoredFrom: 2,
      dryRun: true,
      changes: { set: ["EDITOR"], unset: ["OLD"] },
    });
    expect(preview.snapshot).toBeUndefined();
    expect(inventory).not.toHaveBeenCalled();
    await core.dispose();
  });

  it("reports a host without snapshot storage or restore as a provider failure", async () => {
    const ctx = new Context();
    const core = new EnvService(
      ctx,
      {
        storageBackend: "json",
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    ctx.provide("envSystem", { read: async () => ({}), write: async () => undefined });
    const tool = envTools(ctx, options).find((row) => row.name === "env_os");
    await expect(tool!.execute!({ action: "snapshots" }, {} as never)).rejects.toMatchObject({
      code: "E_PROVIDER_FAILED",
    });
    await expect(
      tool!.execute!({ action: "restore", revision: 1 }, {} as never),
    ).rejects.toMatchObject({ code: "E_PROVIDER_FAILED" });
    await core.dispose();
  });

  it("rejects unknown actions with the expanded action list", async () => {
    const { run, core } = await harness();
    await expect(run({ action: "explode" })).rejects.toThrow(
      /read, import, safety, snapshots, or restore/,
    );
    await core.dispose();
  });
});
