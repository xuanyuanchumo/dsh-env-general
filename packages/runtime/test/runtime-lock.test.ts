import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "dsh-env-core";
import {
  Config,
  EnvRuntimeService,
  RUNTIME_LOCK_FILE,
  RUNTIME_LOCK_SCHEMA,
  parseRuntimeLock,
  type RuntimeSpec,
} from "../src/index.js";

const temporary: string[] = [];
const sha256 = "a".repeat(64);

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

async function workspace(
  versions = ["1.2.3"],
  withProvenance = true,
): Promise<{
  dataDir: string;
  projectDir: string;
  service: EnvRuntimeService;
}> {
  const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-lock-"));
  const projectDir = await mkdtemp(join(tmpdir(), "dsh-env-lock-project-"));
  temporary.push(dataDir, projectDir);
  const spec: RuntimeSpec = {
    id: "demo",
    displayName: "Demo",
    adapter: "native",
    envKey: "DSH_DEMO_HOME",
    root: join(dataDir, "runtimes", "demo"),
    binSubdir: "bin",
    exe: "demo",
    versionArgs: ["--version"],
    sources: [
      {
        id: "fixture",
        kind: "custom",
        url: "https://example.test/demo/index.json",
        format: "json",
      },
    ],
  };
  for (const version of versions) {
    await mkdir(join(spec.root, version, "bin"), { recursive: true });
    await writeFile(join(spec.root, version, "bin", "demo"), "");
  }
  await writeFile(
    join(dataDir, "runtime.json"),
    JSON.stringify({
      version: 1,
      sources: {},
      locks: {},
      ...(withProvenance
        ? {
            installs: {
              demo: {
                "1.2.3": {
                  sourceId: "fixture",
                  adapter: "native",
                  url: "https://example.test/demo.tar.gz",
                  sha256,
                  installedAt: "2026-12-11T00:00:00.000Z",
                },
              },
            },
          }
        : {}),
    }),
  );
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
  const service = new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [spec] }));
  await service.use("demo", "1.2.3", "project");
  return { dataDir, projectDir, service };
}

