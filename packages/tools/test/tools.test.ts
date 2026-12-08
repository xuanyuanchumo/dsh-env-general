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
  allowSystemWrite: false,
};

describe("tool surface", () => {
  it("defines exactly 30 uniquely named tools", () => {
    const names = [...envTools(ctx, options), ...runtimeTools(ctx)].map((tool) => tool.name);
    expect(names).toHaveLength(30);
    expect(new Set(names).size).toBe(30);
  });

  it("covers the documented env and runtime prefixes", () => {
    const names = [...envTools(ctx, options), ...runtimeTools(ctx)].map((tool) => tool.name);
    expect(names.filter((name) => name.startsWith("env_"))).toHaveLength(17);
    expect(names.filter((name) => name.startsWith("runtime_"))).toHaveLength(10);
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

  it("imports a .env document and exports it as dotenv", async () => {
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
    const importer = tools.find((tool) => tool.name === "env_import");
    const exporter = tools.find((tool) => tool.name === "env_export");
    const imported = (await importer!.execute!(
      { scope: "project", content: "FOO=bar\nTOKEN='a b'\n", dryRun: true },
      {} as never,
    )) as { planId: string; count: number };
    expect(imported.count).toBe(2);
    await core.apply(imported.planId, "test");

    const exported = (await exporter!.execute!(
      { scope: "project", format: "dotenv", inline: true },
      {} as never,
    )) as { content: string; keys: number };
    expect(exported.keys).toBe(2);
    expect(exported.content).toContain('TOKEN="a b"');
    expect(exported.content).not.toContain("path:");
  });

  it("stores a secret in the credential vault and resolves its ref", async () => {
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
    const stored = new Map<string, string>();
    context.provide("credentials", {
      resolve: async (ref: string) =>
        stored.has(String(ref)) ? { value: stored.get(String(ref))!, source: "file" } : undefined,
      describe: async (ref: string) => ({
        configured: stored.has(String(ref)),
        source: stored.has(String(ref)) ? "file" : undefined,
        masked: stored.has(String(ref)) ? "***" : undefined,
      }),
      set: async (ref: string, value: string) => {
        stored.set(String(ref), value);
      },
      unset: async (ref: string) => {
        stored.delete(String(ref));
      },
    });
    context.provide("approval", {
      request: async () => "allowed-once",
    });
    const tools = envTools(context, options);
    const vault = tools.find((tool) => tool.name === "env_vault_set");
    const get = tools.find((tool) => tool.name === "env_get");
    const list = tools.find((tool) => tool.name === "env_vault_list");
    await vault!.execute!({ scope: "project", key: "TOKEN", value: "s3cret" }, {
      agent: { id: "test" },
      callId: "call-1",
    } as never);
    const entry = await core.rawEntries("project");
    expect(Object.values(entry).find((row) => row.key === "TOKEN")?.value).toBe(
      "DSH_ENV_PROJECT_TOKEN",
    );
    const revealed = (await get!.execute!({ scope: "project", key: "TOKEN", reveal: true }, {
      agent: { id: "test" },
      callId: "call-2",
    } as never)) as { value: string; secret?: boolean };
    expect(revealed.value).toBe("s3cret");
    const refs = (await list!.execute!({ scope: "project" }, {} as never)) as {
      refs: Array<{ configured: boolean }>;
    };
    expect(refs.refs).toEqual([
      {
        key: "TOKEN",
        ref: "DSH_ENV_PROJECT_TOKEN",
        configured: true,
        source: "file",
        masked: undefined,
      },
    ]);
  });

  it("writes the machine scope through the system provider when enabled", async () => {
    const context = new Context();
    new EnvService(
      context,
      {
        storageBackend: "json",
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
        allowSystemWrite: true,
      },
      { store: new MemoryStateStore() },
    );
    const writes: string[] = [];
    context.provide("envSystem", {
      capabilities: () => ({ writes: ["user", "sys"] }),
      read: async () => ({}),
      write: async (scope: string) => {
        writes.push(scope);
      },
    });
    const tools = envTools(context, { ...options, allowSystemWrite: true });
    const set = tools.find((tool) => tool.name === "env_set");
    const result = (await set!.execute!(
      { scope: "sys", key: "FOO", value: "bar", dryRun: false },
      {} as never,
    )) as { system?: { scope: string; written: boolean } };
    expect(result.system?.scope).toBe("sys");
    expect(result.system?.written).toBe(true);
    expect(writes).toEqual(["sys"]);
  });
});
