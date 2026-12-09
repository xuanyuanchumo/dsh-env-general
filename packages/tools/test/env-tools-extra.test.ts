import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "dsh-env-core";
import { envTools, type EnvToolOptions } from "../src/env-tools.js";

const temporary: string[] = [];
const options: EnvToolOptions = {
  dryRunByDefault: true,
  revealRequiresApproval: true,
  defaultScope: "project",
  syncUserScope: true,
  allowSystemWrite: false,
};

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function setup() {
  const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-tools-"));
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
  const secrets = new Map<string, string>();
  ctx.provide("credentials", {
    resolve: async (ref) =>
      secrets.has(String(ref)) ? { value: secrets.get(String(ref))!, source: "file" } : undefined,
    describe: async (ref) => ({
      configured: secrets.has(String(ref)),
      source: secrets.has(String(ref)) ? "file" : undefined,
      masked: "***",
    }),
    set: async (ref, value) => {
      secrets.set(String(ref), value);
    },
    unset: async (ref) => {
      secrets.delete(String(ref));
    },
  });
  const tools = envTools(ctx, options);
  return {
    ctx,
    core,
    dataDir,
    secrets,
    run: async (name: string, args: Record<string, unknown>) => {
      const found = tools.find((tool) => tool.name === name);
      if (!found?.execute) throw new Error(`missing ${name}`);
      return (await found.execute(args, {
        agent: { id: "test" },
        callId: `call-${name}`,
      } as never)) as Record<string, unknown>;
    },
  };
}