describe("runtime lock export and verification", () => {
  it("exports installed versions with source and checksum, then verifies them", async () => {
    const { projectDir, service } = await workspace();
    const exported = await service.exportRuntimeLock({ cwd: projectDir, write: true });
    expect(exported.written).toBe(true);
    expect(exported.warnings).toEqual([]);
    expect(exported.lock.runtimes).toEqual([
      expect.objectContaining({
        id: "demo",
        adapter: "native",
        version: "1.2.3",
        sourceId: "fixture",
        sha256,
      }),
    ]);
    const text = await readFile(join(projectDir, RUNTIME_LOCK_FILE), "utf8");
    expect(parseRuntimeLock(text).runtimes[0]?.sha256).toBe(sha256);

    const again = await service.exportRuntimeLock({ cwd: projectDir, write: true });
    expect(again.written).toBe(false);
    expect(again.lock.generatedAt).toBe(exported.lock.generatedAt);

    const verified = await service.verifyRuntimeLock({ cwd: projectDir });
    expect(verified.found).toBe(true);
    expect(verified.runtimes[0]).toMatchObject({
      action: "ok",
      checksum: "match",
      current: "1.2.3",
    });
    expect(verified.warnings).toEqual([]);
  });

  it("reports a missing lock and an unverified install without inventing checksums", async () => {
    const { projectDir, service } = await workspace();
    const missing = await service.verifyRuntimeLock({ cwd: projectDir });
    expect(missing.found).toBe(false);
    expect(missing.runtimes).toEqual([]);

    const preview = await service.exportRuntimeLock({
      cwd: projectDir,
      runtimes: ["demo", "ghost"],
    });
    expect(preview.written).toBe(false);
    expect(preview.warnings.join("\n")).toContain("ghost");

    const lock = {
      schema: RUNTIME_LOCK_SCHEMA,
      version: 1,
      generatedAt: "2026-12-11T00:00:00.000Z",
      runtimes: [
        {
          id: "demo",
          adapter: "native",
          version: "9.9.9",
          sourceId: "fixture",
          sha256,
        },
      ],
    };
    await writeFile(join(projectDir, RUNTIME_LOCK_FILE), JSON.stringify(lock));
    const unknown = await service.verifyRuntimeLock({ cwd: projectDir });
    expect(unknown.runtimes[0]).toMatchObject({
      action: "install",
      checksum: "unknown",
    });
    expect(unknown.warnings.join("\n")).toContain("无法验证");
  });

  it("distinguishes no overlapping checksum and exports sha512 provenance", async () => {
    const { projectDir, service } = await workspace();
    const doc = (
      service as unknown as {
        doc: { installs: Record<string, Record<string, Record<string, unknown>>> };
      }
    ).doc;
    doc.installs.demo["1.2.3"] = {
      sourceId: "fixture",
      adapter: "native",
      sha512: "e".repeat(128),
      installedAt: "2026-12-11T00:00:00.000Z",
    };
    await writeFile(
      join(projectDir, RUNTIME_LOCK_FILE),
      JSON.stringify({
        schema: RUNTIME_LOCK_SCHEMA,
        version: 1,
        generatedAt: "2026-12-11T00:00:00.000Z",
        runtimes: [
          {
            id: "demo",
            adapter: "native",
            version: "1.2.3",
            sha256: "f".repeat(64),
          },
        ],
      }),
    );
    const verified = await service.verifyRuntimeLock({ cwd: projectDir });
    expect(verified.runtimes[0]?.checksum).toBe("unknown");
    expect(verified.warnings.join("\n")).toContain("无法验证归档");

    const exported = await service.exportRuntimeLock({
      cwd: projectDir,
      runtimes: ["demo"],
    });
    expect(exported.lock.runtimes[0]?.sha512).toBe("e".repeat(128));
  });

  it("rejects malformed lock files with a stable value error", async () => {
    const { projectDir, service } = await workspace();
    await writeFile(join(projectDir, RUNTIME_LOCK_FILE), "{");
    await expect(service.verifyRuntimeLock({ cwd: projectDir })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await writeFile(
      join(projectDir, RUNTIME_LOCK_FILE),
      JSON.stringify({
        schema: RUNTIME_LOCK_SCHEMA,
        version: 1,
        generatedAt: "2026-12-11T00:00:00.000Z",
        runtimes: [{ id: "demo", adapter: "native", version: "1.2.3" }],
      }),
    );
    await expect(
      service.applyRuntimeLock({ cwd: projectDir, apply: true, strict: true }),
    ).rejects.toMatchObject({ code: "E_VERIFY_FAILED" });
  });

  it("reports missing provenance, an unset current version and a missing install", async () => {
    const noProvenance = await workspace(["1.2.3"], false);
    const exported = await noProvenance.service.exportRuntimeLock({
      cwd: noProvenance.projectDir,
    });
    expect(exported.warnings.join("\n")).toContain("缺少安装来源");
    expect(exported.warnings.join("\n")).toContain("缺少校验和");

    const unset = await workspace();
    const noCurrent = await unset.service.exportRuntimeLock({
      cwd: unset.projectDir,
      scope: "session",
    });
    expect(noCurrent.warnings.join("\n")).toContain("没有当前版本");

    const missing = await workspace();
    vi.spyOn(missing.service, "installedVersions").mockResolvedValue([]);
    const gone = await missing.service.exportRuntimeLock({
      cwd: missing.projectDir,
      runtimes: ["demo"],
    });
    expect(gone.warnings.join("\n")).toContain("不在安装目录");
  });

  it("reports a checksum mismatch and refuses strict apply before writing", async () => {
    const { projectDir, service } = await workspace();
    await service.exportRuntimeLock({ cwd: projectDir, write: true });
    const file = join(projectDir, RUNTIME_LOCK_FILE);
    const lock = parseRuntimeLock(await readFile(file, "utf8"));
    lock.runtimes[0]!.sha256 = "c".repeat(64);
    await writeFile(file, JSON.stringify(lock));

    const verified = await service.verifyRuntimeLock({ cwd: projectDir });
    expect(verified.runtimes[0]).toMatchObject({
      action: "checksum-mismatch",
      checksum: "mismatch",
    });
    await expect(
      service.applyRuntimeLock({ cwd: projectDir, apply: true, strict: true }),
    ).rejects.toMatchObject({ code: "E_CHECKSUM_MISMATCH" });
    const preview = await service.applyRuntimeLock({ cwd: projectDir });
    expect(preview.applied).toEqual([]);
    expect(await service.current("demo", "project")).toBe("1.2.3");
  });
});

describe("runtime lock apply", () => {
  it("switches to an installed target and leaves previews read-only", async () => {
    const { projectDir, service } = await workspace(["1.2.3", "1.3.0"]);
    await writeFile(
      join(projectDir, RUNTIME_LOCK_FILE),
      JSON.stringify({
        schema: RUNTIME_LOCK_SCHEMA,
        version: 1,
        generatedAt: "2026-12-11T00:00:00.000Z",
        runtimes: [{ id: "demo", adapter: "native", version: "1.3.0" }],
      }),
    );
    const preview = await service.applyRuntimeLock({ cwd: projectDir });
    expect(preview.runtimes[0]?.action).toBe("switch");
    expect(preview.applied).toEqual([]);
    expect(await service.current("demo", "project")).toBe("1.2.3");

    const session = await service.verifyRuntimeLock({ cwd: projectDir, scope: "session" });
    expect(session.runtimes[0]?.action).toBe("switch");

    const applied = await service.applyRuntimeLock({ cwd: projectDir, apply: true });
    expect(applied.applied).toEqual([
      { runtimeId: "demo", version: "1.3.0", scope: "project", installed: true },
    ]);
    expect(await service.current("demo", "project")).toBe("1.3.0");
  });

  it("skips a missing runtime family instead of touching state", async () => {
    const { projectDir, service } = await workspace();
    await writeFile(
      join(projectDir, RUNTIME_LOCK_FILE),
      JSON.stringify({
        schema: RUNTIME_LOCK_SCHEMA,
        version: 1,
        generatedAt: "2026-12-11T00:00:00.000Z",
        runtimes: [{ id: "unknown", adapter: "native", version: "1.0.0", sha256 }],
      }),
    );
    const result = await service.applyRuntimeLock({ cwd: projectDir, apply: true });
    expect(result.applied).toEqual([]);
    expect(result.skipped[0]?.reason).toContain("unknown runtime");
  });

  it("passes the lock source and checksum to a missing-version install", async () => {
    const { projectDir, service } = await workspace();
    await writeFile(
      join(projectDir, RUNTIME_LOCK_FILE),
      JSON.stringify({
        schema: RUNTIME_LOCK_SCHEMA,
        version: 1,
        generatedAt: "2026-12-11T00:00:00.000Z",
        runtimes: [
          {
            id: "demo",
            adapter: "native",
            version: "2.0.0",
            sourceId: "fixture",
            sha256,
          },
        ],
      }),
    );
    const install = vi.spyOn(service, "install").mockResolvedValue({
      runtimeId: "demo",
      version: "2.0.0",
      path: "/tmp/demo",
      bytes: 1,
      source: "fixture",
    });
    const use = vi.spyOn(service, "use").mockResolvedValue({} as never);
    const result = await service.applyRuntimeLock({ cwd: projectDir, apply: true });
    expect(result.applied).toEqual([
      { runtimeId: "demo", version: "2.0.0", scope: "project", installed: true },
    ]);
    expect(install).toHaveBeenCalledWith("demo", "2.0.0", "fixture", undefined, undefined, {
      sourceId: "fixture",
      sha256,
    });
    expect(use).toHaveBeenCalledWith(
      "demo",
      "2.0.0",
      "project",
      expect.objectContaining({ actor: "tool:runtime_lockfile" }),
    );
  });

  it("falls back to checksum-verified sources when the lock source is absent", async () => {
    const { projectDir, service } = await workspace();
    await writeFile(
      join(projectDir, RUNTIME_LOCK_FILE),
      JSON.stringify({
        schema: RUNTIME_LOCK_SCHEMA,
        version: 1,
        generatedAt: "2026-12-11T00:00:00.000Z",
        runtimes: [
          {
            id: "demo",
            adapter: "native",
            version: "2.0.0",
            sourceId: "absent",
            sha256,
          },
        ],
      }),
    );
    const install = vi.spyOn(service, "install").mockResolvedValue({
      runtimeId: "demo",
      version: "2.0.0",
      path: "/tmp/demo",
      bytes: 1,
      source: "fixture",
    });
    vi.spyOn(service, "use").mockResolvedValue({} as never);
    const result = await service.applyRuntimeLock({ cwd: projectDir, apply: true });
    expect(result.applied).toHaveLength(1);
    expect(result.warnings.join("\n")).toContain("没有源 absent");
    expect(install).toHaveBeenCalledWith("demo", "2.0.0", undefined, undefined, undefined, {
      sha256,
    });
  });

  it("refuses an absent lock source when the lock has no checksum", async () => {
    const { projectDir, service } = await workspace();
    await writeFile(
      join(projectDir, RUNTIME_LOCK_FILE),
      JSON.stringify({
        schema: RUNTIME_LOCK_SCHEMA,
        version: 1,
        generatedAt: "2026-12-11T00:00:00.000Z",
        runtimes: [
          {
            id: "demo",
            adapter: "native",
            version: "2.0.0",
            sourceId: "absent",
          },
        ],
      }),
    );
    const install = vi.spyOn(service, "install");
    const result = await service.applyRuntimeLock({ cwd: projectDir, apply: true });
    expect(result.applied).toEqual([]);
    expect(result.skipped[0]?.reason).toContain("没有源 absent");
    expect(result.skipped[0]?.reason).toContain("没有校验和");
    expect(install).not.toHaveBeenCalled();
  });

  it("leaves an already-target row untouched", async () => {
    const { projectDir, service } = await workspace();
    await writeFile(
      join(projectDir, RUNTIME_LOCK_FILE),
      JSON.stringify({
        schema: RUNTIME_LOCK_SCHEMA,
        version: 1,
        generatedAt: "2026-12-11T00:00:00.000Z",
        runtimes: [{ id: "demo", adapter: "native", version: "1.2.3", sha256 }],
      }),
    );
    const result = await service.applyRuntimeLock({ cwd: projectDir, apply: true });
    expect(result.applied).toEqual([]);
    expect(result.skipped).toEqual([
      { runtimeId: "demo", version: "1.2.3", reason: "已是目标版本" },
    ]);
  });

  it("skips failures during install or switch and keeps the current version", async () => {
    const { projectDir, service } = await workspace(["1.2.3", "1.3.0"]);
    const lockPath = join(projectDir, RUNTIME_LOCK_FILE);
    const writeLock = async (version: string) =>
      writeFile(
        lockPath,
        JSON.stringify({
          schema: RUNTIME_LOCK_SCHEMA,
          version: 1,
          generatedAt: "2026-12-11T00:00:00.000Z",
          runtimes: [{ id: "demo", adapter: "native", version, sha256 }],
        }),
      );

    await writeLock("2.0.0");
    const install = vi
      .spyOn(service, "install")
      .mockRejectedValue(Object.assign(new Error("download failed"), { code: "E_DOWNLOAD" }));
    const failedInstall = await service.applyRuntimeLock({ cwd: projectDir, apply: true });
    expect(failedInstall.applied).toEqual([]);
    expect(failedInstall.skipped[0]?.reason).toContain("download failed");
    install.mockRestore();

    await writeLock("1.3.0");
    const use = vi
      .spyOn(service, "use")
      .mockRejectedValue(Object.assign(new Error("switch failed"), { code: "E_SWITCH" }));
    const failedSwitch = await service.applyRuntimeLock({ cwd: projectDir, apply: true });
    expect(failedSwitch.applied).toEqual([]);
    expect(failedSwitch.skipped[0]?.reason).toContain("switch failed");
    use.mockRestore();
    expect(await service.current("demo", "project")).toBe("1.2.3");
  });

  it("skips a checksum mismatch in non-strict apply and blocks a missing runtime in strict apply", async () => {
    const { projectDir, service } = await workspace();
    await service.exportRuntimeLock({ cwd: projectDir, write: true });
    const file = join(projectDir, RUNTIME_LOCK_FILE);
    const lock = parseRuntimeLock(await readFile(file, "utf8"));
    lock.runtimes[0]!.sha256 = "d".repeat(64);
    await writeFile(file, JSON.stringify(lock));
    const skipped = await service.applyRuntimeLock({ cwd: projectDir, apply: true });
    expect(skipped.applied).toEqual([]);
    expect(skipped.skipped[0]?.reason).toContain("不一致");

    await writeFile(
      file,
      JSON.stringify({
        schema: RUNTIME_LOCK_SCHEMA,
        version: 1,
        generatedAt: "2026-12-11T00:00:00.000Z",
        runtimes: [{ id: "ghost", adapter: "native", version: "1.0.0", sha256 }],
      }),
    );
    await expect(
      service.applyRuntimeLock({ cwd: projectDir, apply: true, strict: true }),
    ).rejects.toMatchObject({ code: "E_VERIFY_FAILED" });
  });
});
