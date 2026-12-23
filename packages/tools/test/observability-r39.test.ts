import { describe, expect, it, vi } from "vitest";
import type { Context } from "@deepseek-ai/cordis";
import { EnvError, ErrorCode } from "dsh-env-core";
import { apply } from "../src/index.js";
import { attachTraceId, failureFields, traceIdForCall, traceIdOfError } from "../src/helpers.js";

const baseConfig = {
  dryRunByDefault: true,
  revealRequiresApproval: true,
  defaultScope: "project",
  syncUserScope: true,
  allowSystemWrite: false,
  vaultMaxAgeDays: 90,
  shellEnvContribution: true,
};

describe("tool observability boundary", () => {
  it("reuses safe host call ids and generates a trace id otherwise", () => {
    expect(traceIdForCall({ callId: "call-abc_123" })).toBe("call-abc_123");
    expect(traceIdForCall({ callId: "bad id with spaces" })).toMatch(/^[a-f0-9]{16}$/u);
    expect(traceIdForCall(undefined)).toMatch(/^[a-f0-9]{16}$/u);
  });

  it("extracts only scope and key names from failure arguments", () => {
    const fields = failureFields({
      scope: "user",
      key: "API_TOKEN",
      value: "super-secret",
      keys: ["A", "B", 42],
      changes: [{ key: "C", value: "hidden" }],
    });
    expect(fields).toEqual({ scope: "user", keys: ["API_TOKEN", "A", "B", "C"] });
    expect(JSON.stringify(fields)).not.toContain("super-secret");
    expect(JSON.stringify(fields)).not.toContain("hidden");
  });

  it("attaches a trace id to EnvError without replacing code, message or details", () => {
    const original = new EnvError(ErrorCode.unsafeWrite, "protected key", {
      details: { field: "PATH" },
    });
    const annotated = attachTraceId(original, "trace-1") as EnvError;
    expect(annotated).toBeInstanceOf(EnvError);
    expect(annotated.code).toBe("E_UNSAFE_WRITE");
    expect(annotated.message).toBe("protected key");
    expect(annotated.details).toEqual({ field: "PATH", traceId: "trace-1" });
    expect(traceIdOfError(annotated)).toBe("trace-1");
    // Idempotent: a second wrapper never overwrites the first trace id.
    expect(attachTraceId(annotated, "trace-2")).toBe(annotated);
  });

  it("adds traceId to extensible plain errors and leaves frozen ones unchanged", () => {
    const plain = new Error("boom");
    expect(attachTraceId(plain, "trace-plain")).toBe(plain);
    expect(traceIdOfError(plain)).toBe("trace-plain");
    const frozen = Object.freeze(new Error("frozen"));
    expect(attachTraceId(frozen, "trace-frozen")).toBe(frozen);
    expect(traceIdOfError(frozen)).toBeUndefined();
  });

  it("records a values-free failure and returns traceId when a tool throws", async () => {
    const definitions: Array<{
      name: string;
      execute: (args: unknown, exec: unknown) => Promise<unknown>;
    }> = [];
    const recordFailure = vi.fn();
    const core = {
      recordFailure,
      list: async () => {
        throw new EnvError(ErrorCode.providerFailed, "backend unavailable");
      },
    };
    const fake = {
      envCore: core,
      tools: {
        register: (definition: {
          name: string;
          execute: (args: unknown, exec: unknown) => Promise<unknown>;
        }) => {
          definitions.push(definition);
          return () => {};
        },
      },
      effect: (factory: () => () => void) => factory(),
      on: () => () => {},
    };
    apply(fake as unknown as Context, baseConfig);
    const envList = definitions.find((definition) => definition.name === "env_list")!;
    await expect(
      envList.execute(
        { scope: "user", key: "API_TOKEN", value: "must-not-leak" },
        { callId: "trace-tool-1" },
      ),
    ).rejects.toMatchObject({
      code: "E_PROVIDER_FAILED",
      message: "backend unavailable",
      details: { traceId: "trace-tool-1" },
    });
    expect(recordFailure).toHaveBeenCalledTimes(1);
    const input = recordFailure.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(input).toMatchObject({
      traceId: "trace-tool-1",
      source: "tool",
      op: "env_list",
      code: "E_PROVIDER_FAILED",
      scope: "user",
      keys: ["API_TOKEN"],
      level: "warn",
    });
    expect(JSON.stringify(input)).not.toContain("must-not-leak");
  });
});
