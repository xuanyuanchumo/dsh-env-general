import { access, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { keyId } from "dsh-env-core";
import { Config, EnvRuntimeService, apply } from "../src/index.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

function baseConfig(dataDir: string, root: string) {
  return Config({
    dataDir,
    offline: true,
    runtimes: [
      {
        id: "go",
        displayName: "Go",
        adapter: "native",
        envKey: "DSH_GO_HOME",
        root,
        binSubdir: "bin",
        exe: "go",
        versionArgs: ["version"],
        sources: [],
      },
    ],
  });
}

describe("runtime apply and validation", () => {
  it("mounts the service through the plugin apply hook", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-apply-"));
    temporary.push(dataDir);
    const ctx = new Context();
    ctx.provide("envCore", {} as never);
    apply(ctx, baseConfig(dataDir, join(dataDir, "runtimes", "go")));
    expect(ctx.get("envRuntime")).toBeInstanceOf(EnvRuntimeService);
  });

  it("reads vendor-style Java version directories through the family parser", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-jdk-name-"));
    temporary.push(dataDir);
    const root = join(dataDir, "jdk");
    const exe = process.platform === "win32" ? "java.exe" : "java";
    await mkdir(join(root, "jdk-17", "bin"), { recursive: true });
    await writeFile(join(root, "jdk-17", "bin", exe), "");
    const ctx = new Context();
    ctx.provide("envCore", {} as never);
    const config = Config({
      dataDir,
      offline: true,
      runtimes: [
        {
          id: "java",
          displayName: "Java",
          adapter: "native",
          envKey: "JAVA_HOME",
          root,
          binSubdir: "bin",
          exe,
          versionArgs: ["-version"],
          sources: [],
          probeUnknown: false,
        },
      ],
    });
    const service = new EnvRuntimeService(ctx, config);
    const row = (await service.list()).find((item) => item.id === "java");
    expect(row?.installed).toEqual(["17.0.0"]);
  });

  it("adds and removes read-only install roots for a built-in native family", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-extra-root-"));
    temporary.push(dataDir);
    const root = join(dataDir, "runtimes", "go");
    const extra = join(dataDir, "vendor-go");
    const exe = "go";
    await mkdir(join(root, "1.24.0", "bin"), { recursive: true });
    await mkdir(join(extra, "1.23.0", "bin"), { recursive: true });
    await writeFile(join(root, "1.24.0", "bin", exe), "");
    await writeFile(join(extra, "1.23.0", "bin", exe), "");
    const ctx = new Context();
    ctx.provide("envCore", { ledger: async () => ({ managed: {} }) } as never);
    const service = new EnvRuntimeService(ctx, baseConfig(dataDir, root));

    const added = await service.addInstallRoot("go", extra);
    expect(added.extraRoots).toEqual([extra]);
    expect(added.installed).toEqual(["1.24.0", "1.23.0"]);
    await expect(service.addInstallRoot("go", extra)).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(service.removeInstallRoot("go", root)).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });

    const removed = await service.removeInstallRoot("go", extra);
    expect(removed.extraRoots).toEqual([]);
    expect(removed.installed).toEqual(["1.24.0"]);
  });

  it("rejects invalid custom runtime specs", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-add-"));
    temporary.push(dataDir);
    const ctx = new Context();
    ctx.provide("envCore", {} as never);
    const config = baseConfig(dataDir, join(dataDir, "runtimes", "go"));
    const service = new EnvRuntimeService(ctx, config);
    const valid = {
      id: "deno",
      displayName: "Deno",
      adapter: "native" as const,
      envKey: "DSH_DENO_HOME",
      root: join(dataDir, "runtimes", "deno"),
      binSubdir: "",
      exe: "deno",
      versionArgs: ["--version"],
      sources: [],
    };

    await expect(service.addRuntime({ ...valid, id: "Deno" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(service.addRuntime({ ...valid, id: "go" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(service.addRuntime({ ...valid, envKey: "" })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(service.addRuntime({ ...valid, versionArgs: [] })).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await expect(
      service.addRuntime({
        ...valid,
        env: [{ key: "PATH", value: "shadow" }],
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      service.addRuntime({
        ...valid,
        env: [
          { key: "DSH_DENO_HOME", value: "{home}" },
          { key: "DENO_HOME", value: "{home}" },
        ],
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
  });

  it("forgets a custom family only after acknowledging installed versions", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-forget-"));
    temporary.push(dataDir);
    const root = join(dataDir, "runtimes", "deno");
    await mkdir(join(root, "1.0.0"), { recursive: true });
    await writeFile(join(root, "1.0.0", "deno"), "");

    const ctx = new Context();
    ctx.provide("envCore", {} as never);
    const service = new EnvRuntimeService(
      ctx,
      baseConfig(dataDir, join(dataDir, "runtimes", "go")),
    );
    const view = await service.addRuntime({
      id: "deno",
      displayName: "Deno",
      adapter: "native",
      envKey: "DSH_DENO_HOME",
      root,
      binSubdir: "",
      exe: "deno",
      versionArgs: ["--version"],
      sources: [],
    });
    expect(view.custom).toBe(true);
    expect(view.nativeRoot).toBe(root);
    expect(view.adapterRoot).toBeUndefined();
    expect(view.nativeInstalled).toEqual(["1.0.0"]);
    expect(view.adapterSetting).toBe("native");
    expect(view.extraRoots).toEqual([]);

    await expect(service.removeRuntime("deno")).rejects.toMatchObject({
      code: "E_STATE_INCONSISTENT",
    });
    await expect(service.removeRuntime("deno", { force: true })).resolves.toEqual({
      runtimeId: "deno",
      removed: true,
    });
    await expect(service.removeRuntime("go")).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
  });

  it("rejects unsafe or missing versions before touching disk", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-version-"));
    temporary.push(dataDir);
    const ctx = new Context();
    ctx.provide("envCore", {} as never);
    const service = new EnvRuntimeService(
      ctx,
      baseConfig(dataDir, join(dataDir, "runtimes", "go")),
    );

    await expect(service.use("go", "../evil", "project")).rejects.toMatchObject({
      code: "E_VERSION_NOT_FOUND",
    });
    await expect(service.remove("go", "../evil")).rejects.toMatchObject({
      code: "E_VERSION_NOT_FOUND",
    });
    await expect(service.remove("go", "9.9.9")).rejects.toMatchObject({
      code: "E_VERSION_NOT_FOUND",
    });
  });

  it("recognizes versions in additional install roots and keeps them read-only by default", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-roots-"));
    temporary.push(dataDir);
    const primary = join(dataDir, "runtimes", "go");
    const vendor = join(dataDir, "vendor", "go");
    await mkdir(join(primary, "1.24.0", "bin"), { recursive: true });
    await mkdir(join(vendor, "1.23.0", "bin"), { recursive: true });
    await writeFile(join(primary, "1.24.0", "bin", "go"), "");
    await writeFile(join(vendor, "1.23.0", "bin", "go"), "");

    const ctx = new Context();
    ctx.provide("envCore", {} as never);
    const config = Config({
      dataDir,
      offline: true,
      runtimes: [
        {
          id: "go",
          displayName: "Go",
          adapter: "native",
          envKey: "DSH_GO_HOME",
          root: primary,
          installRoots: [vendor],
          binSubdir: "bin",
          exe: "go",
          versionArgs: ["version"],
          sources: [],
        },
      ],
    });
    const service = new EnvRuntimeService(ctx, config);
    const spec = service.spec("go");
    expect(await service.installedVersions(spec)).toEqual(["1.24.0", "1.23.0"]);
    expect(await service.versionPath(spec, "1.23.0")).toBe(join(vendor, "1.23.0"));
    const versions = await service.versions("go");
    expect(versions.versions.find((row) => row.version === "1.23.0")?.external).toBe(true);
    await expect(service.remove("go", "1.23.0")).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    await service.remove("go", "1.23.0", { allowExternal: true });
    await expect(access(join(vendor, "1.23.0"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("writes auxiliary variables together with the home and PATH", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-env-"));
    temporary.push(dataDir);
    const root = join(dataDir, "runtimes", "go");
    const versionRoot = join(root, "1.24.0");
    await mkdir(join(versionRoot, "bin"), { recursive: true });
    await writeFile(join(versionRoot, "bin", "go"), "");

    const ctx = new Context();
    const captured: { values?: Record<string, string> } = {};
    ctx.provide("envCore", {
      ledger: async () => ({ managed: {} }),
      resolve: async () => ({ values: { [keyId("PATH")]: { value: "" } } }),
      planBatch: async (_scope: string, values: Record<string, string>) => {
        captured.values = values;
        return { id: "plan-1", scope: "project", baseRevision: 0 };
      },
      apply: async () => ({ scope: "project", revision: 1, applied: 1, skipped: 0, diff: [] }),
    } as never);

    const config = Config({
      dataDir,
      offline: true,
      runtimes: [
        {
          id: "go",
          displayName: "Go",
          adapter: "native",
          envKey: "DSH_GO_HOME",
          root,
          binSubdir: "bin",
          exe: "go",
          versionArgs: ["version"],
          sources: [],
          env: [
            { key: "GOROOT", value: "{home}" },
            { key: "GO_BUILD_FLAGS", value: "-mod=readonly-{version}" },
          ],
        },
      ],
    });
    const service = new EnvRuntimeService(ctx, config);
    await service.use("go", "1.24.0", "project");
    expect(captured.values?.GOROOT).toBe(versionRoot);
    expect(captured.values?.GO_BUILD_FLAGS).toBe("-mod=readonly-1.24.0");
    expect(captured.values?.DSH_GO_HOME).toBe(versionRoot);
  });

  it("persists built-in native root overrides and rejects adapter-owned roots", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-override-"));
    temporary.push(dataDir);
    const primary = join(dataDir, "runtimes", "go");
    const alternative = join(dataDir, "sdk", "go");
    const ctx = new Context();
    ctx.provide("envCore", {} as never);
    const service = new EnvRuntimeService(
      ctx,
      Config({
        dataDir,
        offline: true,
        runtimes: [
          {
            id: "go",
            displayName: "Go",
            adapter: "native",
            envKey: "DSH_GO_HOME",
            root: primary,
            binSubdir: "bin",
            exe: "go",
            versionArgs: ["version"],
            sources: [],
          },
          {
            id: "node",
            displayName: "Node",
            adapter: "nvm",
            envKey: "DSH_NODE_HOME",
            root: join(dataDir, "runtimes", "node"),
            binSubdir: "",
            exe: "node",
            versionArgs: ["--version"],
            sources: [],
          },
        ],
      }),
    );

    const changed = await service.setInstallRoot("go", alternative);
    expect(changed.root).toBe(alternative);
    expect(changed.rootOverride).toBe(alternative);
    expect(service.spec("go").root).toBe(alternative);
    expect(service.config.runtimes[0]!.root).toBe(primary);

    const restored = await service.setInstallRoot("go", null);
    expect(restored.root).toBe(primary);
    expect(restored.rootOverride).toBeUndefined();

    await expect(service.setInstallRoot("node", alternative)).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
  }, 15_000);
});
