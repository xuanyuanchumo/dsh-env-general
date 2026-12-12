import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { ErrorCode } from "dsh-env-core";
import { Config, EnvRuntimeService } from "../src/index.js";
import { acquireFileLock } from "../src/file-lock.js";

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

function source(id: string, url = `https://example.test/${id}.json`) {
  return {
    id,
    kind: "custom" as const,
    url,
    format: "json" as const,
  };
}

async function readSources(dataDir: string): Promise<string> {
  const doc = JSON.parse(await readFile(join(dataDir, "runtime.json"), "utf8"));
  return JSON.stringify(doc.sources);
}

describe("runtime document configuration conflicts", () => {
  it("refuses to overwrite a configuration changed by another window", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-conflict-"));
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

    await second.addSource("node", source("mirror", "https://example.test/b.json"));
    await expect(
      first.addSource("node", source("mirror", "https://example.test/a.json")),
    ).rejects.toMatchObject({
      code: ErrorCode.stateInconsistent,
    });

    const saved = await readSources(dataDir);
    expect(saved).toContain("b.json");
    expect(saved).not.toContain("a.json");

    // A configuration conflict is not retried automatically: the same document
    // would conflict forever, so only a reload can resolve it.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(await readSources(dataDir)).not.toContain("a.json");
  });

  it("merges different sources added to the same runtime", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-merge-sources-"));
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

    await first.addSource("node", source("mirror-a"));
    await second.addSource("node", source("mirror-b"));

    const saved = await readSources(dataDir);
    expect(saved).toContain("mirror-a");
    expect(saved).toContain("mirror-b");
  });

  it("adopts another window's configuration when only job history is saved", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-adopt-"));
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

    await second.addSource("node", source("mirror-b"));
    const id = first.installBackground("node", "0.0.0-offline");
    await waitFor(async () => first.jobGet(id)?.status !== "running");

    expect(await readSources(dataDir)).toContain("mirror-b");
  });

  it("merges non-overlapping configuration changes from two windows", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-merge-"));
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

    await first.addSource("node", source("mirror-a"));
    await second.addSource("python", source("mirror-b"));

    const doc = JSON.parse(await readFile(join(dataDir, "runtime.json"), "utf8"));
    expect(JSON.stringify(doc.sources.node)).toContain("mirror-a");
    expect(JSON.stringify(doc.sources.python)).toContain("mirror-b");
  });

  it("honors configured lock timeout and retry interval", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-lock-config-"));
    temporary.push(dataDir);
    const service = new EnvRuntimeService(
      new Context(),
      Config({
        dataDir,
        offline: true,
        runtimes: [],
        lockTimeoutMs: 40,
        lockRetryMs: 5,
      }),
    );
    await service.chosen();
    const lock = await acquireFileLock(join(dataDir, "runtime.json.lock"));
    try {
      await expect(service.addSource("node", source("blocked"))).rejects.toMatchObject({
        code: ErrorCode.stateLocked,
      });
    } finally {
      await lock.release();
    }
  });

  it("keeps primitive arrays conservative when both windows replace them", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-merge-selected-"));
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

    await first.setPathSettings({ sources: ["user"] });
    await expect(second.setPathSettings({ sources: ["sys"] })).rejects.toMatchObject({
      code: ErrorCode.stateInconsistent,
    });

    const doc = JSON.parse(await readFile(join(dataDir, "runtime.json"), "utf8"));
    expect(doc.pathScan.sources).toEqual(["user"]);
  });

  it("saves normally after reloading the merged configuration", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-reload-"));
    temporary.push(dataDir);
    const first = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, offline: true, runtimes: [] }),
    );
    await first.chosen();
    await first.addSource("node", source("mirror-b"));

    const second = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, offline: true, runtimes: [] }),
    );
    await second.chosen();
    await second.addSource("node", source("mirror-a"));

    const saved = await readSources(dataDir);
    expect(saved).toContain("mirror-b");
    expect(saved).toContain("mirror-a");
  });
});
