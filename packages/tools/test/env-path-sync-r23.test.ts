import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvError, EnvService, MemoryStateStore } from "dsh-env-core";
import { envTools, type EnvToolOptions } from "../src/env-tools.js";

const temporary: string[] = [];
const WINDOWS = process.platform === "win32";
const SEP = WINDOWS ? ";" : ":";
const pathKey = WINDOWS ? "Path" : "PATH";

const options: EnvToolOptions = {
  dryRunByDefault: true,
  revealRequiresApproval: true,
  defaultScope: "project",
  syncUserScope: true,
  allowSystemWrite: false,
};

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

async function setup(
  initial: { user?: Record<string, string>; sys?: Record<string, string> } = {},
) {
  const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-path-r23-"));
  temporary.push(dataDir);
  const ctx = new Context();
  const core = new EnvService(
    ctx,
    {
      storageBackend: "json",
      dataDir,
      defaultProjectFile: ".dshenv.toml",
      planTtlMs: 600_000,
      maxSnapshots: 5,
      journalLimit: 100,
    },
    { store: new MemoryStateStore() },
  );
  const state: Record<"user" | "sys", Record<string, string>> = {
    user: { ...initial.user },
    sys: { ...initial.sys },
  };
  const writes: Array<{
    scope: "user" | "sys";
    set: Record<string, string>;
    unset: string[];
    allowPathShrink?: boolean;
  }> = [];
  ctx.provide("envSystem", {
    capabilities: () => ({
      platform: process.platform,
      reads: WINDOWS ? ["user", "sys"] : ["user"],
      writes: WINDOWS ? ["user", "sys"] : ["user"],
    }),
    read: async (scope: "user" | "sys") => ({ ...state[scope] }),
    write: async () => undefined,
    writeReport: async (
      scope: "user" | "sys",
      changes: { set: Record<string, string>; unset: readonly string[]; allowPathShrink?: boolean },
    ) => {
      writes.push({
        scope,
        set: { ...changes.set },
        unset: [...changes.unset],
        ...(changes.allowPathShrink === true ? { allowPathShrink: true } : {}),
      });
      for (const [key, value] of Object.entries(changes.set)) state[scope][key] = value;
      for (const key of changes.unset) delete state[scope][key];
      return { scope, warnings: [] };
    },
  } as never);
  const tools = envTools(ctx, { ...options });
  const run = async (name: string, args: Record<string, unknown>) => {
    const found = tools.find((tool) => tool.name === name);
    if (!found?.execute) throw new Error(`missing ${name}`);
    return (await found.execute(args, {
      agent: { id: "test" },
      callId: `call-${name}`,
    } as never)) as Record<string, unknown>;
  };
  return { ctx, core, state, writes, run };
}

describe("env tools R23 PATH mirror safety", () => {
  it("stages and applies a user PATH append as the merged live PATH", async () => {
    const base = WINDOWS ? "C:\\Windows;C:\\Tools" : "/usr/bin:/bin";
    const extra = WINDOWS ? "D:\\Runtime\\bin" : "/opt/runtime/bin";
    const initial = { user: { [pathKey]: base } };
    const { run, core } = await setup(initial);

    const staged = (await run("env_set", {
      scope: "user",
      key: "PATH",
      value: extra,
      strategy: "append",
      dryRun: true,
    })) as { planId: string; diff: Array<{ after?: string }> };
    expect(staged.diff[0]?.after).toBe(`${base}${SEP}${extra}`);

    const applied = await run("env_apply", { planId: staged.planId });
    expect(applied.system).toMatchObject({ scope: "user", written: true });
    const raw = await core.rawEntries("user");
    const entry = Object.values(raw).find((item) => item.key.toUpperCase() === "PATH");
    expect(entry).toMatchObject({ value: `${base}${SEP}${extra}`, strategy: "replace" });
  });

  it("merges prepend into the live user PATH without dropping existing entries", async () => {
    const base = WINDOWS ? "C:\\Windows;C:\\Tools" : "/usr/bin:/bin";
    const extra = WINDOWS ? "D:\\Runtime\\bin" : "/opt/runtime/bin";
    const { run, state, writes } = await setup({ user: { [pathKey]: base } });
    const result = await run("env_set", {
      scope: "user",
      key: "PATH",
      value: extra,
      strategy: "prepend",
      dryRun: false,
    });
    expect(result.system).toMatchObject({ scope: "user", written: true });
    expect(state.user[pathKey]).toBe(`${extra}${SEP}${base}`);
    expect(writes[0]?.allowPathShrink).toBe(true);
  });

  it("removes the plugin PATH entry without clearing the OS PATH", async () => {
    const base = WINDOWS ? "C:\\Windows;C:\\Tools" : "/usr/bin:/bin";
    const extra = WINDOWS ? "D:\\Runtime\\bin" : "/opt/runtime/bin";
    const { run, state, writes } = await setup({ user: { [pathKey]: base } });
    await run("env_set", {
      scope: "user",
      key: "PATH",
      value: extra,
      strategy: "append",
      dryRun: false,
    });
    const removed = (await run("env_unset", {
      scope: "user",
      keys: ["PATH"],
      dryRun: false,
    })) as { system?: { written: boolean; warnings?: string[] } };
    expect(removed.system?.written).toBe(false);
    expect(removed.system?.warnings?.join(" ")).toContain("保留");
    expect(state.user[pathKey]).toBe(`${base}${SEP}${extra}`);
    expect(writes).toHaveLength(1);
  });

  it("rejects PATH mask or empty additions in an OS-synced scope", async () => {
    const { run } = await setup({
      user: { [pathKey]: WINDOWS ? "C:\\Windows;C:\\Tools" : "/usr/bin:/bin" },
    });
    await expect(
      run("env_set", { scope: "user", key: "PATH", value: "", strategy: "mask" }),
    ).rejects.toBeInstanceOf(EnvError);
    await expect(
      run("env_set", { scope: "user", key: "PATH", value: "  ", strategy: "append" }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
  });

  it.skipIf(!WINDOWS)("targets the system domain when editing the sys scope", async () => {
    const sysBase = WINDOWS ? "C:\\Windows;C:\\SystemTools" : "/usr/bin:/bin";
    const userBase = WINDOWS ? "C:\\Users\\me\\bin" : "/home/me/bin";
    const extra = WINDOWS ? "D:\\SysRuntime\\bin" : "/opt/sysruntime/bin";
    const { run, core, state, writes } = await setup({
      sys: { [pathKey]: sysBase },
      user: { [pathKey]: userBase },
    });
    await core.setMachineWriteEnabled(true);
    const plan = await run("env_set", {
      scope: "sys",
      key: "PATH",
      value: extra,
      strategy: "append",
      dryRun: true,
    });
    expect((plan.diff as Array<{ after?: string }>)[0]?.after).toBe(`${sysBase}${SEP}${extra}`);
    const applied = await run("env_apply", { planId: String(plan.planId) });
    expect(applied.system).toMatchObject({ scope: "sys", written: true });
    expect(state.sys[pathKey]).toBe(`${sysBase}${SEP}${extra}`);
    expect(state.user[pathKey]).toBe(userBase);
    expect(writes.every((row) => row.scope === "sys")).toBe(true);
  });
});
