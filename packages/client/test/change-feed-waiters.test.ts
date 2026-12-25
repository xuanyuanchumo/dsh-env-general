import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FSWatcher } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { createChangeFeed } from "../src/change-feed.js";
import { cleanupTemporary, response, temporary } from "./change-feed-support.js";

afterEach(cleanupTemporary);
describe("cross-process change feed waiters", () => {
  it("tolerates a watcher that throws while closing", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-watch-close-"));
    temporary.push(dataDir);
    const feed = createChangeFeed({
      dataDir,
      pollMs: 60_000,
      watchFactory: () =>
        ({
          on: () => undefined,
          close: () => {
            throw new Error("already closed");
          },
          unref: () => undefined,
        }) as unknown as FSWatcher,
    });
    const { res } = response();
    const off = feed.subscribe(res);
    await feed.pollNow();
    off();
    feed.close();
  });

  it("keeps one timer and one watcher for multiple subscribers", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-multi-"));
    temporary.push(dataDir);
    let created = 0;
    const feed = createChangeFeed({
      dataDir,
      pollMs: 60_000,
      watchFactory: () => {
        created += 1;
        return {
          on: () => undefined,
          close: () => undefined,
          unref: () => undefined,
        } as unknown as FSWatcher;
      },
    });
    const first = response();
    const second = response();
    const offFirst = feed.subscribe(first.res);
    const offSecond = feed.subscribe(second.res);
    expect(feed.clients).toBe(2);
    expect(created).toBe(1);
    offFirst();
    offSecond();
    feed.close();
  });

  it("returns a closed wait result after shutdown and ignores later polls", async () => {
    const feed = createChangeFeed({ pollMs: 60_000 });
    feed.close();
    await expect(feed.waitForChange(0, 100)).resolves.toMatchObject({
      changed: false,
      closed: true,
    });
    await feed.pollNow();
    feed.bump();
    expect(feed.revision).toBe(0);
  });

  it("polls faster while the watcher is unavailable", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-fast-poll-"));
    temporary.push(dataDir);
    const feed = createChangeFeed({
      dataDir,
      pollMs: 60_000,
      fallbackPollMs: 100,
      watchFactory: () => {
        throw new Error("EMFILE");
      },
    });
    const { res, frames } = response();
    feed.subscribe(res);
    await feed.pollNow();
    await writeFile(join(dataDir, "state.json"), '{"revision":4}\n');
    await new Promise((resolve) => setTimeout(resolve, 260));
    expect(frames.join("")).toContain("event: changed");
    feed.close();
  });

  it("retries a failed watcher after the backoff elapses", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-watch-retry-"));
    temporary.push(dataDir);
    let attempts = 0;
    const feed = createChangeFeed({
      dataDir,
      pollMs: 60_000,
      fallbackPollMs: 100,
      watchRetryMs: 100,
      watchFactory: () => {
        attempts += 1;
        if (attempts === 1) throw new Error("EMFILE");
        return {
          on: () => undefined,
          close: () => undefined,
          unref: () => undefined,
        } as unknown as FSWatcher;
      },
    });
    const { res } = response();
    feed.subscribe(res);
    expect(feed.watchMode).toBe("poll");
    expect(feed.watchRetries).toBeGreaterThanOrEqual(1);
    expect(feed.watchRetryAt).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 280));
    expect(attempts).toBeGreaterThanOrEqual(2);
    feed.close();
  });

  it("rebuilds a watcher that silently misses polled changes", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-watch-silent-"));
    temporary.push(dataDir);
    let attempts = 0;
    const feed = createChangeFeed({
      dataDir,
      pollMs: 100,
      fallbackPollMs: 100,
      watchRetryMs: 100,
      watchFactory: () => {
        attempts += 1;
        return {
          on: () => undefined,
          close: () => undefined,
          unref: () => undefined,
        } as unknown as FSWatcher;
      },
    });
    const { res, frames } = response();
    feed.subscribe(res);
    await feed.pollNow();
    await new Promise((resolve) => setTimeout(resolve, 250));
    await writeFile(join(dataDir, "state.json"), '{"revision":1}\n');
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(attempts).toBe(1);
    await writeFile(join(dataDir, "state.json"), '{"revision":2}\n');
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(attempts).toBeGreaterThanOrEqual(2);
    expect(frames.join("")).toContain("event: changed");
    feed.close();
  });

  it("keeps a watcher healthy when atomic saves only report temp names", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-temp-name-"));
    temporary.push(dataDir);
    let clock = 0;
    let stamp = 0;
    let attempts = 0;
    let notify: ((event: string, file: string | Buffer | null) => void) | undefined;
    const feed = createChangeFeed({
      dataDir,
      pollMs: 100,
      now: () => clock,
      statFile: async () => ({ mtimeMs: stamp, size: 1 }),
      watchFactory: (_dir, listener) => {
        attempts += 1;
        notify = listener;
        return {
          on: () => undefined,
          close: () => undefined,
          unref: () => undefined,
        } as unknown as FSWatcher;
      },
    });
    const { res } = response();
    feed.subscribe(res);
    await feed.pollNow();
    for (const next of [1, 2]) {
      clock += 1_000;
      stamp = next;
      // Windows may report only the temp file that was renamed into place.
      notify?.("rename", "state.json.tmp-123");
      await feed.pollNow();
      expect(feed.watchMode).toBe("watch");
    }
    expect(attempts).toBe(1);
    feed.close();
  });

  it("does not park a waiter when the abort signal already fired", async () => {
    const feed = createChangeFeed({ pollMs: 60_000 });
    const controller = new AbortController();
    controller.abort();
    const pending = feed.waitForChange(0, 60_000, controller.signal);
    try {
      expect(feed.waiters).toBe(0);
    } finally {
      feed.close();
      await pending;
    }
  });

  it("ends an SSE response when the feed is already closed", () => {
    const feed = createChangeFeed({ pollMs: 60_000 });
    const { res } = response();
    feed.close();
    const off = feed.subscribe(res);
    expect(res.writableEnded).toBe(true);
    off();
  });

  it("skips overlapping ticks while a filesystem stat is still pending", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-slow-stat-"));
    temporary.push(dataDir);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    let blocked = true;
    const feed = createChangeFeed({
      dataDir,
      pollMs: 50,
      watch: false,
      statFile: async () => {
        calls += 1;
        if (blocked) await gate;
        return { mtimeMs: 1, size: 1 };
      },
    });
    const { res } = response();
    feed.subscribe(res);
    await new Promise((resolve) => setTimeout(resolve, 230));
    // One snapshot covers three watched files; later ticks must not pile up.
    expect(calls).toBe(3);
    blocked = false;
    release();
    await new Promise((resolve) => setTimeout(resolve, 160));
    expect(calls).toBeGreaterThan(3);
    feed.close();
  });
});