describe("env tool workflows", () => {
  it("stages and applies set/unset/bundle, then previews a diff", async () => {
    const { run } = await setup();
    const staged = await run("env_set", { scope: "project", key: "FOO", value: "bar" });
    expect(staged.planId).toBeTruthy();
    expect(staged.diff).toEqual([expect.objectContaining({ key: "FOO", action: "add" })]);

    const applied = await run("env_apply", { planId: staged.planId });
    expect(applied.applied).toBe(1);

    const bundle = await run("env_bundle", {
      scope: "project",
      dryRun: false,
      changes: [
        { key: "A", value: "1" },
        { key: "B", value: "2", strategy: "mask" },
      ],
    });
    expect(bundle.applied).toBe(2);

    const diff = await run("env_diff", {
      scope: "project",
      patch: { FOO: "next", A: null },
    });
    expect(diff.changed).toBe(2);

    const removed = await run("env_unset", {
      scope: "project",
      keys: ["FOO"],
      dryRun: false,
    });
    expect(removed.diff).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: "FOO", action: "remove" })]),
    );
    const after = await run("env_list", { scope: "project" });
    expect((after.entries as Array<{ key: string }>).some((row) => row.key === "FOO")).toBe(false);
  });

  it("imports directly, exports to disk and writes CSV audit files", async () => {
    const { run, dataDir, core } = await setup();
    const imported = await run("env_import", {
      scope: "project",
      content: "TOKEN=abc\nSAFE='a b'\n",
      secret: true,
      dryRun: false,
    });
    expect(imported.applied).toBe(2);

    const exported = await run("env_export", {
      scope: "project",
      format: "dotenv",
      includeSecrets: true,
    });
    expect(exported.path).toBeTruthy();
    const text = await readFile(String(exported.path), "utf8");
    expect(text).toContain("TOKEN=abc");
    expect(exported.keys).toBe(2);

    await expect(run("env_export", { scope: "project", format: "toml" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });

    const csv = await run("env_journal", {
      scope: "project",
      format: "csv",
      export: true,
      limit: 20,
    });
    expect(csv.path).toBeTruthy();
    const auditText = await readFile(String(csv.path), "utf8");
    expect(auditText).toContain("seq,ts,op,scope");
    expect(auditText).toContain("apply,project");
    expect(core.config.dataDir).toBe(dataDir);
  });

  it("binds a project and resolves its nested glob", async () => {
    const { run, dataDir } = await setup();
    const bound = await run("env_project", {
      action: "bind",
      name: "demo",
      origin: dataDir,
      globs: ["packages/**"],
    });
    expect(bound.project).toMatchObject({ id: "project:demo", origin: dataDir });

    const listed = await run("env_project", { action: "list" });
    expect((listed.projects as unknown[]).length).toBe(1);

    const matched = await run("env_project", {
      action: "match",
      cwd: join(dataDir, "packages", "web"),
    });
    expect(matched.scope).toBe("project:demo");

    await expect(run("env_project", { action: "bind", name: "x" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(run("env_project", { action: "match" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(run("env_project", { action: "wat" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
  });

  it("discovers and activates a .dshenv.toml through the project tool", async () => {
    const { core, dataDir, run } = await setup();
    await writeFile(
      join(dataDir, ".dshenv.toml"),
      [
        "[project]",
        'name = "file-demo"',
        'globs = ["packages/**"]',
        "[env]",
        'FILE_ONLY = "yes"',
      ].join("\n"),
    );
    const discovered = await run("env_project", { action: "discover", cwd: dataDir });
    expect(discovered.file).toMatchObject({
      root: dataDir,
      name: "file-demo",
      globs: ["packages/**"],
      env: { FILE_ONLY: "yes" },
    });

    const activated = await run("env_project", { action: "activate", cwd: dataDir });
    expect(activated.project).toMatchObject({ id: "project:file-demo", origin: dataDir });
    expect(activated.applied).toMatchObject({ applied: 1 });
    expect((await core.resolve("project:file-demo")).values.FILE_ONLY?.value).toBe("yes");

    const current = await run("env_project", { action: "current" });
    expect(current.active).toMatchObject({
      scope: "project:file-demo",
      file: join(dataDir, ".dshenv.toml"),
    });
  });

  it("moves plaintext into the vault, lists it and removes both records", async () => {
    const { run, secrets } = await setup();
    await run("env_set", { scope: "project", key: "TOKEN", value: "plain", dryRun: false });
    const imported = await run("env_vault_import", { scope: "project", key: "TOKEN" });
    expect(imported.changed).toBe(true);
    expect(secrets.get(String(imported.ref))).toBe("plain");

    const again = await run("env_vault_import", { scope: "project", key: "TOKEN" });
    expect(again.changed).toBe(false);

    const list = await run("env_vault_list", { scope: "project", reveal: true });
    expect(list.refs).toEqual([
      expect.objectContaining({ key: "TOKEN", configured: true, masked: "***" }),
    ]);

    const removed = await run("env_vault_remove", { scope: "project", key: "TOKEN" });
    expect(removed.removed).toBe(imported.ref);
    expect(secrets.size).toBe(0);

    await expect(run("env_vault_remove", { scope: "project", key: "TOKEN" })).rejects.toMatchObject(
      {
        code: "E_VALUE_INVALID",
      },
    );
    await expect(
      run("env_vault_remove", { scope: "project", key: "MISSING" }),
    ).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
  });

  it("refuses vault writes without a host credential provider", async () => {
    const ctx = new Context();
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-tools-nocred-"));
    temporary.push(dataDir);
    new EnvService(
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
    const tool = envTools(ctx, options).find((row) => row.name === "env_vault_set");
    await expect(
      tool!.execute!({ scope: "project", key: "TOKEN", value: "x" }, {} as never),
    ).rejects.toMatchObject({ code: "E_SECRET_UNAVAILABLE" });
  });

  it("masks reveal unless approval or explicit confirmation succeeds", async () => {
    const { run } = await setup();
    await run("env_set", {
      scope: "project",
      key: "TOKEN",
      value: "secret",
      secret: true,
      dryRun: false,
    });

    const masked = await run("env_get", { scope: "project", key: "TOKEN" });
    expect(masked.masked).toBe(true);
    expect(masked.value).toBeUndefined();

    const denied = await run("env_get", { scope: "project", key: "TOKEN", reveal: true });
    expect(denied.masked).toBe(true);
    expect(denied.value).toBeUndefined();

    const confirmed = await run("env_get", {
      scope: "project",
      key: "TOKEN",
      reveal: true,
      confirmReveal: true,
    });
    expect(confirmed.value).toBe("secret");

    const listed = await run("env_list", { scope: "project", reveal: true });
    expect((listed.entries as Array<{ value: string }>)[0]?.value).toBe("****");
  });
});
