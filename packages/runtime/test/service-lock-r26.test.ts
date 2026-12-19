import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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

type LockProbe = {
  locks: Map<string, Promise<unknown>>;
  lock<T>(key: string, task: () => Promise<T>): Promise<T>;
};

async function serviceWithLocks(): Promise<LockProbe> {
  const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-lockmap-"));
  temporary.push(dataDir);
  const service = new EnvRuntimeService(
    new Context(),
    Config({ dataDir, offline: true, runtimes: [] }),
  );
  await service.chosen();
  return service as unknown as LockProbe;
}

describe("runtime service in-process lock map", () => {
  it("releases its slot once the last queued task settles", async () => {
    const service = await serviceWithLocks();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = service.lock("doc-save", async () => {
      await gate;
      return 1;
    });
    const second = service.lock("doc-save", async () => 2);
    expect(service.locks.size).toBe(1);
    release();
    await expect(first).resolves.toBe(1);
    await expect(second).resolves.toBe(2);
    await vi.waitFor(() => expect(service.locks.size).toBe(0));
  });

  it("releases the slot after a failed task before running the next one", async () => {
    const service = await serviceWithLocks();
    const order: string[] = [];
    const failed = service.lock("node@22", async () => {
      order.push("first");
      throw new Error("boom");
    });
    const next = service.lock("node@22", async () => {
      order.push("second");
      return "ok";
    });
    await expect(failed).rejects.toThrow("boom");
    await expect(next).resolves.toBe("ok");
    expect(order).toEqual(["first", "second"]);
    await vi.waitFor(() => expect(service.locks.size).toBe(0));
  });
});
