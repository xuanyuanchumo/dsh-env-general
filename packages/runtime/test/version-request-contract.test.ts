import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, ErrorCode, MemoryStateStore } from "dsh-env-core";
import { Config, EnvRuntimeService, type RuntimeSpec } from "../src/index.js";
import { parseExactVersion } from "../src/versions.js";
import { buildArchive, cleanupFlows, serve, temporary } from "./flows-support.js";

afterEach(cleanupFlows);

function boot(dataDir: string, spec: RuntimeSpec): EnvRuntimeService {
  const ctx = new Context();
  new EnvService(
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
  return new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [spec] }));
}

function demoSpec(dataDir: string, root: string, adapter: string, base: string): RuntimeSpec {
  return {
    id: "demo",
    displayName: "Demo",
    adapter,
    envKey: "DSH_DEMO_HOME",
    root,
    binSubdir: "bin",
    exe: "demo",
    versionArgs: ["--version"],
    sources: base
      ? [{ id: "local", kind: "custom", url: `${base}/index.json`, format: "json" }]
      : [],
  };
}

describe("exact version requests", () => {
  it("accepts one anchored semantic version and rejects ranges or prose", () => {
    expect(parseExactVersion("v24.11.0")).toBe("24.11.0");
    expect(parseExactVersion("20.11.0-rc.1+build.5")).toBe("20.11.0-rc.1");
    expect(parseExactVersion("  1.2.3  ")).toBe("1.2.3");
    for (const invalid of ["^20.11.0", ">=20.11.0 <21", "~20.11.0", "1.2.x", "foo-1.2.3", ""]) {
      expect(parseExactVersion(invalid), invalid).toBeUndefined();
    }
  });

  it("resolves caret, comparator, tilde and hyphen ranges for native installs", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-range-native-"));
    temporary.push(dataDir);
    const archive = await buildArchive(dataDir);
    let base = "";
    base = await serve(
      () =>
        JSON.stringify(
          ["1.2.3", "1.2.4", "1.3.0", "2.0.0"].map((version) => ({
            version,
            url: `${base}/demo.tgz`,
            sha256: archive.sha256,
          })),
        ),
      archive.file,
    );
    const spec = demoSpec(dataDir, join(dataDir, "runtimes", "demo"), "native", base);
    const service = boot(dataDir, spec);

    const progress: string[] = [];
    const first = await service.install("demo", "^1.2.0", undefined, undefined, (line) =>
      progress.push(line),
    );
    expect(first).toMatchObject({ runtimeId: "demo", version: "1.3.0", source: "local" });
    expect(progress.some((line) => line.includes("解析为 1.3.0（range）"))).toBe(true);

    expect(await service.install("demo", ">=1.2.0 <1.3.0")).toMatchObject({
      version: "1.2.4",
      source: "local",
    });
    expect(await service.install("demo", "1.2.0 - 1.2.3")).toMatchObject({
      version: "1.2.3",
      source: "local",
    });
    expect(await service.install("demo", "~1.2.0")).toMatchObject({
      version: "1.2.4",
      source: "installed",
    });
    expect(await service.install("demo", "2.x")).toMatchObject({
      version: "2.0.0",
      source: "local",
    });
    await expect(service.install("demo", "foo 1.2.3")).rejects.toMatchObject({
      code: ErrorCode.versionNotFound,
    });
  });

  it("resolves ranges when an external manager falls back to built-in download", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-range-fallback-"));
    temporary.push(dataDir);
    const archive = await buildArchive(dataDir);
    let base = "";
    base = await serve(
      () =>
        JSON.stringify(
          ["1.2.3", "1.2.4", "1.3.0", "2.0.0"].map((version) => ({
            version,
            url: `${base}/demo.tgz`,
            sha256: archive.sha256,
          })),
        ),
      archive.file,
    );
    const spec = demoSpec(dataDir, join(dataDir, "runtimes", "demo"), "nvm", base);
    const service = boot(dataDir, spec);
    const internals = service as unknown as {
      runCommand: (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
    };
    vi.spyOn(internals, "runCommand").mockRejectedValue(new Error("nvm failed"));
    const progress: string[] = [];
    const result = await service.install("demo", "1.2.x", undefined, undefined, (line) =>
      progress.push(line),
    );
    expect(result).toMatchObject({ runtimeId: "demo", version: "1.2.4", source: "local" });
    expect(progress.some((line) => line.includes("改用内置下载"))).toBe(true);
    expect(progress.some((line) => line.includes("解析为 1.2.4（内置下载回退）"))).toBe(true);
  });

  it("rejects range expressions for exact-only use, remove and lock", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-exact-only-"));
    temporary.push(dataDir);
    const root = join(dataDir, "runtimes", "demo");
    await mkdir(join(root, "1.2.3", "bin"), { recursive: true });
    await writeFile(join(root, "1.2.3", "bin", "demo"), "x");
    const service = boot(dataDir, demoSpec(dataDir, root, "native", ""));

    const rejected = { code: ErrorCode.versionNotFound };
    await expect(service.use("demo", "^1.2.3", "project", { dryRun: true })).rejects.toMatchObject(
      rejected,
    );
    await expect(service.remove("demo", "^1.2.3")).rejects.toMatchObject(rejected);
    await expect(service.remove("demo", "foo-1.2.3")).rejects.toMatchObject(rejected);
    await expect(service.lockVersion("demo", ">=1.2.3")).rejects.toMatchObject(rejected);
    expect((await service.list())[0]?.installed).toEqual(["1.2.3"]);
    await expect(service.lockVersion("demo", "v1.2.3")).resolves.toEqual({
      runtimeId: "demo",
      locked: "1.2.3",
    });
  });
});
