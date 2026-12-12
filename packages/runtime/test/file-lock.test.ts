import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ErrorCode } from "dsh-env-core";
import { acquireFileLock, isLockStale, isProcessAlive, releaseFileLock } from "../src/file-lock.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function tempLock(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "dsh-env-lock-"));
  temporary.push(dir);
  return join(dir, "runtime.json.lock");
}

describe("cross-process file lock", () => {
  it("acquires, records the owner and releases idempotently", async () => {
    const path = await tempLock();
    const handle = await acquireFileLock(path);
    const owner = JSON.parse(await readFile(path, "utf8"));
    expect(owner.pid).toBe(process.pid);
    await handle.release();
    await handle.release();
    await expect(readFile(path, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("times out while another live owner holds it", async () => {
    const path = await tempLock();
    const handle = await acquireFileLock(path);
    try {
      await expect(
        acquireFileLock(path, { timeoutMs: 60, retryMs: 5, staleMs: 60_000 }),
      ).rejects.toMatchObject({ code: ErrorCode.stateLocked });
    } finally {
      await handle.release();
    }
  });

  it("breaks a lock whose owner is gone or whose file is ancient", async () => {
    const path = await tempLock();
    await writeFile(path, JSON.stringify({ pid: 999_999, at: 0 }));
    expect(isProcessAlive(999_999)).toBe(false);
    const handle = await acquireFileLock(path, { timeoutMs: 200 });
    await releaseFileLock(path);
    await handle.release();
  });

  it("steals a malformed or ancient lock instead of blocking forever", async () => {
    const path = await tempLock();
    await writeFile(path, "{not json");
    const handle = await acquireFileLock(path, { timeoutMs: 200, staleMs: 0 });
    await releaseFileLock(path);
    await handle.release();
  });

  it("treats a vanished lock file as stale", async () => {
    const path = await tempLock();
    await expect(isLockStale(path, 60_000)).resolves.toBe(true);
  });
});
