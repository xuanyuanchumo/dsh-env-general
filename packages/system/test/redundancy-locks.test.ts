import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, utimes, writeFile } from "node:fs/promises";

import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ErrorCode } from "dsh-env-core";
import {
  evictAbandonedFile,
  releaseOwnedFile,
  scopeLockPath,
  scopeReclaimPath,
  withScopeLock,
} from "../src/index.js";
import { cleanupRedundancy, delay, tempDir } from "./redundancy-support.js";

afterEach(cleanupRedundancy);
describe("R3 scope-level write lock", () => {
  it("serializes same-process callers and removes the lock file afterwards", async () => {
    const dataDir = await tempDir("dsh-env-lock-");
    let active = 0;
    let maxActive = 0;
    const order: number[] = [];
    const run = (index: number) =>
      withScopeLock(dataDir, "user", async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        order.push(index);
        await delay(25);
        active -= 1;
        return index;
      });
    const results = await Promise.all([run(1), run(2), run(3)]);
    expect(results).toEqual([1, 2, 3]);
    expect(order).toEqual([1, 2, 3]);
    expect(maxActive).toBe(1);
    expect(existsSync(scopeLockPath(dataDir, "user"))).toBe(false);
  });

  it("releases the lock when the task throws", async () => {
    const dataDir = await tempDir("dsh-env-lock-err-");
    await expect(
      withScopeLock(dataDir, "user", async () => {
        throw new Error("task failed");
      }),
    ).rejects.toThrow("task failed");
    expect(existsSync(scopeLockPath(dataDir, "user"))).toBe(false);
    await expect(withScopeLock(dataDir, "user", async () => "ok")).resolves.toBe("ok");
  });

  it("times out with E_STATE_LOCKED while a live lock is held", async () => {
    const dataDir = await tempDir("dsh-env-lock-busy-");
    const path = scopeLockPath(dataDir, "user");
    await mkdir(join(dataDir, "os-locks"), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({ pid: process.pid, at: Date.now(), nonce: "other-holder" }),
    );
    const task = vi.fn(async () => "never");
    await expect(
      withScopeLock(dataDir, "user", task, { timeoutMs: 90, retryMs: 10, staleMs: 5_000 }),
    ).rejects.toMatchObject({ code: ErrorCode.stateLocked });
    expect(task).not.toHaveBeenCalled();
    // Another holder's lock file must survive our failed attempt.
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ nonce: "other-holder" });
  });

  it("steals a lock whose owner pid is gone or whose timestamp is stale", async () => {
    const dataDir = await tempDir("dsh-env-lock-stale-");
    const path = scopeLockPath(dataDir, "user");
    await mkdir(join(dataDir, "os-locks"), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({ pid: 2_147_483_647, at: Date.now(), nonce: "dead-owner" }),
    );
    await expect(withScopeLock(dataDir, "user", async () => "taken")).resolves.toBe("taken");

    await writeFile(
      path,
      JSON.stringify({ pid: process.pid, at: Date.now() - 60_000, nonce: "old-owner" }),
    );
    await expect(
      withScopeLock(dataDir, "user", async () => "old-taken", { staleMs: 5_000 }),
    ).resolves.toBe("old-taken");
    expect(existsSync(path)).toBe(false);
  });

  it("treats a fresh malformed lock as busy and an old malformed lock as stale", async () => {
    const dataDir = await tempDir("dsh-env-lock-invalid-");
    const path = scopeLockPath(dataDir, "user");
    await mkdir(join(dataDir, "os-locks"), { recursive: true });
    await writeFile(path, "{truncated");
    await expect(
      withScopeLock(dataDir, "user", async () => "never", { timeoutMs: 80, retryMs: 10 }),
    ).rejects.toMatchObject({ code: ErrorCode.stateLocked });

    const old = new Date(Date.now() - 60_000);
    await utimes(path, old, old);
    await expect(withScopeLock(dataDir, "user", async () => "recovered")).resolves.toBe(
      "recovered",
    );
  });

  it("times out when the lock path is unreadable and cannot be stolen", async () => {
    const dataDir = await tempDir("dsh-env-lock-dir-");
    const path = scopeLockPath(dataDir, "user");
    await mkdir(path, { recursive: true });
    await expect(
      withScopeLock(dataDir, "user", async () => "never", { timeoutMs: 80, retryMs: 10 }),
    ).rejects.toMatchObject({ code: ErrorCode.stateLocked });
  });

  it("keeps a lock another holder replaced while the task ran", async () => {
    const dataDir = await tempDir("dsh-env-lock-replaced-");
    const path = scopeLockPath(dataDir, "user");
    await withScopeLock(dataDir, "user", async () => {
      await writeFile(path, JSON.stringify({ pid: process.pid, at: Date.now(), nonce: "foreign" }));
    });
    expect(JSON.parse(await readFile(path, "utf8")).nonce).toBe("foreign");
  });
});
describe("R10 lock reclaim token", () => {
  it("does not steal a stale lock while another reclaimer holds the token", async () => {
    const dataDir = await tempDir("dsh-env-lock-reclaim-");
    const path = scopeLockPath(dataDir, "user");
    const reclaim = scopeReclaimPath(dataDir, "user");
    await mkdir(join(dataDir, "os-locks"), { recursive: true });
    await writeFile(path, JSON.stringify({ pid: 2_147_483_647, at: Date.now(), nonce: "dead" }));
    await writeFile(
      reclaim,
      JSON.stringify({ pid: process.pid, at: Date.now(), nonce: "other-reclaimer" }),
    );
    await expect(
      withScopeLock(dataDir, "user", async () => "never", { timeoutMs: 90, retryMs: 10 }),
    ).rejects.toMatchObject({ code: ErrorCode.stateLocked });
    expect(JSON.parse(await readFile(path, "utf8")).nonce).toBe("dead");
    expect(existsSync(reclaim)).toBe(true);
  });

  it("clears an abandoned reclaim token and then steals the stale lock", async () => {
    const dataDir = await tempDir("dsh-env-lock-reclaim-old-");
    const path = scopeLockPath(dataDir, "user");
    const reclaim = scopeReclaimPath(dataDir, "user");
    await mkdir(join(dataDir, "os-locks"), { recursive: true });
    await writeFile(path, JSON.stringify({ pid: 2_147_483_647, at: Date.now(), nonce: "dead" }));
    await writeFile(reclaim, "{truncated");
    const old = new Date(Date.now() - 60_000);
    await utimes(reclaim, old, old);
    await expect(
      withScopeLock(dataDir, "user", async () => "recovered", { timeoutMs: 400, retryMs: 10 }),
    ).resolves.toBe("recovered");
    expect(existsSync(path)).toBe(false);
    expect(existsSync(reclaim)).toBe(false);
  });

  it("clears a reclaim token whose owner pid is gone and completes reclaim", async () => {
    const dataDir = await tempDir("dsh-env-lock-reclaim-pid-");
    const path = scopeLockPath(dataDir, "user");
    const reclaim = scopeReclaimPath(dataDir, "user");
    await mkdir(join(dataDir, "os-locks"), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({ pid: process.pid, at: Date.now() - 60_000, nonce: "old" }),
    );
    await writeFile(
      reclaim,
      JSON.stringify({ pid: 2_147_483_647, at: Date.now(), nonce: "dead-reclaimer" }),
    );
    await expect(
      withScopeLock(dataDir, "user", async () => "ok", {
        timeoutMs: 400,
        retryMs: 10,
        staleMs: 5_000,
      }),
    ).resolves.toBe("ok");
    expect(existsSync(reclaim)).toBe(false);
  });
});
describe("R19 conditional lock release and reclaim eviction", () => {
  it("releases only a token whose nonce still matches", async () => {
    const dataDir = await tempDir("dsh-env-r19-release-");
    const path = join(dataDir, "token.lock");
    await writeFile(path, JSON.stringify({ pid: process.pid, at: Date.now(), nonce: "mine" }));
    await expect(releaseOwnedFile(path, "other")).resolves.toBe(false);
    expect(existsSync(path)).toBe(true);
    await expect(releaseOwnedFile(path, "mine")).resolves.toBe(true);
    expect(existsSync(path)).toBe(false);
    await expect(releaseOwnedFile(path, "mine")).resolves.toBe(false);
  });

  it("restores a fresh token when replacement races with stale eviction", async () => {
    const dataDir = await tempDir("dsh-env-r19-race-");
    const path = join(dataDir, "scope.lock");
    const stale = JSON.stringify({ pid: 2_147_483_647, at: Date.now() - 60_000, nonce: "stale" });
    const fresh = JSON.stringify({ pid: process.pid, at: Date.now(), nonce: "fresh" });
    await writeFile(path, stale);
    const outcome = await evictAbandonedFile(path, async (observation) => {
      if (observation.kind === "payload" && observation.payload.nonce === "stale") {
        // Simulate a new writer replacing the stale lock after it was observed.
        await writeFile(path, fresh);
        return true;
      }
      return false;
    });
    expect(outcome).toBe("busy");
    expect(JSON.parse(await readFile(path, "utf8")).nonce).toBe("fresh");
    expect((await readdir(dataDir)).filter((name) => name.includes(".evict"))).toEqual([]);
  });

  it("evicts a truly abandoned token without leaving quarantine files behind", async () => {
    const dataDir = await tempDir("dsh-env-r19-evict-");
    const path = scopeLockPath(dataDir, "user");
    const reclaim = scopeReclaimPath(dataDir, "user");
    await mkdir(join(dataDir, "os-locks"), { recursive: true });
    await writeFile(path, JSON.stringify({ pid: 2_147_483_647, at: Date.now(), nonce: "dead" }));
    await writeFile(reclaim, "{truncated");
    const old = new Date(Date.now() - 60_000);
    await utimes(reclaim, old, old);
    await expect(
      withScopeLock(dataDir, "user", async () => "recovered", { timeoutMs: 400, retryMs: 10 }),
    ).resolves.toBe("recovered");
    expect(await readdir(join(dataDir, "os-locks"))).toEqual([]);
  });
});
