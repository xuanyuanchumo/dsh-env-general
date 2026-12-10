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
  let failUnset = false;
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
      if (failUnset) throw new Error("vault locked");
      secrets.delete(String(ref));
    },
  });
  const tools = envTools(ctx, options);
  return {
    ctx,
    core,
    dataDir,
    secrets,
    setFailUnset: (value: boolean) => {
      failUnset = value;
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
    const dotenv = await run("env_export", { scope: "project", format: "dotenv" });
    expect(dotenv.content).toContain("PLAIN=1");
    const yaml = await run("env_export", {
      scope: "project",
      format: "yaml",
      includeSecrets: true,
    });
    expect(yaml.content).toContain('TOKEN: "s"');
    await expect(run("env_export", { scope: "project", format: "toml" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });

    const refPlan = await run("env_vault_set", { scope: "project", key: "REF", value: "vaulted" });
    if (refPlan.planId) await run("env_apply", { planId: refPlan.planId });
    const withRef = await run("env_export", {
      scope: "project",
      format: "dotenv",
      includeSecrets: true,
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
      inline: true,
    });
    expect(missing.warnings).toEqual(expect.arrayContaining([expect.stringContaining("BOGUS")]));
    expect(missing.content).toContain("@DSH_ENV_PROJECT_BOGUS");
    expect(dataDir).toBeTruthy();
  });

  it("exports the audit trail as csv and writes it to disk", async () => {
    const { run } = await setup();
    await run("env_set", { scope: "project", key: "FOO", value: "1", dryRun: false });
    const csv = await run("env_journal", { scope: "project", format: "csv", limit: 5 });
    expect(csv.format).toBe("csv");
    expect(typeof csv.csv).toBe("string");
    const exported = await run("env_journal", { format: "json", export: true, limit: 5 });
    expect(exported.path).toMatch(/audit-/u);
    const file = await readFile(exported.path as string, "utf8");
    expect(file).toContain('"records"');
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
