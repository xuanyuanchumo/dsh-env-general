import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "dsh-env-core";

import { envTools } from "../src/env-tools.js";

import { harness, options } from "./env-os-support.js";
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
