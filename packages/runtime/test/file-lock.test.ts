import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ErrorCode } from "dsh-env-core";
import { acquireFileLock, isLockStale, isProcessAlive, releaseFileLock } from "../src/file-lock.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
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

  it("does not delete a lock that another owner acquired after a takeover", async () => {
    const path = await tempLock();
    const handle = await acquireFileLock(path);
    const foreign = { pid: process.pid, at: Date.now(), nonce: "foreign-owner" };
    await writeFile(path, JSON.stringify(foreign));
    await handle.release();
    // The late release must leave the new owner's lock in place.
    await expect(readFile(path, "utf8")).resolves.toContain("foreign-owner");
  });

  it("fails with stateLocked instead of spinning when a stale lock cannot be removed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-lock-"));
    temporary.push(dir);
    // A directory cannot be renamed over or deleted like a file: `open(..., "wx")`
    // reports EEXIST and `unlink` fails, which is the "stale but undeletable"
    // case that used to retry without any delay or deadline check.
    const path = join(dir, "blocked.lock");
    await mkdir(path);
    await utimes(path, 0, 0);
    const started = Date.now();
    await expect(
      acquireFileLock(path, { timeoutMs: 80, retryMs: 5, staleMs: 10 }),
    ).rejects.toMatchObject({ code: ErrorCode.stateLocked });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("surfaces a non-EEXIST open error instead of retrying", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-lock-"));
    temporary.push(dir);
    await expect(
      acquireFileLock(join(dir, "missing", "runtime.json.lock"), { timeoutMs: 50, retryMs: 5 }),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("propagates a release failure that is not ENOENT", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-lock-"));
    temporary.push(dir);
    const path = join(dir, "directory.lock");
    await mkdir(path);
    await expect(releaseFileLock(path)).rejects.toMatchObject({
      code: expect.stringMatching(/^(EPERM|EISDIR|EBUSY)$/u),
    });
  });
});
