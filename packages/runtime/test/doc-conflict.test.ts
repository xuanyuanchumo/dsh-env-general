import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

  it("reports field-level values and adopts the disk side on request", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-conflict-fields-"));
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
    let conflict: unknown;
    try {
      await first.addSource("node", source("mirror", "https://example.test/a.json"));
    } catch (error) {
      conflict = error;
    }
    const details = (conflict as { details?: { conflicts?: Array<Record<string, string>> } })
      .details;
    expect(details?.conflicts).toHaveLength(1);
    expect(details?.conflicts?.[0]?.path).toContain("sources.node[mirror]");
    expect(details?.conflicts?.[0]?.mine).toContain("a.json");
    expect(details?.conflicts?.[0]?.disk).toContain("b.json");

    const path = details!.conflicts![0]!.path!;
    await expect(first.resolveConfigConflict({})).rejects.toMatchObject({
      code: ErrorCode.stateInconsistent,
      details: { conflicts: [expect.objectContaining({ path })] },
    });
    await first.resolveConfigConflict({ [path]: "disk" });
    const saved = await readSources(dataDir);
    expect(saved).toContain("b.json");
    expect(saved).not.toContain("a.json");
  });

  it("can keep the in-memory side of a field-level conflict", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-conflict-mine-"));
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
    let conflict: unknown;
    try {
      await first.addSource("node", source("mirror", "https://example.test/a.json"));
    } catch (error) {
      conflict = error;
    }
    const path = (conflict as { details?: { conflicts?: Array<{ path: string }> } }).details
      ?.conflicts?.[0]?.path;
    expect(path).toBeTruthy();

    await first.resolveConfigConflict({ [path!]: "mine" });
    const saved = await readSources(dataDir);
    expect(saved).toContain("a.json");
    expect(saved).not.toContain("b.json");
  });

  it("reports an unavailable disk document for both conflict actions", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-conflict-missing-"));
    temporary.push(dataDir);
    const service = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, offline: true, runtimes: [] }),
    );
    await service.chosen();
    await expect(service.resolveConfigConflict({})).rejects.toMatchObject({
      code: ErrorCode.stateInconsistent,
    });
    await expect(service.discardConfigChanges()).rejects.toMatchObject({
      code: ErrorCode.stateInconsistent,
    });
  });

  it("cancels pending save retries before either conflict action", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-conflict-retry-"));
    temporary.push(dataDir);
    const service = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, offline: true, runtimes: [] }),
    );
    await service.chosen();

    // Block the data directory so installs keep a retry timer alive.
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await writeFile(dataDir, "blocked");
    service.installBackground("node", "0.0.0-offline");
    await waitFor(async () => Boolean(service.persistenceWarning()));
    await expect(service.resolveConfigConflict({})).rejects.toBeInstanceOf(Error);

    await rm(dataDir, { force: true });
    await mkdir(dataDir, { recursive: true });
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await writeFile(dataDir, "blocked");
    service.installBackground("node", "0.0.0-offline");
    await waitFor(async () => Boolean(service.persistenceWarning()));
    await expect(service.discardConfigChanges()).rejects.toBeInstanceOf(Error);
  }, 60_000);

  it("discards rejected in-memory changes and keeps later writes mergeable", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-conflict-discard-"));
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
    await first.discardConfigChanges();
    await first.addSource("node", source("mirror-c"));

    const saved = await readSources(dataDir);
    expect(saved).toContain("b.json");
    expect(saved).toContain("mirror-c");
    expect(saved).not.toContain("a.json");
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
