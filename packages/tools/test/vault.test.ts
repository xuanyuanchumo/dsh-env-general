import { describe, expect, it, vi } from "vitest";
import type { Context } from "@deepseek-ai/cordis";
import {
  materializeEntries,
  removeVaultRef,
  resolveVaultRef,
  storeVaultRef,
  approveReveal,
  vaultRef,
  vaultRotation,
} from "../src/vault.js";
import type { EnvEntry } from "dsh-env-core";

function ctxWith(services: Record<string, unknown>): Context {
  return { get: (name: string) => services[name] } as unknown as Context;
}

function entry(key: string, value: string, kind: EnvEntry["kind"] = "string"): EnvEntry {
  return { key, value, kind, strategy: "replace", priority: 50 };
}

describe("vault helpers", () => {
  it("derives stable refs and degrades when no credential provider exists", async () => {
    expect(vaultRef("profile:work", "api.token")).toMatch(
      /^DSH_ENV_PROFILE_WORK_API_TOKEN_[0-9A-F]{8}$/u,
    );
    expect(vaultRef("profile:work", "api.token")).toBe(vaultRef("profile:work", "api.token"));
    // Lossy character folding must never make two pairs share one secret.
    expect(vaultRef("project", "A-B")).not.toBe(vaultRef("project", "A_B"));
    expect(vaultRef("profile:work", "X")).not.toBe(vaultRef("profile", "work_X"));
    await expect(resolveVaultRef(ctxWith({}), "REF")).resolves.toBeUndefined();
    await expect(storeVaultRef(ctxWith({}), "REF", "x")).rejects.toMatchObject({
      code: "E_SECRET_UNAVAILABLE",
    });
    await expect(removeVaultRef(ctxWith({}), "REF")).rejects.toMatchObject({
      code: "E_SECRET_UNAVAILABLE",
    });
  });

  it("swallows resolve failures and validates stored values", async () => {
    const throwing = {
      resolve: async () => {
        throw new Error("locked");
      },
      set: vi.fn(),
      unset: vi.fn(),
    };
    await expect(
      resolveVaultRef(ctxWith({ credentials: throwing }), "REF"),
    ).resolves.toBeUndefined();
    await expect(
      storeVaultRef(ctxWith({ credentials: throwing }), "REF", ""),
    ).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
  });

  it("stores and removes refs through the credential provider", async () => {
    const credentials = {
      resolve: async () => ({ value: "v" }),
      set: vi.fn(async () => undefined),
      unset: vi.fn(async () => undefined),
    };
    await storeVaultRef(ctxWith({ credentials }), "REF", "secret");
    expect(credentials.set).toHaveBeenCalledWith("REF", "secret");
    await removeVaultRef(ctxWith({ credentials }), "REF");
    expect(credentials.unset).toHaveBeenCalledWith("REF");
  });

  it("derives rotation age from the newest successful vault journal entry", () => {
    const now = Date.parse("2026-06-01T00:00:00.000Z");
    const records = [
      {
        ts: "2026-05-20T00:00:00.000Z",
        actor: "tool:env_vault_set",
        result: "ok",
        keys: ["TOKEN"],
      },
      {
        ts: "2026-05-30T00:00:00.000Z",
        actor: "tool:env_vault_set",
        result: "ok",
        keys: ["TOKEN"],
      },
      {
        ts: "2026-05-31T00:00:00.000Z",
        actor: "tool:env_vault_set",
        result: "failed",
        keys: ["TOKEN"],
      },
    ];
    expect(vaultRotation(records, "TOKEN", 30, now)).toEqual({
      rotatedAt: "2026-05-30T00:00:00.000Z",
      ageDays: 2,
      rotationDue: false,
    });
    expect(vaultRotation(records, "TOKEN", 1, now).rotationDue).toBe(true);
    expect(vaultRotation(records, "OTHER", 1, now)).toEqual({ rotationDue: false });
    expect(vaultRotation(records, "TOKEN", 0, now).rotationDue).toBe(false);
  });

  it("materializes refs and warns about missing ones", async () => {
    const credentials = {
      resolve: async (ref: string) => (ref === "KNOWN" ? { value: "resolved" } : undefined),
    };
    const entries = {
      PLAIN: entry("PLAIN", "plain"),
      REF: entry("REF", "KNOWN", "ref"),
      MISSING: entry("MISSING", "ABSENT", "ref"),
    };
    const result = await materializeEntries(ctxWith({ credentials }), entries, [
      "PLAIN",
      "REF",
      "MISSING",
      "GHOST",
    ]);
    expect(result.values.get("PLAIN")).toBe("plain");
    expect(result.values.get("REF")).toBe("resolved");
    expect(result.values.has("MISSING")).toBe(false);
    expect(result.values.has("GHOST")).toBe(false);
    expect(result.warnings[0]).toContain("ABSENT");
  });

  it("gates reveal on one-shot approval, falling back to explicit confirmation", async () => {
    const agent = { id: "a" };
    const approval = { request: vi.fn(async () => "allowed-once") };
    await expect(
      approveReveal(
        ctxWith({ approval }),
        { agent, callId: "c1" },
        { revealRequiresApproval: true },
        "env_get",
        "reason",
      ),
    ).resolves.toBe(true);
    expect(approval.request).toHaveBeenCalledWith(
      expect.objectContaining({ agent, toolName: "env_get", callId: "c1", reason: "reason" }),
    );

    approval.request.mockResolvedValueOnce("rejected");
    await expect(
      approveReveal(
        ctxWith({ approval }),
        { agent },
        { revealRequiresApproval: true },
        "env_get",
        "reason",
      ),
    ).resolves.toBe(false);

    await expect(
      approveReveal(
        ctxWith({ approval }),
        {},
        { revealRequiresApproval: true, confirmReveal: true },
        "env_get",
        "reason",
      ),
    ).resolves.toBe(true);

    await expect(
      approveReveal(ctxWith({}), {}, { revealRequiresApproval: false }, "env_get", "reason"),
    ).resolves.toBe(true);
  });
});
