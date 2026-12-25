import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { Config, EnvRuntimeService } from "../src/index.js";
import type { AdapterId, PathScanSettings, PathScope, RuntimeSpec } from "../src/types.js";

export const temporary: string[] = [];
export const WINDOWS = process.platform === "win32";
export const SEP = WINDOWS ? ";" : ":";

/** Render a variable reference plus subdirectory in the host syntax. */
export function ref(key: string): string {
  return WINDOWS ? `%${key}%` : `$${key}`;
}

export function pathRef(key: string, sub: string): string {
  return `${ref(key)}${WINDOWS ? "\\" : "/"}${sub}`;
}

export async function removeTemporary(path: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (attempt >= 5 || !["EBUSY", "EPERM", "ENOTEMPTY"].includes(code)) throw error;
      // A copied node.exe can stay locked briefly by antivirus or the loader.
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}

export async function cleanupServiceCoverage(): Promise<void> {
  vi.restoreAllMocks();
  await Promise.all(temporary.splice(0).map((path) => removeTemporary(path)));
}

export async function dataDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

export function runtime(overrides: Partial<RuntimeSpec> = {}): RuntimeSpec {
  return {
    id: "go",
    displayName: "Go",
    adapter: "native",
    envKey: "DSH_GO_HOME",
    root: "",
    binSubdir: "bin",
    exe: "go",
    versionArgs: ["version"],
    sources: [],
    ...overrides,
  } as RuntimeSpec;
}

export function setup(dir: string, runtimes: RuntimeSpec[], options: Partial<Config> = {}) {
  const state = {
    values: {} as Record<string, { value?: string } | undefined>,
    managed: {} as Record<string, string>,
    refs: [] as string[],
  };
  const core = {
    resolve: vi.fn(async () => ({ values: state.values })),
    ledger: vi.fn(async () => ({ managed: state.managed })),
    snapshots: vi.fn(async () => state.refs.map((ref) => ({ ref }))),
    rollback: vi.fn(async () => undefined),
  };
  const ctx = new Context();
  ctx.provide("envCore", core as never);
  const service = new EnvRuntimeService(
    ctx,
    Config({ dataDir: dir, offline: true, runtimes, ...options }),
  );
  return { service, core, ctx, state };
}

export interface VerifyOptions {
  home: string;
  segment: string;
  version: string;
  actor: string;
  kind: AdapterId;
  extra?: Record<string, string>;
  verifyVersion?: boolean;
  segments?: readonly string[];
  expectedPath?: string;
}

export interface Internals {
  verifyActivation(
    spec: RuntimeSpec,
    scope: string,
    options: VerifyOptions,
  ): Promise<{ reported?: string; warnings: string[] }>;
  pathSegmentsFor(
    spec: RuntimeSpec,
    kind: AdapterId,
    home: string,
    segment: string,
    env: Record<string, string | undefined>,
  ): Promise<{ segments: string[]; warnings: string[] }>;
  composePath(
    current: string,
    next: readonly string[],
    own: readonly string[],
    env: Record<string, string | undefined>,
  ): string;
  orderPath(
    current: string,
    spec: RuntimeSpec,
    managed: Record<string, string>,
    env: Record<string, string | undefined>,
  ): string;
  managedSegments(
    managed: Record<string, string>,
    env: Record<string, string | undefined>,
  ): string[];
  companionSegments(
    managed: Record<string, string>,
    env: Record<string, string | undefined>,
  ): Record<string, string[]>;
  activationEnv(
    values: Record<string, { value?: string } | undefined>,
    managed: Record<string, string>,
    spec: RuntimeSpec,
    home: string,
    extra: Record<string, string>,
  ): Record<string, string | undefined>;
  withNotes(error: unknown, notes: readonly string[]): unknown;
  undoActivation(
    scope: string,
    before: readonly string[],
    keys: readonly string[],
  ): Promise<string[]>;
  newestSnapshot(scope: string, before: readonly string[]): Promise<string | undefined>;
  syncScopeKeys(scope: string, keys: readonly string[]): Promise<unknown>;
  pathSettingsNow(): PathScanSettings;
  normalizeSources(sources: readonly string[]): PathScope[];
  cleanRoots(roots: readonly string[]): string[];
  readPathScopes(
    sources: readonly PathScope[],
    scope?: string,
  ): Promise<{
    values: Array<{ source: string; value?: string; available?: boolean; reason?: string }>;
    env: Record<string, string | undefined>;
    warnings: string[];
  }>;
  runtimeEnv(spec: RuntimeSpec, home: string, version: string): Record<string, string>;
  versionOfSegment(segment: string): string;
  tryVersion(
    binary: string,
    args: readonly string[],
    hidden?: boolean,
  ): Promise<string | undefined>;
}

export function internals(service: EnvRuntimeService): Internals {
  return service as unknown as Internals;
}

export function internalsService(spec: RuntimeSpec, dir: string): EnvRuntimeService {
  return setup(dir, [spec]).service;
}
