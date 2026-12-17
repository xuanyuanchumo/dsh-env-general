import { describe, expect, it } from "vitest";
import type { Context } from "@deepseek-ai/cordis";
import { envTools } from "../src/env-tools.js";
import { runtimeTools } from "../src/runtime-tools.js";
import type { EnvToolOptions } from "../src/env-tools.js";

const options: EnvToolOptions = {
  dryRunByDefault: true,
  revealRequiresApproval: true,
  defaultScope: "project",
  syncUserScope: true,
  allowSystemWrite: false,
};

/**
 * Host 0.3 renamed the optional tool-host override: `environment` became
 * `host` (`resolveEnvironment` → `resolveHost`, `ENVIRONMENT_UNSUPPORTED` →
 * `HOST_UNSUPPORTED`). Both generations treat an omitted field as "local host
 * only", which is exactly what these tools do: they read and write the machine
 * that runs the plugin. Declaring either spelling would promise a remote
 * execution surface the tools do not have, so this test pins the omission.
 */
describe("tool host semantics", () => {
  it("declares no host override in either host-version spelling", () => {
    const definitions = [...envTools({} as Context, options), ...runtimeTools({} as Context)];
    expect(definitions).toHaveLength(43);
    for (const definition of definitions) {
      const row = definition as unknown as Record<string, unknown>;
      expect(row.environment, `${definition.name} must stay local-only`).toBeUndefined();
      expect(row.host, `${definition.name} must stay local-only`).toBeUndefined();
      expect(row.resolveEnvironment).toBeUndefined();
      expect(row.resolveHost).toBeUndefined();
    }
  });
});
