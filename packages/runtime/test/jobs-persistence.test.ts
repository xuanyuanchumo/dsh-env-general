import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { Config, EnvRuntimeService } from "../src/index.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

async function waitFor(assertion: () => Promise<boolean>, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await assertion()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("condition not met before timeout");
}

/** A background save can be mid-write; a missing file simply means "not yet". */
async function readSavedRuntime(
  dataDir: string,
): Promise<{ jobs?: { id: string; status: string; request?: unknown }[] } | undefined> {
  try {
    return JSON.parse(await readFile(join(dataDir, "runtime.json"), "utf8"));
  } catch (reason) {
    if ((reason as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw reason;
  }
}

describe("runtime job persistence", () => {
  it("restores a running job as interrupted and persists the correction", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-jobs-"));
    temporary.push(dataDir);
    await writeFile(
      join(dataDir, "runtime.json"),
      JSON.stringify({
        version: 1,
        sources: {},
        jobs: [
          {
            id: "install-old",
            kind: "install",
            label: "安装 node 22",
            status: "running",
            startedAt: 1,
          },
          {
            id: "install-done",
            kind: "install",
            label: "安装 node 20",
            status: "completed",
            result: { version: "20.0.0" },
            startedAt: 2,
            finishedAt: 3,
          },
        ],
      }),
    );

    const service = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, offline: true, runtimes: [] }),
    );
    await service.chosen();

    expect(service.jobGet("install-old")).toMatchObject({
      status: "interrupted",
      error: { code: "E_JOB_INTERRUPTED" },
    });
    expect(service.jobGet("install-done")).toMatchObject({ status: "completed" });
    await waitFor(async () => {
      const saved = await readSavedRuntime(dataDir);
      return Boolean(
        saved?.jobs?.some((job) => job.id === "install-old" && job.status === "interrupted"),
      );
    });
  }, 60_000);

  it("merges another host's job history instead of overwriting it", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-jobs-"));
    temporary.push(dataDir);
    const config = Config({ dataDir, offline: true, runtimes: [] });
    const second = new EnvRuntimeService(new Context(), config);
    await second.chosen();
    const first = new EnvRuntimeService(new Context(), config);
    await first.chosen();

    const firstId = first.installBackground("node", "0.0.0-first");
    await waitFor(async () => first.jobGet(firstId)?.status !== "running");
    const secondId = second.installBackground("node", "0.0.0-second");
    await waitFor(async () => second.jobGet(secondId)?.status !== "running");

    await waitFor(async () => {
      const saved = await readSavedRuntime(dataDir);
      const ids = (saved?.jobs ?? []).map((job) => job.id);
      return ids.includes(firstId) && ids.includes(secondId);
    });
  });

  it("reports a persistence failure without failing the job", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-jobs-"));
    temporary.push(dataDir);
    const service = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, offline: true, runtimes: [] }),
    );
    await service.chosen();
    // Replace the directory with a file so the next save cannot mkdir.
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await writeFile(dataDir, "not a directory");

    const id = service.installBackground("node", "0.0.0-offline");
    await waitFor(async () => service.jobGet(id)?.status !== "running");
    expect(service.jobGet(id)?.status).toBe("failed");
    await waitFor(async () => Boolean(service.persistenceWarning()));
    expect(service.persistenceWarning()).toContain("job history not saved");
  });

  it("attributes a failed save to configuration when configuration changed", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-jobs-config-"));
    temporary.push(dataDir);
    const service = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, offline: true, runtimes: [] }),
    );
    await service.chosen();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await writeFile(dataDir, "not a directory");

    await expect(service.setPathSettings({ sources: ["user"] })).rejects.toThrow();
    expect(service.persistenceWarning()).toContain(
      "runtime configuration and job history not saved",
    );
  });

  it("persists a failed background install for the next process", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-jobs-"));
    temporary.push(dataDir);
    const service = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, offline: true, runtimes: [] }),
    );
    await service.chosen();

    const id = service.installBackground("node", "0.0.0-offline");
    await waitFor(async () => service.jobGet(id)?.status !== "running");
    expect(service.jobGet(id)?.status).toBe("failed");

    await waitFor(async () => {
      const saved = await readSavedRuntime(dataDir);
      return Boolean(saved?.jobs?.some((job) => job.id === id));
    });
  });

  it("replays a failed install from its persisted request", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-jobs-"));
    temporary.push(dataDir);
    const service = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, offline: true, runtimes: [] }),
    );
    await service.chosen();

    const first = service.installBackground("node", "0.0.0-offline");
    await waitFor(async () => service.jobGet(first)?.status !== "running");
    expect(service.jobGet(first)?.request).toMatchObject({
      runtimeId: "node",
      version: "0.0.0-offline",
    });

    await waitFor(async () => {
      const saved = await readSavedRuntime(dataDir);
      return Boolean(saved?.jobs?.some((job) => job.request));
    });

    const retried = service.jobRetry(first);
    expect(retried).not.toBe(first);
    await waitFor(async () => service.jobGet(retried)?.status !== "running");
    expect(service.jobGet(retried)?.status).toBe("failed");

    expect(() => service.jobRetry("missing")).toThrow(/unknown job/u);
    const running = service.installBackground("node", "0.0.0-offline");
    expect(() => service.jobRetry(running)).toThrow(/only failed or interrupted/u);
    service.jobCancel(running);
  });

  it("refuses to retry a job whose request was not recorded", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-jobs-"));
    temporary.push(dataDir);
    const first = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, offline: true, runtimes: [] }),
    );
    await first.chosen();

    const id = first.installBackground("node", "0.0.0-offline");
    await waitFor(async () => first.jobGet(id)?.status !== "running");
    await waitFor(async () => {
      const saved = await readSavedRuntime(dataDir);
      return Boolean(saved?.jobs?.some((job) => job.id === id));
    });

    const doc = JSON.parse(await readFile(join(dataDir, "runtime.json"), "utf8"));
    for (const job of doc.jobs) delete job.request;
    // Use a fresh data directory: the first service may still have a queued
    // save that would restore the request into the original runtime.json.
    const secondDir = await mkdtemp(join(tmpdir(), "dsh-env-jobs-no-request-"));
    temporary.push(secondDir);
    await writeFile(join(secondDir, "runtime.json"), JSON.stringify(doc));

    const second = new EnvRuntimeService(
      new Context(),
      Config({ dataDir: secondDir, offline: true, runtimes: [] }),
    );
    await second.chosen();
    expect(() => second.jobRetry(id)).toThrow(/no install request/u);
  });

  it("sees a job started by another process without restarting", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-live-"));
    temporary.push(dataDir);
    const first = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, offline: true, runtimes: [] }),
    );
    await first.chosen();
    const second = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, offline: true, runtimes: [] }),
    );
    await second.chosen();

    const id = first.installBackground("node", "0.0.0-offline");
    await waitFor(async () => second.jobList().some((job) => job.id === id));
    await waitFor(async () => second.jobGet(id)?.status === "failed");
    expect(second.jobCancel(id)).toBe(false);
  }, 60_000);

  it("retries a failed save after the path recovers", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-retry-"));
    temporary.push(dataDir);
    const service = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, offline: true, runtimes: [] }),
    );
    await service.chosen();

    // Replace the directory with a file so every save fails until restored.
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await writeFile(dataDir, "blocked");
    const id = service.installBackground("node", "0.0.0-offline");
    await waitFor(async () => Boolean(service.persistenceWarning()));
    await waitFor(async () => service.jobGet(id)?.status !== "running");

    await rm(dataDir, { force: true });
    await mkdir(dataDir, { recursive: true });
    await waitFor(async () => {
      try {
        await readFile(join(dataDir, "runtime.json"), "utf8");
        return service.persistenceWarning() === undefined;
      } catch {
        return false;
      }
    });
    expect(service.persistenceWarning()).toBeUndefined();
  }, 60_000);
});
