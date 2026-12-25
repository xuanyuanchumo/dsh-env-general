import { vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "dsh-env-core";
import type { OsDomainRead } from "dsh-env-system";
import { envTools } from "../src/env-tools.js";

export const options = {
  dryRunByDefault: true,
  revealRequiresApproval: true,
  defaultScope: "user",
  syncUserScope: false,
  allowSystemWrite: false,
};

export function defaultDomains(platform: NodeJS.Platform): OsDomainRead[] {
  return [
    {
      id: "user",
      available: true,
      writable: true,
      source: "HKCU\\Environment",
      values: { EDITOR: "vim", Shared: "from-user" },
    },
    {
      id: "sys",
      available: true,
      writable: false,
      source: "HKLM",
      values: { Shared: "from-sys", SystemOnly: "yes" },
    },
    {
      id: "volatile",
      available: true,
      writable: false,
      source: "HKCU\\Volatile Environment",
      values: { LOGONSERVER: "\\\\dc01" },
    },
    {
      id: "shell",
      available: true,
      writable: false,
      source: platform === "win32" ? "PowerShell / Git Bash profiles" : "~/.profile",
      values: { FROM_RC: "$HOME/bin", LITERAL: "/opt/x" },
      unresolved: ["FROM_RC"],
    },
  ];
}

export interface HarnessOptions {
  platform?: NodeJS.Platform;
  rows?: OsDomainRead[];
  seed?: boolean;
  withInventory?: boolean;
  inventoryError?: Error;
}

export async function harness(input: HarnessOptions = {}) {
  const platform = input.platform ?? "win32";
  const rows = input.rows ?? defaultDomains(platform);
  const inventory = vi.fn(async (ids?: readonly string[], opts?: { trigger?: string }) => {
    if (input.inventoryError) throw input.inventoryError;
    return {
      domains: ids?.length ? rows.filter((row) => ids.includes(row.id)) : rows,
      scan: { state: "ready", revision: 2, trigger: opts?.trigger ?? "request" },
    };
  });
  const invalidate = vi.fn();
  const safetyCalls: Array<{ extraUserDirs?: readonly string[] } | undefined> = [];
  const ctx = new Context();
  const core = new EnvService(
    ctx,
    {
      storageBackend: "json",
      defaultProjectFile: ".dshenv.toml",
      planTtlMs: 600_000,
      maxSnapshots: 5,
      journalLimit: 100,
    },
    { store: new MemoryStateStore() },
  );
  await core.ready();
  if (input.seed !== false) {
    await core.apply((await core.planSet("user", "EDITOR", "nano")).id, "test");
    await core.apply((await core.planSet("user", "PLUGIN_ONLY", "local")).id, "test");
  }
  ctx.provide("envSystem", {
    read: async () => ({}),
    write: async () => undefined,
    capabilities: () => ({
      platform,
      reads: platform === "win32" ? ["user", "sys", "volatile", "shell"] : ["user", "shell"],
      writes: ["user"],
    }),
    domains: async (ids?: readonly string[]) =>
      ids?.length ? rows.filter((row) => ids.includes(row.id)) : rows,
    invalidate,
    ...(input.withInventory === false ? {} : { inventory }),
    scanStatus: async () => ({
      state: "ready",
      stale: false,
      refreshing: false,
      revision: 1,
      available: rows.filter((row) => row.available).length,
      unavailable: rows.filter((row) => !row.available).length,
      total: rows.length,
      entries: rows.reduce((total, row) => total + Object.keys(row.values).length, 0),
    }),
    safetyReport: async (reportOptions?: { extraUserDirs?: readonly string[] }) => {
      safetyCalls.push(reportOptions);
      return {
        platform,
        guard: "strict" as const,
        protectedKeys: platform === "win32" ? ["SystemRoot"] : ["HOME"],
        limits: { maxValueBytes: 32_767, maxPathBytes: 32_767, warnPathBytes: 8_191 },
        machineWritable: false,
        elevated: false,
        risk: "ok" as const,
        paths: [
          {
            scope: "user" as const,
            present: true,
            segments: 2,
            bytes: 24,
            risk: "ok" as const,
            findings: [],
          },
        ],
      };
    },
    osSnapshots: async (scope?: "user" | "sys") => {
      const all = [
        {
          scope: "user" as const,
          revision: 2,
          createdAt: "2026-12-18T00:00:00.000Z",
          reason: "write",
          bytes: 512,
          keys: 3,
          redacted: 1,
        },
        {
          scope: "sys" as const,
          revision: 1,
          createdAt: "2026-12-18T00:00:00.000Z",
          reason: "write",
          bytes: 256,
          keys: 2,
          redacted: 0,
        },
      ];
      return scope ? all.filter((row) => row.scope === scope) : all;
    },
    restoreOsSnapshot: async (
      scope: "user" | "sys",
      revision?: number,
      restoreOptions?: { dryRun?: boolean },
    ) => {
      if (restoreOptions?.dryRun === true) {
        return {
          scope,
          restored: false,
          restoredFrom: revision ?? 1,
          dryRun: true,
          changes: { set: ["EDITOR"], unset: ["OLD"] },
          warnings: [],
          skippedRedacted: [],
        };
      }
      return {
        scope,
        restored: true,
        restoredFrom: revision ?? 1,
        snapshot: { revision: 3, createdAt: "2026-12-18T00:00:00.000Z" },
        warnings: [],
        skippedRedacted: [],
      };
    },
  });
  const tool = envTools(ctx, options).find((row) => row.name === "env_os");
  const run = (args: Record<string, unknown>, exec: unknown = {}) =>
    tool!.execute!(args, exec as never) as Promise<Record<string, any>>;
  return { ctx, core, run, inventory, invalidate, safetyCalls };
}
