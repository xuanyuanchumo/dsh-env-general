import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvError, EnvService, MemoryStateStore } from "dsh-env-core";
import { envTools } from "../src/env-tools.js";
import { asJson } from "../src/helpers.js";
import { runtimeTools } from "../src/runtime-tools.js";
import { vaultRef } from "../src/vault.js";

const ctx = {} as Context;
const options = {
  dryRunByDefault: true,
  revealRequiresApproval: true,
  defaultScope: "project",
  syncUserScope: true,
  allowSystemWrite: false,
};

describe("tool surface", () => {
  it("defines exactly 44 uniquely named tools", () => {
    const names = [...envTools(ctx, options), ...runtimeTools(ctx)].map((tool) => tool.name);
    expect(names).toHaveLength(44);
    expect(new Set(names).size).toBe(44);
  });

  it("normalizes output to the host's lossless JSON boundary", () => {
    const sparse: unknown[] = [];
    sparse[0] = 1;
    sparse[2] = 3;
    expect(
      asJson({
        keep: 1,
        drop: undefined,
        nested: { drop: undefined, keep: "x" },
        list: [1, undefined, { drop: undefined, keep: true }],
        sparse,
        date: new Date("2026-12-13T00:00:00.000Z"),
      }),
    ).toEqual({
      keep: 1,
      nested: { keep: "x" },
      list: [1, null, { keep: true }],
      sparse: [1, null, 3],
      date: "2026-12-13T00:00:00.000Z",
    });
    expect(() => asJson({ value: Number.NaN })).toThrow(/non-finite/u);
    expect(() => asJson({ value: 1n })).toThrow(/bigint/u);
    expect(() => asJson(new Map([["a", 1]]))).toThrow(/non-plain/u);
    expect(() => asJson(undefined)).toThrow(/JSON value/u);
  });

  it("covers the documented env and runtime prefixes", () => {
    const names = [...envTools(ctx, options), ...runtimeTools(ctx)].map((tool) => tool.name);
    expect(names.filter((name) => name.startsWith("env_"))).toHaveLength(19);
    expect(names.filter((name) => name.startsWith("runtime_"))).toHaveLength(21);
    expect(names.filter((name) => name.startsWith("source_"))).toHaveLength(4);
  });
});

describe("env tools against a live service", () => {
  it("activates, watches and unwatches a project marker", async () => {
    const root = mkdtempSync(join(tmpdir(), "dsh-env-tools-project-"));
    writeFileSync(
      join(root, ".dshenv.toml"),
      "[project]\nname = 'tool-demo'\n[env]\nTOOL_FLAG = '1'\n",
    );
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
    const project = envTools(context, options).find((tool) => tool.name === "env_project");
    const activated = (await project!.execute!({ action: "activate", cwd: root }, {} as never)) as {
      active?: { scope: string };
    };
    expect(activated.active?.scope).toBe("project:tool-demo");
    const watched = (await project!.execute!({ action: "watch", cwd: root }, {} as never)) as {
      watching?: boolean;
      reused?: boolean;
    };
    expect(watched).toMatchObject({ watching: true, reused: true });
    expect(await project!.execute!({ action: "unwatch", cwd: root }, {} as never)).toMatchObject({
      watching: false,
      removed: true,
    });
    await core.dispose();
  });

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
    const os: Record<string, string> = {};
    const system = {
      capabilities: () => ({ writes: ["user"] }),
      read: async () => ({ ...os }),
      write: async (_scope: string, changes: { set: Record<string, string>; unset: string[] }) => {
        writes.push(changes);
        for (const [key, value] of Object.entries(changes.set)) os[key] = value;
        for (const key of changes.unset) delete os[key];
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

    const unset = tools.find((tool) => tool.name === "env_unset");
    const removed = (await unset!.execute!(
      { scope: "user", keys: ["FOO"], dryRun: false },
      {} as never,
    )) as { system?: { written: boolean; unset: string[] } };
    expect(removed.system?.written).toBe(true);
    expect(removed.system?.unset).toEqual(["FOO"]);
    expect(writes).toEqual([
      { set: { FOO: "bar" }, unset: [] },
      { set: {}, unset: ["FOO"] },
    ]);
  });

  it("restores plugin state when the system mirror fails", async () => {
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
    const os: Record<string, string> = {};
    let fail = false;
    const system = {
      capabilities: () => ({ writes: ["user"] }),
      read: async () => ({ ...os }),
      write: async (_scope: string, changes: { set: Record<string, string>; unset: string[] }) => {
        if (fail) throw new EnvError("E_PROVIDER_FAILED", "registry write failed");
        for (const [key, value] of Object.entries(changes.set)) os[key] = value;
        for (const key of changes.unset) delete os[key];
      },
    };
    context.provide("envSystem", system);
    const tools = envTools(context, options);
    const set = tools.find((tool) => tool.name === "env_set");
    await set!.execute!({ scope: "user", key: "FOO", value: "old", dryRun: false }, {} as never);

    fail = true;
    await expect(
      set!.execute!({ scope: "user", key: "FOO", value: "new", dryRun: false }, {} as never),
    ).rejects.toThrow(/plugin state was restored/u);
    expect((await core.get("FOO", "user")).value).toBe("old");
    expect(os.FOO).toBe("old");
    const journal = await core.journal({ scope: "user", limit: 5 });
    expect(journal.records[0]).toMatchObject({ op: "rollback", actor: "tool:auto-rollback" });
  });

  it("reports an inconsistent state when the compensation snapshot is missing", async () => {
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
    context.provide("envSystem", {
      capabilities: () => ({ writes: ["user"] }),
      read: async () => ({}),
      write: async () => {
        throw new EnvError("E_PROVIDER_FAILED", "registry write failed");
      },
    });
    core.rollback = async () => {
      throw new Error("snapshot missing");
    };
    const tools = envTools(context, options);
    const set = tools.find((tool) => tool.name === "env_set");
    await expect(
      set!.execute!({ scope: "user", key: "FOO", value: "new", dryRun: false }, {} as never),
    ).rejects.toMatchObject({
      code: "E_STATE_INCONSISTENT",
      message: expect.stringMatching(/could not be restored/u),
    });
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
    const expectedRef = vaultRef("project", "TOKEN");
    expect(Object.values(entry).find((row) => row.key === "TOKEN")?.value).toBe(expectedRef);
    const revealed = (await get!.execute!({ scope: "project", key: "TOKEN", reveal: true }, {
      agent: { id: "test" },
      callId: "call-2",
    } as never)) as { value: string; secret?: boolean };
    expect(revealed.value).toBe("s3cret");
    const refs = (await list!.execute!({ scope: "project" }, {} as never)) as {
      refs: Array<{ configured: boolean }>;
    };
    expect(refs.refs).toEqual([
      expect.objectContaining({
        key: "TOKEN",
        ref: expectedRef,
        configured: true,
        source: "file",
        rotationDue: false,
        ageDays: 0,
      }),
    ]);
    expect(refs.refs[0]).not.toHaveProperty("masked");
  });

  it("writes the machine scope through the system provider when the panel opt-in is active", async () => {
    const context = new Context();
    const core = new EnvService(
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
    await core.setMachineWriteEnabled(true);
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
