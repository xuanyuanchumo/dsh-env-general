import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import type { EnvSystemDeps } from "../src/index.js";

export const temporary: string[] = [];

export async function cleanupRedundancy(): Promise<void> {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
}

export async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const config = {
  allowSystemWrite: false,
  pathLedger: true,
  protectCriticalKeys: true,
  sanitizeEnv: true,
  sampleShell: false,
  shellSampleMode: "clean",
  inventoryWarmup: false,
  snapshotKeep: 5,
} as never;

export function writeDeps(dataDir: string, overrides: Partial<EnvSystemDeps> = {}): EnvSystemDeps {
  return {
    platform: "win32",
    dataDir,
    readWindows: vi.fn(async () => ({ Path: "C:\\Windows\\system32;C:\\Tools" })),
    writeWindows: vi.fn(async () => undefined),
    readPosix: vi.fn(async () => ({ PATH: "/usr/bin" })),
    writePosix: vi.fn(async () => undefined),
    statPath: vi.fn(async () => ({ isDirectory: () => true, mode: 0o755 })),
    isElevated: vi.fn(async () => false),
    ...overrides,
  };
}
