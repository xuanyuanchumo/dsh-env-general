import { readFile } from "node:fs/promises";

import { afterEach, describe, expect, it } from "vitest";

import { cleanupToolsTemporary, setup } from "./env-tools-support.js";

afterEach(cleanupToolsTemporary);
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
