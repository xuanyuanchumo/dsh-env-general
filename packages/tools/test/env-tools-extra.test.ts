import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvError, EnvService, MemoryStateStore } from "dsh-env-core";
import { envTools, parseBundleChanges, type EnvToolOptions } from "../src/env-tools.js";
import { vaultRef } from "../src/vault.js";

const temporary: string[] = [];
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

async function setup(overrides: Partial<EnvToolOptions> = {}) {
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
  let failUnset = false;
  let failSet = false;
  let failDescribe = false;
  let failResolve = false;
  ctx.provide("credentials", {
    resolve: async (ref) => {
      if (failResolve) throw new Error("vault resolve failed");
      return secrets.has(String(ref))
        ? { value: secrets.get(String(ref))!, source: "file" }
        : undefined;
    },
    describe: async (ref) => {
      if (failDescribe) throw new Error("vault describe failed");
      return {
        configured: secrets.has(String(ref)),
        source: secrets.has(String(ref)) ? "file" : undefined,
        masked: "***",
      };
    },
    set: async (ref, value) => {
      if (failSet) throw new Error("vault write failed");
      secrets.set(String(ref), value);
    },
    unset: async (ref) => {
      if (failUnset) throw new Error("vault locked");
      secrets.delete(String(ref));
    },
  });
  const tools = envTools(ctx, { ...options, ...overrides });
  return {
    ctx,
    core,
    dataDir,
    secrets,
    setFailUnset: (value: boolean) => {
      failUnset = value;
    },
    setFailSet: (value: boolean) => {
      failSet = value;
    },
    setFailDescribe: (value: boolean) => {
      failDescribe = value;
    },
    setFailResolve: (value: boolean) => {
      failResolve = value;
    },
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

    const bundlePreview = await run("env_bundle", {
      scope: "project",
      dryRun: true,
      changes: [{ key: "C", value: "3" }],
    });
    expect(bundlePreview.planId).toBeTruthy();
    expect(bundlePreview.applied).toBeUndefined();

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
      confirmReveal: true,
    });
    expect(exported.path).toBeTruthy();
    expect(exported.content).toBeUndefined();
    const text = await readFile(String(exported.path), "utf8");
    expect(text).toContain("TOKEN=abc");
    expect(exported.keys).toBe(2);
    const exportAudit = await core.journal({ op: "reveal" });
    expect(exportAudit.records).toHaveLength(1);
    expect(exportAudit.records[0]).toMatchObject({
      op: "reveal",
      scope: "project",
      actor: "tool:env_export",
      keys: ["SAFE", "TOKEN"],
    });
    expect(JSON.stringify(exportAudit.records[0])).not.toContain("abc");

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

  it("restores a previous vault value when a rotation fails to apply", async () => {
    const { run, core, secrets } = await setup();
    const first = await run("env_vault_set", {
      scope: "project",
      key: "TOKEN",
      value: "old",
    });
    const ref = String(first.ref);
    expect(secrets.get(ref)).toBe("old");

    const spy = vi.spyOn(core, "apply").mockRejectedValueOnce(new Error("apply exploded"));
    await expect(
      run("env_vault_set", { scope: "project", key: "TOKEN", value: "new" }),
    ).rejects.toMatchObject({ code: "E_PROVIDER_FAILED" });
    expect(secrets.get(ref)).toBe("old");
    expect((await core.get("TOKEN", "project")).value).toBe(ref);
    spy.mockRestore();
  });

  it("rotates a legacy stored refId in place without leaving an orphan", async () => {
    const { run, core, secrets } = await setup();
    const plan = await core.planSet("project", "TOKEN", "DSH_ENV_PROJECT_TOKEN", {
      kind: "ref",
      actor: "test:seed",
    });
    await core.apply(plan.id, "test:seed");
    secrets.set("DSH_ENV_PROJECT_TOKEN", "old");

    const rotated = await run("env_vault_set", {
      scope: "project",
      key: "TOKEN",
      value: "new",
    });
    expect(rotated.ref).toBe("DSH_ENV_PROJECT_TOKEN");
    expect(rotated.rotated).toBe(true);
    expect(secrets.get("DSH_ENV_PROJECT_TOKEN")).toBe("new");
    expect(secrets.has(vaultRef("project", "TOKEN"))).toBe(false);
    expect((await core.get("TOKEN", "project")).value).toBe("DSH_ENV_PROJECT_TOKEN");
  });

  it("removes staged secrets and keeps plaintext when vault applies fail", async () => {
    const { run, core, secrets } = await setup();
    const spy = vi.spyOn(core, "apply").mockRejectedValueOnce(new Error("apply exploded"));
    await expect(
      run("env_vault_set", { scope: "project", key: "TOKEN", value: "secret" }),
    ).rejects.toMatchObject({ code: "E_PROVIDER_FAILED" });
    expect(secrets.size).toBe(0);
    expect((await run("env_list", { scope: "project" })).entries).toEqual([]);
    spy.mockRestore();

    await run("env_set", { scope: "project", key: "PLAIN", value: "keep-me", dryRun: false });
    const importSpy = vi.spyOn(core, "apply").mockRejectedValueOnce(new Error("apply exploded"));
    await expect(run("env_vault_import", { scope: "project", key: "PLAIN" })).rejects.toMatchObject(
      { code: "E_PROVIDER_FAILED" },
    );
    expect(secrets.size).toBe(0);
    expect((await core.get("PLAIN", "project")).value).toBe("keep-me");
    importSpy.mockRestore();
  });

  it("discards the staged plan when the vault write fails", async () => {
    const { run, core, setFailSet } = await setup();
    setFailSet(true);
    const discard = vi.spyOn(core, "discardPlan");
    await expect(
      run("env_vault_set", { scope: "project", key: "TOKEN", value: "secret" }),
    ).rejects.toMatchObject({ code: "E_PROVIDER_FAILED" });
    expect(discard).toHaveBeenCalledTimes(1);
    expect((await run("env_list", { scope: "project" })).entries).toEqual([]);

    discard.mockRejectedValueOnce(new Error("state store unavailable"));
    await expect(
      run("env_vault_set", { scope: "project", key: "TOKEN", value: "secret" }),
    ).rejects.toMatchObject({
      code: "E_STATE_INCONSISTENT",
      message: expect.stringContaining("could not be discarded"),
    });
  });

  it("keeps a staged secret when the committed state still references it", async () => {
    const { run, core, secrets } = await setup();
    const apply = core.apply.bind(core);
    vi.spyOn(core, "apply").mockImplementationOnce(async (planId: string, actor?: string) => {
      await apply(planId, actor);
      throw new Error("post-commit failure");
    });
    await expect(
      run("env_vault_set", { scope: "project", key: "TOKEN", value: "secret" }),
    ).rejects.toMatchObject({
      code: "E_PROVIDER_FAILED",
      message: expect.stringContaining("reference remains configured"),
    });
    expect(secrets.size).toBe(1);
    expect((await core.get("TOKEN", "project")).kind).toBe("ref");
  });

  it("reports both the apply and vault cleanup failures", async () => {
    const { run, core, secrets, setFailUnset } = await setup();
    setFailUnset(true);
    const spy = vi.spyOn(core, "apply").mockRejectedValueOnce(new Error("apply exploded"));
    await expect(
      run("env_vault_set", { scope: "project", key: "TOKEN", value: "secret" }),
    ).rejects.toMatchObject({
      code: "E_PROVIDER_FAILED",
      message: expect.stringContaining("could not be removed"),
    });
    expect(secrets.size).toBe(1);
    spy.mockRestore();
    setFailUnset(false);
  });

  it("reports a previous-value restore failure and keeps the new secret", async () => {
    const { run, core, secrets, setFailSet } = await setup();
    const ref = vaultRef("project", "TOKEN");
    secrets.set(ref, "stale");
    const spy = vi.spyOn(core, "apply").mockImplementationOnce(async () => {
      setFailSet(true);
      throw new Error("apply exploded");
    });
    await expect(
      run("env_vault_set", { scope: "project", key: "TOKEN", value: "new" }),
    ).rejects.toMatchObject({
      code: "E_PROVIDER_FAILED",
      message: expect.stringContaining("previous vault value could not be restored"),
    });
    expect(secrets.get(ref)).toBe("new");
    spy.mockRestore();
  });

  it("keeps the current reference when a previous-value restore fails", async () => {
    const { run, core, secrets, setFailSet } = await setup();
    const first = await run("env_vault_set", {
      scope: "project",
      key: "TOKEN",
      value: "old",
    });
    const ref = String(first.ref);
    const spy = vi.spyOn(core, "apply").mockImplementationOnce(async () => {
      setFailSet(true);
      throw new Error("apply exploded");
    });
    await expect(
      run("env_vault_set", { scope: "project", key: "TOKEN", value: "new" }),
    ).rejects.toMatchObject({
      code: "E_PROVIDER_FAILED",
      message: expect.stringContaining("reference remains configured"),
    });
    expect(secrets.get(ref)).toBe("new");
    expect((await core.get("TOKEN", "project")).value).toBe(ref);
    spy.mockRestore();
    setFailSet(false);
  });

  it("keeps a secret when the reference state cannot be read", async () => {
    const { run, core, secrets } = await setup();
    vi.spyOn(core, "rawEntries")
      .mockRejectedValueOnce(new Error("state unavailable"))
      .mockRejectedValueOnce(new Error("state unavailable"));
    const spy = vi.spyOn(core, "apply").mockRejectedValueOnce(new Error("apply exploded"));
    await expect(
      run("env_vault_set", { scope: "project", key: "TOKEN", value: "secret" }),
    ).rejects.toMatchObject({
      code: "E_PROVIDER_FAILED",
      message: expect.stringContaining("current reference state is uncertain"),
    });
    expect(secrets.size).toBe(1);
    spy.mockRestore();
  });

  it("tolerates a failed previous-value lookup and preserves the apply error code", async () => {
    const { run, core, secrets, setFailResolve } = await setup();
    setFailResolve(true);
    const first = await run("env_vault_set", {
      scope: "project",
      key: "TOKEN",
      value: "secret",
    });
    expect(first.ref).toBeTruthy();
    expect(secrets.size).toBe(1);

    const spy = vi
      .spyOn(core, "apply")
      .mockRejectedValueOnce(new EnvError("E_STATE_INCONSISTENT", "core unavailable"));
    await expect(
      run("env_vault_set", { scope: "project", key: "NEXT", value: "other" }),
    ).rejects.toMatchObject({ code: "E_STATE_INCONSISTENT" });
    spy.mockRestore();
    setFailResolve(false);
  });

  it("marks refs unconfigured when the vault refuses to describe them", async () => {
    const { run, setFailDescribe } = await setup();
    const stored = await run("env_vault_set", {
      scope: "project",
      key: "TOKEN",
      value: "secret",
    });
    setFailDescribe(true);
    const list = await run("env_vault_list", { scope: "project", reveal: true });
    expect(list.refs).toEqual([
      expect.objectContaining({ key: "TOKEN", ref: stored.ref, configured: false }),
    ]);
    setFailDescribe(false);
  });

  it("mirrors the restored values when rolling back a user-scope snapshot", async () => {
    const { ctx, run } = await setup();
    const os: Record<string, string> = {};
    const writes: Array<{ set: Record<string, string>; unset: string[] }> = [];
    ctx.provide("envSystem", {
      capabilities: () => ({ writes: ["user"] }),
      read: async () => ({ ...os }),
      write: async (_scope: string, changes: { set: Record<string, string>; unset: string[] }) => {
        writes.push(changes);
        for (const [key, value] of Object.entries(changes.set)) os[key] = value;
        for (const key of changes.unset) delete os[key];
      },
    });
    await run("env_set", { scope: "user", key: "FOO", value: "one", dryRun: false });
    await run("env_set", { scope: "user", key: "FOO", value: "two", dryRun: false });
    const list = await run("env_rollback", { scope: "user" });
    const snapshots = list.snapshots as Array<{ ref: string; keys: number }>;
    const restored = await run("env_rollback", { snapshotRef: snapshots[0]!.ref });
    expect(restored.system).toMatchObject({ written: true, set: ["FOO"] });
    expect(os.FOO).toBe("one");
    expect(writes.length).toBe(3);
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
    await expect(run("env_project", { action: "remove" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    const removed = await run("env_project", { action: "remove", name: "demo", force: true });
    expect(removed).toMatchObject({ removed: true, scope: "project:demo" });
    expect((await run("env_project", { action: "list" })).projects).toEqual([]);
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

    const preview = await run("env_project", { action: "preview", cwd: dataDir });
    expect(preview).toMatchObject({
      found: true,
      scope: "project:file-demo",
      bound: false,
      active: false,
    });
    expect(preview.set).toEqual([{ key: "FILE_ONLY", value: "yes", action: "add" }]);
    expect((await run("env_project", { action: "current" })).active).toBeUndefined();

    const activated = await run("env_project", { action: "activate", cwd: dataDir });
    expect(activated.project).toMatchObject({ id: "project:file-demo", origin: dataDir });
    expect(activated.applied).toMatchObject({ applied: 1 });
    expect((await core.resolve("project:file-demo")).values.FILE_ONLY?.value).toBe("yes");

    const current = await run("env_project", { action: "current" });
    expect(current.active).toMatchObject({
      scope: "project:file-demo",
      file: join(dataDir, ".dshenv.toml"),
    });

    const deactivated = await run("env_project", { action: "deactivate" });
    expect(deactivated).toMatchObject({ removed: true, current: {} });
    expect((await core.resolve("project:file-demo")).values.FILE_ONLY?.value).toBe("yes");
  });

  it("moves plaintext into the vault, lists it and removes both records", async () => {
    const { run, secrets } = await setup();
    await run("env_set", { scope: "project", key: "TOKEN", value: "plain", dryRun: false });
    await expect(run("env_vault_remove", { scope: "project", key: "TOKEN" })).rejects.toMatchObject(
      { code: "E_VALUE_INVALID" },
    );
    const imported = await run("env_vault_import", { scope: "project", key: "TOKEN" });
    expect(imported.changed).toBe(true);
    expect(secrets.get(String(imported.ref))).toBe("plain");

    const again = await run("env_vault_import", { scope: "project", key: "TOKEN" });
    expect(again.changed).toBe(false);

    const list = await run("env_vault_list", { scope: "project", reveal: true });
    expect(list.refs).toEqual([
      expect.objectContaining({
        key: "TOKEN",
        configured: true,
        masked: "***",
        rotationDue: false,
        ageDays: 0,
      }),
    ]);
    expect(list).toMatchObject({ rotationDue: 0, maxAgeDays: 90 });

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

  it("keeps the variable removed when vault cleanup fails", async () => {
    const { run, setFailUnset, secrets } = await setup();
    await run("env_set", { scope: "project", key: "TOKEN", value: "plain", dryRun: false });
    const imported = await run("env_vault_import", { scope: "project", key: "TOKEN" });
    setFailUnset(true);
    const removed = await run("env_vault_remove", { scope: "project", key: "TOKEN" });
    expect(removed.removed).toBe(imported.ref);
    expect(removed.warning).toMatch(/vault cleanup failed/u);
    await expect(run("env_get", { scope: "project", key: "TOKEN" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    expect(secrets.size).toBe(1);
    setFailUnset(false);
  });

  it("refuses vault writes without a host credential provider", async () => {
    const ctx = new Context();
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-tools-nocred-"));
    temporary.push(dataDir);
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
    const tools = envTools(ctx, options);
    const tool = tools.find((row) => row.name === "env_vault_set");
    await expect(
      tool!.execute!({ scope: "project", key: "TOKEN", value: "x" }, {} as never),
    ).rejects.toMatchObject({ code: "E_SECRET_UNAVAILABLE" });

    await core.apply((await core.planSet("project", "REF", "ref-1", { kind: "ref" })).id);
    const remover = tools.find((row) => row.name === "env_vault_remove");
    await expect(
      remover!.execute!({ scope: "project", key: "REF" }, {} as never),
    ).rejects.toMatchObject({ code: "E_SECRET_UNAVAILABLE" });
    expect((await core.get("REF", "project")).value).toBe("ref-1");
  });

  it("masks reveal unless approval or explicit confirmation succeeds", async () => {
    const { run, core } = await setup();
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
    expect(denied).toMatchObject({
      scope: "project",
      key: "TOKEN",
      kind: "secret",
      masked: true,
    });
    expect(denied.value).toBeUndefined();
    expect(denied.sources).toEqual(["project"]);
    expect(denied.layers).toEqual(
      expect.arrayContaining([expect.objectContaining({ scope: "project" })]),
    );
    // A denied reveal disclosed nothing, so it must not leave an audit row.
    expect((await core.journal({ op: "reveal" })).records).toHaveLength(0);

    const confirmed = await run("env_get", {
      scope: "project",
      key: "TOKEN",
      reveal: true,
      confirmReveal: true,
    });
    expect(confirmed.value).toBe("secret");
    const audited = await core.journal({ op: "reveal" });
    expect(audited.records).toHaveLength(1);
    expect(audited.records[0]).toMatchObject({
      op: "reveal",
      scope: "project",
      actor: "tool:env_get",
      keys: ["TOKEN"],
    });
    expect(JSON.stringify(audited.records[0])).not.toContain("secret");

    const listed = await run("env_list", { scope: "project", reveal: true });
    expect((listed.entries as Array<{ value: string }>)[0]?.value).toBe("****");
    expect((await core.journal({ op: "reveal" })).records).toHaveLength(1);

    const listedClear = await run("env_list", {
      scope: "project",
      reveal: true,
      confirmReveal: true,
    });
    expect((listedClear.entries as Array<{ value: string }>)[0]?.value).toBe("secret");
    const listAudit = await core.journal({ op: "reveal" });
    expect(listAudit.records).toHaveLength(2);
    expect(listAudit.records[0]).toMatchObject({ actor: "tool:env_list", keys: ["TOKEN"] });
  });
});

describe("env tool export and audit branches", () => {
  it("lists and restores snapshots through env_rollback", async () => {
    const { run } = await setup();
    await run("env_set", { scope: "project", key: "FOO", value: "one", dryRun: false });
    await run("env_set", { scope: "project", key: "FOO", value: "two", dryRun: false });
    const list = await run("env_rollback", { scope: "project" });
    const snapshots = list.snapshots as Array<{ ref: string; keys: number }>;
    expect(snapshots.length).toBeGreaterThan(0);
    const ref = snapshots.find((row) => row.keys === 1)!.ref;
    const restored = await run("env_rollback", { snapshotRef: ref });
    expect(restored.revision).toBeGreaterThan(0);
  });

  it("stages a diagnosis repair only when a scope is given", async () => {
    const { run } = await setup();
    const path = process.platform === "win32" ? "C:\\a;C:\\a;C:\\b" : "/a:/a:/b";
    await run("env_set", { scope: "user", key: "PATH", value: path, kind: "path", dryRun: false });
    const all = await run("env_diagnose", {});
    expect(all.plan).toBeUndefined();
    const fixed = await run("env_diagnose", { scope: "user", fix: true });
    expect(fixed.plan).toBeDefined();
    expect((fixed.plan as { actions: string[] }).actions.length).toBeGreaterThan(0);
  });

  it("reports the host capability contract next to diagnostics", async () => {
    const { run } = await setup();
    const result = await run("env_diagnose", { scope: "user", runtime: false });
    const host = result.host as {
      tier: string;
      capabilities: Array<{ id: string; ok: boolean; required: boolean }>;
      missing: string[];
      degraded: string[];
      notes: string[];
    };
    expect(host.tier).toBe("unverified");
    expect(host.capabilities.find((row) => row.id === "cordis")?.ok).toBe(true);
    expect(host.capabilities.find((row) => row.id === "cordis")?.required).toBe(true);
    // A bare Cordis context has no storage/settings provider, so the probe
    // must list them as degraded rather than fail the tool call.
    expect(host.degraded).toEqual(expect.arrayContaining(["storage", "settings"]));
    expect(host.missing).toEqual([]);
    expect(host.notes.length).toBeGreaterThan(0);
    // The payload must stay lossless-JSON safe: every own value is defined.
    expect(Object.values(result).some((value) => value === undefined)).toBe(false);
  });

  it("adds runtime PATH conflicts to diagnostics and respects runtime=false", async () => {
    const { ctx, run } = await setup();
    ctx.provide("envRuntime", {
      pathProbe: async () => ({
        conflicts: [
          {
            runtimeId: "node",
            code: "C_ver",
            segments: [0, 2],
            versions: ["18.20.0", "20.11.0"],
            message: "node resolves to two versions",
            autoFixable: true,
          },
        ],
        warnings: [],
      }),
    } as never);
    const withRuntime = await run("env_diagnose", { scope: "user" });
    expect(withRuntime.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "C_ver", key: "PATH", scope: "user" }),
      ]),
    );
    expect(withRuntime.runtime).toMatchObject({
      conflicts: [expect.objectContaining({ runtimeId: "node" })],
    });
    const localOnly = await run("env_diagnose", { scope: "user", runtime: false });
    expect(localOnly.diagnostics.some((row: { code: string }) => row.code === "C_ver")).toBe(false);
    expect(localOnly.runtime).toBeUndefined();
  });

  it("does not stage a repair plan without a scope", async () => {
    const { run } = await setup();
    const result = await run("env_diagnose", { fix: true });
    expect(result.plan).toBeUndefined();
  });

  it("marks non-auto-fixable runtime conflicts for manual review", async () => {
    const { ctx, run } = await setup();
    ctx.provide("envRuntime", {
      pathProbe: async () => ({
        conflicts: [
          {
            runtimeId: "python",
            code: "C_ver",
            segments: [1, 3],
            versions: ["3.11.0", "3.12.0"],
            message: "python resolves to two versions",
            autoFixable: false,
          },
        ],
        warnings: [],
      }),
    } as never);
    const manual = await run("env_diagnose", { scope: "project" });
    expect(manual.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "C_ver",
          fix: expect.stringContaining("review the python segments"),
        }),
      ]),
    );
  });

  it("degrades to a warning when the runtime probe fails", async () => {
    const { ctx, run } = await setup();
    ctx.provide("envRuntime", {
      pathProbe: async () => {
        throw new Error("probe unavailable");
      },
    } as never);
    const degraded = await run("env_diagnose", { scope: "user" });
    expect(degraded.runtime).toEqual({ conflicts: [], warnings: ["probe unavailable"] });
  });

  it("exports dotenv, yaml and clear-text secrets with vault fallbacks", async () => {
    const { run, core, dataDir } = await setup();
    await run("env_set", { scope: "project", key: "PLAIN", value: "1", dryRun: false });
    await run("env_set", {
      scope: "project",
      key: "TOKEN",
      value: "s",
      secret: true,
      dryRun: false,
    });
    const dotenv = await run("env_export", {
      scope: "project",
      format: "dotenv",
      inline: true,
    });
    expect(dotenv.content).toContain("PLAIN=1");
    const yaml = await run("env_export", {
      scope: "project",
      format: "yaml",
      includeSecrets: true,
      confirmReveal: true,
      inline: true,
    });
    expect(yaml.content).toContain('TOKEN: "s"');
    const fileOnly = await run("env_export", {
      scope: "project",
      format: "dotenv",
      includeSecrets: true,
      confirmReveal: true,
    });
    expect(fileOnly.path).toBeTruthy();
    expect(fileOnly.content).toBeUndefined();
    await expect(run("env_export", { scope: "project", format: "toml" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });

    const refPlan = await run("env_vault_set", { scope: "project", key: "REF", value: "vaulted" });
    if (refPlan.planId) await run("env_apply", { planId: refPlan.planId });
    const withRef = await run("env_export", {
      scope: "project",
      format: "dotenv",
      includeSecrets: true,
      confirmReveal: true,
      inline: true,
    });
    expect(withRef.content).toContain("REF=vaulted");
    await run("env_vault_remove", { scope: "project", key: "REF" });
    await core.apply(
      (await core.planSet("project", "BOGUS", "DSH_ENV_PROJECT_BOGUS", { kind: "ref" })).id,
    );
    const missing = await run("env_export", {
      scope: "project",
      format: "dotenv",
      includeSecrets: true,
      confirmReveal: true,
      inline: true,
    });
    expect(missing.warnings).toEqual(expect.arrayContaining([expect.stringContaining("BOGUS")]));
    expect(missing.content).toContain("@DSH_ENV_PROJECT_BOGUS");
    expect(dataDir).toBeTruthy();
  });

  it("exports the complete audit trail even when a page limit is set", async () => {
    const { run } = await setup();
    for (const key of ["FOO", "BAR", "BAZ"]) {
      await run("env_set", { scope: "project", key, value: "1", dryRun: false });
    }
    const csv = await run("env_journal", { scope: "project", format: "csv", limit: 5 });
    expect(csv.format).toBe("csv");
    expect(typeof csv.csv).toBe("string");
    const page = await run("env_journal", { scope: "project", limit: 1 });
    expect(page.records).toHaveLength(1);
    expect(page.total).toBe(3);
    expect(page.offset).toBe(0);
    const older = await run("env_journal", { scope: "project", limit: 1, offset: 1 });
    expect(older.records[0]?.seq).toBe(2);
    const exported = await run("env_journal", { format: "json", export: true, limit: 1 });
    expect(exported.path).toMatch(/audit-/u);
    expect(exported.records).toHaveLength(3);
    const file = JSON.parse(await readFile(exported.path as string, "utf8")) as {
      records: unknown[];
    };
    expect(file.records).toHaveLength(3);
  });
});

