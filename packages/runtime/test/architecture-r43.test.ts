import { describe, expect, it } from "vitest";
import { Config, EnvRuntimeService } from "../src/service.js";
import { RUNTIME_SERVICE_DELEGATES } from "../src/service-api.js";

describe("R43 runtime service facade", () => {
  it("installs every declared delegate on EnvRuntimeService.prototype", () => {
    expect(Config).toBeDefined();
    const prototype = EnvRuntimeService.prototype as Record<string, unknown>;
    for (const [moduleAlias, names] of Object.entries(RUNTIME_SERVICE_DELEGATES)) {
      for (const name of names) {
        expect(typeof prototype[name], `${moduleAlias}.${name}`).toBe("function");
      }
    }
  });
});
