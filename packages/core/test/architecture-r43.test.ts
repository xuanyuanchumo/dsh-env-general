import { describe, expect, it } from "vitest";
import { EnvService } from "../src/service.js";
import { CORE_SERVICE_DELEGATES } from "../src/core-service-facade.js";
import * as diagnostics from "../src/diagnostics.js";
import * as diagnosticsFormat from "../src/diagnostics-format.js";
import { normalizeState as normalizeViaStore } from "../src/store.js";
import { normalizeState as normalizeDirect } from "../src/store-normalize.js";

describe("R43 core service facade and module boundaries", () => {
  it("installs every declared delegate on EnvService.prototype", () => {
    const prototype = EnvService.prototype as Record<string, unknown>;
    for (const [moduleAlias, entries] of Object.entries(CORE_SERVICE_DELEGATES)) {
      for (const [name, fnName] of entries) {
        expect(typeof prototype[name], `${moduleAlias}.${fnName}`).toBe("function");
      }
    }
  });

  it("keeps diagnostics and store compatibility exports bound to split modules", () => {
    expect(diagnostics.createTraceId).toBe(diagnosticsFormat.createTraceId);
    expect(diagnostics.isTraceId).toBe(diagnosticsFormat.isTraceId);
    expect(diagnostics.normalizeTraceId).toBe(diagnosticsFormat.normalizeTraceId);
    expect(diagnostics.sanitizeDiagnosticText).toBe(diagnosticsFormat.sanitizeDiagnosticText);
    expect(normalizeViaStore).toBe(normalizeDirect);
  });
});