describe("env tool edge branches", () => {
  it("masks unrevealed refs with empty or unconfigured addresses", async () => {
    const { run, core } = await setup();
    await core.apply((await core.planSet("project", "EMPTY_REF", "", { kind: "ref" })).id);
    await core.apply(
      (await core.planSet("project", "MISSING_REF", "DSH_ENV_PROJECT_MISSING", { kind: "ref" })).id,
    );
    const empty = await run("env_get", {
      scope: "project",
      key: "EMPTY_REF",
      reveal: true,
      confirmReveal: true,
    });
    expect(empty).toMatchObject({ masked: true, secret: true });
    const missing = await run("env_get", {
      scope: "project",
      key: "MISSING_REF",
      reveal: true,
      confirmReveal: true,
    });
    expect(missing).toMatchObject({ masked: true, secret: true, ref: "DSH_ENV_PROJECT_MISSING" });
    expect(missing.warning).toContain("not configured");
  });

  it("unstages and lists clean scope repairs", async () => {
    const { run } = await setup();
    await run("env_set", { scope: "project", key: "A", value: "1" });
    const unset = await run("env_unset", { scope: "project", keys: ["A"] });
    expect(unset.planId).toBeTruthy();
    const rollback = await run("env_rollback", {});
    expect(Array.isArray(rollback.snapshots)).toBe(true);
    const clean = await run("env_diagnose", { scope: "profile", fix: true });
    expect(clean.plan).toEqual({ actions: [] });
  });

  it("writes csv audits and yaml exports to disk with default formats", async () => {
    const { run } = await setup();
    await run("env_set", { scope: "project", key: "FOO", value: "1", dryRun: false });
    const csv = await run("env_journal", { format: "csv", export: true, limit: 3 });
    expect(csv.path).toMatch(/\.csv$/u);
    const yaml = await run("env_export", { scope: "project", format: "yaml" });
    expect(yaml.path).toMatch(/\.yaml$/u);
    const json = await run("env_export", { scope: "project" });
    expect(json.format).toBe("json");
    expect(json.path).toMatch(/\.json$/u);
  });
});

