import { readFile } from "node:fs/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

import { EnvError } from "dsh-env-core";

import { vaultRef } from "../src/vault.js";

import { cleanupToolsTemporary, setup } from "./env-tools-support.js";

afterEach(cleanupToolsTemporary);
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
});
