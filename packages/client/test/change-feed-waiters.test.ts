import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FSWatcher } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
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
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      let stamp = 0;
      const feed = createChangeFeed({
        dataDir: join(tmpdir(), "dsh-env-feed-fast-poll-"),
        pollMs: 60_000,
        fallbackPollMs: 100,
        watchFactory: () => {
          throw new Error("EMFILE");
        },
        statFile: async () => ({ mtimeMs: stamp, size: 1 }),
      });
      const { res, frames } = response();
      feed.subscribe(res);
      await feed.pollNow();
      stamp = 4;
      await vi.advanceTimersByTimeAsync(100);
      expect(frames.join("")).toContain("event: changed");
      feed.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries a failed watcher after the backoff elapses", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      let attempts = 0;
      const feed = createChangeFeed({
        dataDir: join(tmpdir(), "dsh-env-feed-watch-retry-"),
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
        statFile: async () => ({ mtimeMs: 0, size: 0 }),
      });
      const { res } = response();
      feed.subscribe(res);
      expect(feed.watchMode).toBe("poll");
      expect(feed.watchRetries).toBeGreaterThanOrEqual(1);
      expect(feed.watchRetryAt).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(100);
      expect(attempts).toBeGreaterThanOrEqual(2);
      expect(feed.watchMode).toBe("watch");
      feed.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rebuilds a watcher that silently misses polled changes", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      let stamp = 0;
      let attempts = 0;
      const feed = createChangeFeed({
        dataDir: join(tmpdir(), "dsh-env-feed-watch-silent-"),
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
        statFile: async () => ({ mtimeMs: stamp, size: 1 }),
      });
      const { res, frames } = response();
      feed.subscribe(res);
      await feed.pollNow();
      await vi.advanceTimersByTimeAsync(300);
      stamp = 1;
      await vi.advanceTimersByTimeAsync(100);
      expect(attempts).toBe(1);
      stamp = 2;
      await vi.advanceTimersByTimeAsync(100);
      expect(attempts).toBe(1);
      expect(feed.watchMode).toBe("poll");
      await vi.advanceTimersByTimeAsync(100);
      expect(attempts).toBeGreaterThanOrEqual(2);
      expect(feed.watchMode).toBe("watch");
      expect(frames.join("")).toContain("event: changed");
      feed.close();
    } finally {
      vi.useRealTimers();
    }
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
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let calls = 0;
      let blocked = true;
      const feed = createChangeFeed({
        dataDir: join(tmpdir(), "dsh-env-feed-slow-stat-"),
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
      await vi.advanceTimersByTimeAsync(230);
      // One snapshot covers three watched files; later ticks must not pile up.
      expect(calls).toBe(3);
      blocked = false;
      release();
      await vi.advanceTimersByTimeAsync(160);
      expect(calls).toBeGreaterThan(3);
      feed.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
