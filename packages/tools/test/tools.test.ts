import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "dsh-env-core";
import { envTools } from "../src/env-tools.js";
import { runtimeTools } from "../src/runtime-tools.js";

const ctx = {} as Context;
const options = {
  dryRunByDefault: true,
  revealRequiresApproval: true,
  defaultScope: "project",
  syncUserScope: true,
};

describe("tool surface", () => {
  it("defines exactly 18 uniquely named tools", () => {
    const names = [...envTools(ctx, options), ...runtimeTools(ctx)].map((tool) => tool.name);
    expect(names).toHaveLength(18);
    expect(new Set(names).size).toBe(18);
  });

  it("covers the documented env and runtime prefixes", () => {
    const names = [...envTools(ctx, options), ...runtimeTools(ctx)].map((tool) => tool.name);
    expect(names.filter((name) => name.startsWith("env_"))).toHaveLength(9);
    expect(names.filter((name) => name.startsWith("runtime_"))).toHaveLength(6);
    expect(names.filter((name) => name.startsWith("source_"))).toHaveLength(3);
  });
});

describe("env tools against a live service", () => {
  it("stages through env_set and reads through env_get", async () => {
    const context = new Context();
    const core = new EnvService(
      context,
      {
        storageBackend: "json",
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const tools = envTools(context, options);
    const set = tools.find((tool) => tool.name === "env_set");
    const get = tools.find((tool) => tool.name === "env_get");
    expect(set?.execute).toBeDefined();

    const staged = (await set!.execute!(
      { scope: "project", key: "FOO", value: "bar" },
      {} as never,
    )) as {
      planId: string;
    };
    expect(staged.planId).toMatch(/^[0-9a-f]{22}$/);
    await core.apply(staged.planId, "test");

    const read = (await get!.execute!({ key: "FOO", scope: "project" }, {} as never)) as {
      value?: string;
      masked: boolean;
    };
    expect(read.value).toBe("bar");
    expect(read.masked).toBe(false);
  });

  it("mirrors user scope writes into the system provider", async () => {
    const context = new Context();
    new EnvService(
      context,
      {
        storageBackend: "json",
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const writes: Array<{ set: Record<string, string>; unset: string[] }> = [];
    const system = {
      capabilities: () => ({ writes: ["user"] }),
      read: async () => ({}),
      write: async (_scope: string, changes: { set: Record<string, string>; unset: string[] }) => {
        writes.push(changes);
      },
    };
    context.provide("envSystem", system);
    const tools = envTools(context, options);
    const set = tools.find((tool) => tool.name === "env_set");
    const result = (await set!.execute!(
      { scope: "user", key: "FOO", value: "bar", dryRun: false },
      {} as never,
    )) as { system?: { written: boolean; set: string[] } };

    expect(result.system?.written).toBe(true);
    expect(result.system?.set).toEqual(["FOO"]);
    expect(writes).toEqual([{ set: { FOO: "bar" }, unset: [] }]);
  });
});