describe("input contract boundaries", () => {
  it("keeps clear-text export masked until reveal is approved", async () => {
    const { run } = await setup();
    await run("env_set", {
      scope: "project",
      key: "TOKEN",
      value: "s3cret",
      secret: true,
      dryRun: false,
    });
    const denied = await run("env_export", {
      scope: "project",
      format: "dotenv",
      includeSecrets: true,
      inline: true,
    });
    expect(denied).toMatchObject({ approved: false, redacted: true });
    expect(denied.content).toContain("TOKEN=");
    expect(denied.content).not.toContain("s3cret");
    expect(denied.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining("not approved")]),
    );
    const approved = await run("env_export", {
      scope: "project",
      format: "dotenv",
      includeSecrets: true,
      confirmReveal: true,
      inline: true,
    });
    expect(approved).toMatchObject({ approved: true, redacted: false });
    expect(approved.content).toContain("TOKEN=s3cret");
  });

  it("uses defaultScope for omitted read scopes and honors confirmReveal on env_list", async () => {
    const { run } = await setup({ defaultScope: "user" });
    await run("env_set", {
      scope: "user",
      key: "TOKEN",
      value: "s3cret",
      secret: true,
      dryRun: false,
    });
    const masked = await run("env_list", {});
    expect(masked.scope).toBe("user");
    expect(masked.entries).toEqual([
      expect.objectContaining({ key: "TOKEN", masked: true, value: "****" }),
    ]);
    const revealed = await run("env_list", { reveal: true, confirmReveal: true });
    expect(revealed.entries).toEqual([
      expect.objectContaining({ key: "TOKEN", masked: false, value: "s3cret" }),
    ]);
    const got = await run("env_get", { key: "TOKEN" });
    expect(got).toMatchObject({ key: "TOKEN", scope: "user", masked: true });
    const diff = await run("env_diff", { patch: { TOKEN: "next" } });
    expect(diff).toMatchObject({ scope: "user", changed: 1 });
  });

  it("rejects empty bundles and unknown entry fields at the write boundary", async () => {
    const { run, core } = await setup();
    await expect(run("env_bundle", { scope: "project", changes: [] })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(
      run("env_bundle", {
        scope: "project",
        changes: [{ key: "FOO", value: "1", kind: "bogus" }],
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      run("env_bundle", {
        scope: "project",
        changes: [{ key: "FOO", value: "1", strategy: "bogus" }],
      }),
    ).rejects.toMatchObject({ code: "E_STRATEGY_INVALID" });
    // The rejected rows never reached state, so reads stay healthy.
    expect(await core.list("project")).toMatchObject({ total: 0 });
  });

  it("rejects unknown env_os actions instead of treating them as a read", async () => {
    const { run } = await setup();
    await expect(run("env_os", { action: "write" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
  });

  it("validates env_bundle row shapes before touching core state", async () => {
    const { run, core } = await setup();
    for (const changes of [
      [null],
      ["row"],
      [{}],
      [{ key: 1, value: "x" }],
      [{ key: "FOO", value: 1 }],
      [{ key: "FOO", value: { nested: true } }],
    ]) {
      await expect(run("env_bundle", { scope: "project", changes })).rejects.toMatchObject({
        code: "INVALID_ARGS",
      });
    }
    const masked = await run("env_bundle", {
      scope: "project",
      changes: [{ key: "HIDDEN", strategy: "mask", kind: "string" }],
    });
    expect(masked.planId).toBeTruthy();
    expect(await core.list("project")).toMatchObject({ total: 0 });
  });

  it("parseBundleChanges guards direct callers without the tool schema layer", () => {
    for (const changes of [
      undefined,
      null,
      [],
      [null],
      ["row"],
      [["row"]],
      [{}],
      [{ key: 1, value: "x" }],
      [{ key: "FOO", value: 1 }],
      [{ key: "FOO", value: null }],
    ]) {
      expect(() => parseBundleChanges(changes)).toThrow(
        /changes|must be a string|value must be a string/,
      );
    }
    expect(parseBundleChanges([{ key: "FOO" }])).toEqual([{ key: "FOO" }]);
    expect(parseBundleChanges([{ key: "FOO", value: "bar", strategy: "mask" }])).toEqual([
      { key: "FOO", value: "bar", strategy: "mask" },
    ]);
  });
});
