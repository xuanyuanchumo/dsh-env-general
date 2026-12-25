import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "dsh-env-core";
import { envTools, type EnvToolOptions } from "../src/env-tools.js";

export const temporary: string[] = [];
export const options: EnvToolOptions = {
  dryRunByDefault: true,
  revealRequiresApproval: true,
  defaultScope: "project",
  syncUserScope: true,
  allowSystemWrite: false,
};

export async function cleanupToolsTemporary(): Promise<void> {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
}

export async function setup(overrides: Partial<EnvToolOptions> = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-tools-"));
  temporary.push(dataDir);
  const ctx = new Context();
  const core = new EnvService(
    ctx,
    {
      storageBackend: "json",
      dataDir,
      defaultProjectFile: ".dshenv.toml",
      planTtlMs: 600_000,
      maxSnapshots: 5,
      journalLimit: 100,
    },
    { store: new MemoryStateStore() },
  );
  const secrets = new Map<string, string>();
  let failUnset = false;
  let failSet = false;
  let failDescribe = false;
  let failResolve = false;
  ctx.provide("credentials", {
    resolve: async (ref) => {
      if (failResolve) throw new Error("vault resolve failed");
      return secrets.has(String(ref))
        ? { value: secrets.get(String(ref))!, source: "file" }
        : undefined;
    },
    describe: async (ref) => {
      if (failDescribe) throw new Error("vault describe failed");
      return {
        configured: secrets.has(String(ref)),
        source: secrets.has(String(ref)) ? "file" : undefined,
        masked: "***",
      };
    },
    set: async (ref, value) => {
      if (failSet) throw new Error("vault write failed");
      secrets.set(String(ref), value);
    },
    unset: async (ref) => {
      if (failUnset) throw new Error("vault locked");
      secrets.delete(String(ref));
    },
  });
  const tools = envTools(ctx, { ...options, ...overrides });
  return {
    ctx,
    core,
    dataDir,
    secrets,
    setFailUnset: (value: boolean) => {
      failUnset = value;
    },
    setFailSet: (value: boolean) => {
      failSet = value;
    },
    setFailDescribe: (value: boolean) => {
      failDescribe = value;
    },
    setFailResolve: (value: boolean) => {
      failResolve = value;
    },
    run: async (name: string, args: Record<string, unknown>) => {
      const found = tools.find((tool) => tool.name === name);
      if (!found?.execute) throw new Error(`missing ${name}`);
      return (await found.execute(args, {
        agent: { id: "test" },
        callId: `call-${name}`,
      } as never)) as Record<string, unknown>;
    },
  };
}
