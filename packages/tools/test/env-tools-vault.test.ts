import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "dsh-env-core";
import { envTools, parseBundleChanges } from "../src/env-tools.js";

import { cleanupToolsTemporary, options, setup, temporary } from "./env-tools-support.js";

afterEach(cleanupToolsTemporary);
describe("env tool workflows", () => {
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
