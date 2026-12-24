import { describe, expect, it } from "vitest";
import type { Context } from "@deepseek-ai/cordis";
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

const ENV_ORDER = [
  "env_list",
  "env_get",
  "env_os",
  "env_terminal",
  "env_set",
  "env_import",
  "env_unset",
  "env_diff",
  "env_apply",
  "env_rollback",
  "env_diagnose",
  "env_journal",
  "env_export",
  "env_bundle",
  "env_project",
  "env_vault_set",
  "env_vault_import",
  "env_vault_remove",
  "env_vault_list",
];

const RUNTIME_ORDER = [
  "runtime_list",
  "runtime_import",
  "runtime_select",
  "runtime_versions",
  "runtime_check_updates",
  "runtime_update",
  "runtime_install",
  "runtime_remove",
  "runtime_use",
  "runtime_path_config",
  "runtime_path_probe",
  "runtime_scan",
  "runtime_use_path",
  "runtime_lock",
  "runtime_lockfile",
  "runtime_job",
  "runtime_add",
  "runtime_unregister",
  "runtime_set_root",
  "runtime_detect",
  "source_list",
  "source_add",
  "source_remove",
  "source_test",
  "runtime_metrics",
];

describe("R42 tools module boundaries", () => {
  it("keeps the public tool names and registration order across split builders", () => {
    expect(envTools(ctx, options).map((tool) => tool.name)).toEqual(ENV_ORDER);
    expect(runtimeTools(ctx).map((tool) => tool.name)).toEqual(RUNTIME_ORDER);
  });
});
