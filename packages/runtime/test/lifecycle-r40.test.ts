import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { Config, EnvRuntimeService, RuntimeJobs, apply } from "../src/index.js";
import type { RuntimeSpec } from "../src/types.js";

const temporary: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

async function dataDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

function runtime(overrides: Partial<RuntimeSpec> = {}): RuntimeSpec {
  return {
    id: "go",
    displayName: "Go",
    adapter: "native",
    envKey: "GO_HOME",
    root: "",
    binSubdir: "bin",
    exe: "go",
    versionArgs: ["version"],
    sources: [],
    ...overrides,
  } as RuntimeSpec;
}

function serviceWith(dir: string, runtimes: RuntimeSpec[]) {
  const ctx = new Context();
  ctx.provide("envCore", {
    ledger: async () => ({ managed: {} }),
    resolve: async () => ({ values: {} }),
  } as never);
  return new EnvRuntimeService(ctx, Config({ dataDir: dir, offline: true, runtimes }));
}

describe("R40 runtime job shutdown", () => {
  it("interrupts owned running jobs and ignores late runner settlement", async () => {
    const jobs = new RuntimeJobs();
    let signal: AbortSignal | undefined;
    const id = jobs.start("install", "install go", (context) => {
      signal = context.signal;
      context.progress("downloading");
      return new Promise((_resolve, reject) => {
        context.signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    });
    expect(jobs.get(id)?.status).toBe("running");

    expect(jobs.shutdown("plugin unloaded")).toBe(1);
    expect(signal?.aborted).toBe(true);
    const interrupted = jobs.get(id);
    expect(interrupted?.status).toBe("interrupted");
    expect(interrupted?.error).toEqual({ code: "E_JOB_INTERRUPTED", message: "plugin unloaded" });
    expect(interrupted?.logTail?.at(-1)).toContain("interrupted: plugin unloaded");

    // Let the rejected runner settle: the interrupted projection must survive.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(jobs.get(id)?.status).toBe("interrupted");
    expect(jobs.get(id)?.error?.code).toBe("E_JOB_INTERRUPTED");
    expect(jobs.shutdown()).toBe(0);
  });

  it("leaves restored foreign jobs alone", () => {
    const jobs = new RuntimeJobs();
    jobs.restore(
      [
        {
          id: "install-foreign",
          kind: "install",
          label: "foreign install",
          status: "running",
          startedAt: Date.now(),
          ownerPid: process.pid + 100_000,
        },
      ],
      { isAlive: () => true },
    );
    expect(jobs.get("install-foreign")?.status).toBe("running");
    expect(jobs.shutdown()).toBe(0);
    expect(jobs.get("install-foreign")?.status).toBe("running");
  });
});

describe("R40 runtime service disposal", () => {
  it("cancels retries, interrupts jobs, is idempotent and refuses late saves", async () => {
    const dir = await dataDir("dsh-env-dispose-");
    const service = serviceWith(dir, [runtime({ root: join(dir, "go") })]);
    await service.list();
    const internals = service as unknown as {
      saveRetryTimer?: ReturnType<typeof setTimeout>;
      saveRetryEpoch: number;
      jobs: RuntimeJobs;
      saveDoc(): Promise<void>;
    };
    const timer = setTimeout(() => undefined, 60_000);
    timer.unref?.();
    internals.saveRetryTimer = timer;
    const shutdown = vi.spyOn(internals.jobs, "shutdown");

    service.dispose();
    expect(internals.saveRetryTimer).toBeUndefined();
    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(shutdown).toHaveBeenCalledWith("plugin unloaded");
    const epoch = internals.saveRetryEpoch;

    service.dispose();
    expect(internals.saveRetryEpoch).toBe(epoch);
    expect(shutdown).toHaveBeenCalledTimes(1);

    await expect(internals.saveDoc()).rejects.toMatchObject({ code: "E_ABORTED" });
    await expect(service.select(["go"])).rejects.toMatchObject({ code: "E_ABORTED" });
    expect(await readdir(dir)).not.toContain("runtime.json");
  });

  it("wires service disposal through the plugin apply fiber", async () => {
    const dir = await dataDir("dsh-env-fiber-");
    const ctx = new Context();
    ctx.provide("envCore", {} as never);
    apply(
      ctx,
      Config({ dataDir: dir, offline: true, runtimes: [runtime({ root: join(dir, "go") })] }),
    );
    const service = ctx.get("envRuntime") as EnvRuntimeService;
    expect(service).toBeInstanceOf(EnvRuntimeService);
    const dispose = vi.spyOn(service, "dispose");

    await ctx.fiber.dispose();

    expect(dispose).toHaveBeenCalledTimes(1);
    await expect(
      (service as unknown as { saveDoc(): Promise<void> }).saveDoc(),
    ).rejects.toMatchObject({ code: "E_ABORTED" });
  });

  it("removes the temporary document when publishing fails", async () => {
    const dir = await dataDir("dsh-env-tmp-clean-");
    const service = serviceWith(dir, [runtime({ root: join(dir, "go") })]);
    await service.list();
    // A directory at the target path lets the temp file be written but makes
    // the atomic rename fail on every platform.
    await mkdir(join(dir, "runtime.json"));
    try {
      await expect(service.select(["go"])).rejects.toThrow();
      expect((await readdir(dir)).filter((name) => name.includes(".tmp-"))).toEqual([]);
      expect(service.persistenceWarning()).toContain("not saved");
    } finally {
      service.dispose();
      await rm(join(dir, "runtime.json"), { recursive: true, force: true });
    }
  });

  it("does not emit unhandledRejection for a corrupt runtime document", async () => {
    const dir = await dataDir("dsh-env-corrupt-r40-");
    await writeFile(join(dir, "runtime.json"), "{broken");
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const service = serviceWith(dir, [runtime({ root: join(dir, "go") })]);
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(unhandled).toEqual([]);
      await expect(service.list()).rejects.toThrow(SyntaxError);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
});
