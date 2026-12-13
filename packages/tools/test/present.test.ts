import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { envTools } from "../src/env-tools.js";
import { presentEnvCall, presentRuntimeCall } from "../src/present.js";
import { runtimeTools } from "../src/runtime-tools.js";

describe("tool call cards", () => {
  it("names the env action and scope without echoing values", () => {
    const set = presentEnvCall("env_set", {
      scope: "project",
      key: "TOKEN",
      value: "s3cret",
      secret: true,
    });
    expect(set).toMatchObject({
      card: "generic",
      kind: "edit",
      title: "Set TOKEN in project",
      rawInput: { scope: "project", strategy: "replace", secret: true },
    });
    expect(JSON.stringify(set)).not.toContain("s3cret");
    expect(presentEnvCall("env_unset", { scope: "user", keys: ["A", "B"] })).toMatchObject({
      kind: "delete",
      title: "Remove 2 variable(s) from user",
    });
    expect(presentEnvCall("env_unset", { scope: "user" })?.rawInput).toEqual({ keys: [] });
    expect(
      presentEnvCall("env_bundle", { scope: "project", changes: [{ key: "A" }] }),
    ).toMatchObject({ title: "Apply 1 change(s) to project" });
  });

  it("describes apply, rollback and export calls", () => {
    expect(presentEnvCall("env_apply", { planId: "0123456789abcdef" })).toMatchObject({
      title: "Apply plan 01234567…",
    });
    expect(presentEnvCall("env_rollback", {})).toMatchObject({
      kind: "read",
      title: "List environment snapshots",
    });
    expect(presentEnvCall("env_rollback", { snapshotRef: "snap-1" })).toMatchObject({
      kind: "move",
      title: "Roll back to snapshot snap-1",
    });
    expect(
      presentEnvCall("env_export", { scope: "project", format: "yaml", includeSecrets: true }),
    ).toMatchObject({ title: "Export project as yaml with secrets" });
    expect(presentEnvCall("env_export", { scope: "project" })).toMatchObject({
      title: "Export project as json",
    });
  });

  it("covers vault and runtime calls and degrades for unknown input", () => {
    expect(presentEnvCall("env_import", { scope: "user" })).toMatchObject({
      title: "Import .env into user",
    });
    expect(presentEnvCall("env_vault_set", { scope: "user", key: "TOKEN" })).toMatchObject({
      title: "Store secret TOKEN in the vault (user)",
    });
    expect(presentEnvCall("env_vault_import", { scope: "user", key: "TOKEN" })).toMatchObject({
      kind: "move",
    });
    expect(presentEnvCall("env_vault_remove", { scope: "user", key: "TOKEN" })).toMatchObject({
      kind: "delete",
    });
    expect(
      presentRuntimeCall("runtime_install", { runtimeId: "node", version: "24.x" }),
    ).toMatchObject({ kind: "execute", title: "Install node 24.x" });
    expect(presentRuntimeCall("runtime_use", { runtimeId: "java" })).toMatchObject({
      title: "Switch java to current",
    });
    expect(
      presentRuntimeCall("runtime_use_path", { runtimeId: "java", dir: "C:/jdk/bin" }),
    ).toMatchObject({ kind: "move", title: "Use java from C:/jdk/bin" });
    expect(presentRuntimeCall("runtime_update", { runtimeId: "node" })).toMatchObject({
      title: "Update node (preview)",
    });
    expect(
      presentRuntimeCall("runtime_update", { runtimeId: "node", dryRun: false }),
    ).toMatchObject({
      title: "Update node",
    });
    expect(presentRuntimeCall("runtime_lockfile", { action: "apply" })).toMatchObject({
      title: "Runtime lockfile: apply",
    });
    expect(presentRuntimeCall("runtime_lockfile", {})).toMatchObject({
      title: "Runtime lockfile: read",
    });
    expect(presentRuntimeCall("runtime_use", { id: "python" })).toMatchObject({
      title: "Switch python to current",
    });
    expect(presentRuntimeCall("runtime_install", { runtime: "go" })).toMatchObject({
      title: "Install go latest",
    });
    expect(presentEnvCall("env_list", {})).toBeUndefined();
    expect(presentRuntimeCall("runtime_list", {})).toBeUndefined();
    expect(presentEnvCall("env_set", null)).toMatchObject({
      title: "Set (missing key) in project",
    });
    expect(presentEnvCall("env_vault_remove", {})).toMatchObject({
      title: "Remove vault reference ? (project)",
    });
  });

  it("every declared presenter returns a card for a minimal call", () => {
    const ctx = new Context();
    const tools = [
      ...envTools(ctx, {
        dryRunByDefault: true,
        revealRequiresApproval: true,
        defaultScope: "project",
        syncUserScope: true,
      }),
      ...runtimeTools(ctx),
    ];
    const declared = tools.filter((tool) => typeof tool.presentCall === "function");
    expect(declared.length).toBeGreaterThanOrEqual(15);
    const minimal: Record<string, unknown> = {
      env_set: { scope: "project", key: "X", value: "x" },
      env_import: { scope: "project", content: "X=1" },
      env_unset: { scope: "project", keys: ["X"] },
      env_apply: { planId: "0123456789abcdef" },
      env_rollback: {},
      env_export: { scope: "project" },
      env_bundle: { scope: "project", changes: [{ key: "X", value: "1" }] },
      env_vault_set: { scope: "project", key: "X", value: "x" },
      env_vault_import: { scope: "project", key: "X" },
      env_vault_remove: { scope: "project", key: "X" },
      runtime_install: { runtimeId: "node", version: "24", scope: "project" },
      runtime_use: { runtimeId: "node", version: "24", scope: "project" },
      runtime_use_path: { runtimeId: "node", dir: "C:/x", scope: "project" },
      runtime_update: { runtimeId: "node", scope: "project" },
      runtime_lockfile: { action: "read" },
    };
    for (const tool of declared) {
      expect(minimal[tool.name], `${tool.name} needs a sample`).toBeDefined();
      expect(tool.presentCall?.(minimal[tool.name]), tool.name).toMatchObject({
        card: "generic",
      });
    }
  });
});
