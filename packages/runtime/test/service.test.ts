import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { keyId } from "dsh-env-core";
import { Config, EnvRuntimeService } from "../src/index.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

describe("runtime service activation", () => {
  it("prepends the executable directory, not just the version root", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-rt-"));
    temporary.push(dataDir);
    const root = join(dataDir, "runtimes", "go");
    const versionRoot = join(root, "1.24.0");
    await mkdir(join(versionRoot, "bin"), { recursive: true });
    await writeFile(join(versionRoot, "bin", "go"), "");

    // The service reads the peer through ctx.get('envCore').
    const ctx = new Context();
    const captured: { values?: Record<string, string>; managed?: Record<string, string> } = {};
    ctx.provide("envCore", {
      ledger: async () => ({ managed: {} }),
      resolve: async () => ({ values: { [keyId("PATH")]: { value: "/usr/bin" } } }),
      planBatch: async (
        _scope: string,
        values: Record<string, string>,
        options: { managed?: Record<string, string> },
      ) => {
        captured.values = values;
        captured.managed = options.managed;
        return { id: "plan-1" };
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
        },
      ],
    });
    const service = new EnvRuntimeService(ctx, config);

    await service.use("go", "1.24.0", "project");

    expect(captured.values?.DSH_GO_HOME).toBe(versionRoot);
    // PATH carries the variable reference, not the absolute install directory.
    const head = captured.values?.PATH?.split(process.platform === "win32" ? ";" : ":")[0];
    expect(head).toBe(process.platform === "win32" ? "%DSH_GO_HOME%\\bin" : "$DSH_GO_HOME/bin");
    expect(captured.managed).toEqual({ go: versionRoot });
  });

  it("lists Gradle as a built-in family and reads its version directories", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-rt-gradle-"));
    temporary.push(dataDir);
    const root = join(dataDir, "runtimes", "gradle");
    const exe = process.platform === "win32" ? "gradle.bat" : "gradle";
    await mkdir(join(root, "gradle-8.14.2", "bin"), { recursive: true });
    await writeFile(join(root, "gradle-8.14.2", "bin", exe), "");

    const ctx = new Context();
    ctx.provide("envCore", { ledger: async () => ({ managed: {} }) } as never);
    const service = new EnvRuntimeService(ctx, Config({ dataDir, offline: true, runtimes: [] }));
    const row = (await service.list()).find((item) => item.id === "gradle");
    expect(row).toMatchObject({
      envKey: "GRADLE_HOME",
      adapter: "native",
      installed: ["8.14.2"],
      root,
    });
  });

  it("persists a user-selected runtime set without installing anything", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-select-"));
    temporary.push(dataDir);
    const ctx = new Context();
    ctx.provide("envCore", {
      ledger: async () => ({ managed: {} }),
      resolve: async () => ({ values: { [keyId("PATH")]: { value: "/usr/bin" } } }),
    } as never);
    const config = Config({
      dataDir,
      offline: true,
      runtimes: [
        {
          id: "node",
          displayName: "Node.js",
          adapter: "native",
          envKey: "DSH_NODE_HOME",
          root: join(dataDir, "runtimes", "node"),
          binSubdir: "",
          exe: "node",
          versionArgs: ["--version"],
          sources: [],
        },
        {
          id: "python",
          displayName: "Python",
          adapter: "native",
          envKey: "DSH_PYTHON_HOME",
          root: join(dataDir, "runtimes", "python"),
          binSubdir: "",
          exe: "python",
          versionArgs: ["--version"],
          sources: [],
        },
      ],
    });
    const service = new EnvRuntimeService(ctx, config);

    expect(await service.chosen()).toEqual(["node", "python"]);
    const rows = await service.select(["python"]);
    expect(rows.map((row) => [row.id, row.selected])).toEqual([
      ["node", false],
      ["python", true],
    ]);
    expect(await service.chosen()).toEqual(["python"]);
    expect(service.jobList()).toEqual([]);
    await expect(service.select(["missing"])).rejects.toMatchObject({
      code: "E_VERSION_NOT_FOUND",
    });
  });

  it("pins a runtime and blocks switching until unlocked or forced", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-lock-"));
    temporary.push(dataDir);
    const root = join(dataDir, "runtimes", "go");
    await mkdir(join(root, "1.24.0", "bin"), { recursive: true });
    await writeFile(join(root, "1.24.0", "bin", "go"), "");

    const ctx = new Context();
    ctx.provide("envCore", {
      ledger: async () => ({ managed: {} }),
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
        },
      ],
    });
    const service = new EnvRuntimeService(ctx, config);

    await service.lockVersion("go", "1.24.0");
    expect((await service.list())[0]?.locked).toBe("1.24.0");
    await expect(service.use("go", "1.23.0", "project")).rejects.toMatchObject({
      code: "E_VERSION_LOCKED",
    });
    await expect(service.remove("go", "1.24.0")).rejects.toMatchObject({
      code: "E_VERSION_LOCKED",
    });

    await service.lockVersion("go", null);
    await expect(service.use("go", "1.23.0", "project")).rejects.toMatchObject({
      code: "E_VERSION_NOT_FOUND",
    });
  });

  it("reports runtime health and audits background job failures through envCore", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-rt-health-"));
    temporary.push(dataDir);
    const ctx = new Context();
    const failures: unknown[] = [];
    ctx.provide("envCore", {
      ledger: async () => ({ managed: {} }),
      recordFailure: (input: unknown) => failures.push(input),
    } as never);
    const service = new EnvRuntimeService(ctx, Config({ dataDir, offline: true, runtimes: [] }));
    const empty = service.healthSnapshot();
    expect(empty).toMatchObject({
      status: "ok",
      jobs: { total: 0, running: 0, failed: 0, interrupted: 0 },
    });

    const jobs = (
      service as unknown as {
        jobs: {
          start(
            kind: "install",
            label: string,
            runner: (context: { progress(line: string): void }) => Promise<unknown>,
            request?: { runtimeId?: string; version?: string },
          ): string;
          wait(id: string): Promise<unknown>;
        };
      }
    ).jobs;
    const id = jobs.start(
      "install",
      "offline install",
      async () => {
        throw Object.assign(new Error("network unreachable"), { code: "E_NETWORK" });
      },
      { runtimeId: "node", version: "22.0.0" },
    );
    await jobs.wait(id);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      source: "runtime-job",
      op: "job:install",
      code: "E_NETWORK",
      keys: ["node", "22.0.0"],
    });
    expect(service.healthSnapshot()).toMatchObject({
      status: "ok",
      jobs: { total: 1, running: 0, failed: 1, interrupted: 0 },
    });

    (service as unknown as { persistenceFailure?: string }).persistenceFailure =
      "disk full token=secret-value";
    const degraded = service.healthSnapshot();
    expect(degraded.status).toBe("degraded");
    expect(degraded.persistenceFailure).toContain("token=[redacted]");
    expect(degraded.persistenceFailure).not.toContain("secret-value");
  });
});
