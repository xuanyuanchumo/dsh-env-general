import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServerResponse } from "node:http";
import type { FSWatcher } from "node:fs";
import { createChangeFeed } from "../src/change-feed.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

function response(): { res: ServerResponse; frames: string[] } {
  const frames: string[] = [];
  const res = {
    writableEnded: false,
    destroyed: false,
    write(chunk: string): boolean {
      frames.push(String(chunk));
      return true;
    },
    end(): void {
      this.writableEnded = true;
    },
  };
  return { res: res as unknown as ServerResponse, frames };
}

describe("cross-process change feed", () => {
  it("emits one changed event after the watched document moves", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-"));
    temporary.push(dataDir);
    const feed = createChangeFeed({ dataDir, pollMs: 60_000 });
    const { res, frames } = response();
    const off = feed.subscribe(res);
    await feed.pollNow();
    expect(frames.join("")).toContain("event: ready");

    await writeFile(join(dataDir, "state.json"), '{"revision":1}\n');
    await feed.pollNow();
    expect(frames.join("")).toContain("event: changed");
    expect(feed.clients).toBe(1);

    off();
    feed.close();
    expect(feed.clients).toBe(0);
  });

  it("does not emit when metadata is unchanged and heartbeats idle clients", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-idle-"));
    temporary.push(dataDir);
    let clock = 1_000;
    const feed = createChangeFeed({
      dataDir,
      pollMs: 60_000,
      heartbeatMs: 1_000,
      now: () => clock,
    });
    const { res, frames } = response();
    feed.subscribe(res);
    await feed.pollNow();
    const before = frames.join("");
    clock += 2_000;
    await feed.pollNow();
    expect(frames.join("")).toBe(before + ": ping\n\n");
    feed.close();
  });

  it("drops closed or failing clients instead of breaking the feed", async () => {
    const feed = createChangeFeed({ pollMs: 60_000 });
    const closed = {
      writableEnded: false,
      destroyed: true,
      write: () => true,
      end: vi.fn(),
    };
    const off = feed.subscribe(closed as unknown as ServerResponse);
    expect(feed.clients).toBe(0);
    off();

    const broken = {
      writableEnded: false,
      destroyed: false,
      write: () => {
        throw new Error("socket closed");
      },
      end: vi.fn(),
    };
    feed.subscribe(broken as unknown as ServerResponse);
    expect(feed.clients).toBe(0);
    feed.close();
  });

  it("keeps polling after an unreadable file and tolerates timer ticks", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-errors-"));
    temporary.push(dataDir);
    const feed = createChangeFeed({
      dataDir,
      pollMs: 100,
      statFile: async () => {
        throw Object.assign(new Error("busy"), { code: "EACCES" });
      },
    });
    const { res, frames } = response();
    feed.subscribe(res);
    await feed.pollNow();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(frames.join("")).toContain("event: ready");
    expect(frames.join("")).not.toContain("event: changed");
    feed.close();
  });

  it("removes a response that becomes closed before a change is broadcast", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-closed-"));
    temporary.push(dataDir);
    const feed = createChangeFeed({ dataDir, pollMs: 60_000 });
    const { res } = response();
    feed.subscribe(res);
    await feed.pollNow();
    (res as unknown as { destroyed: boolean }).destroyed = true;
    await writeFile(join(dataDir, "state.json"), '{"revision":2}\n');
    await feed.pollNow();
    expect(feed.clients).toBe(0);
    feed.close();
  });

  it("resolves a long-poll waiter when a watched document moves", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-wait-"));
    temporary.push(dataDir);
    const feed = createChangeFeed({ dataDir, pollMs: 60_000 });
    const waiting = feed.waitForChange(0, 30_000);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(feed.waiters).toBe(1);
    await writeFile(join(dataDir, "runtime.json"), '{"sources":[]}\n');
    await feed.pollNow();
    await expect(waiting).resolves.toMatchObject({
      revision: 1,
      changed: true,
      reset: false,
      timeout: false,
      closed: false,
    });
    expect(feed.revision).toBe(1);
    expect(feed.waiters).toBe(0);
    feed.close();
  });

  it("returns immediately for a stale or ahead cursor", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-cursor-"));
    temporary.push(dataDir);
    const feed = createChangeFeed({ dataDir, pollMs: 60_000 });
    await feed.pollNow();
    await writeFile(join(dataDir, "state.json"), '{"revision":1}\n');
    await feed.pollNow();
    await writeFile(join(dataDir, "state.json"), '{"revision":2,"pad":"changed"}\n');
    await feed.pollNow();
    expect(feed.revision).toBe(2);

    await expect(feed.waitForChange(0, 1_000)).resolves.toMatchObject({
      changed: true,
      reset: false,
    });
    await expect(feed.waitForChange(9, 1_000)).resolves.toMatchObject({
      changed: true,
      reset: true,
      revision: 2,
    });
    feed.close();
  });

  it("times out an idle waiter and settles waiters on close", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-timeout-"));
    temporary.push(dataDir);
    const feed = createChangeFeed({ dataDir, pollMs: 60_000 });
    await expect(feed.waitForChange(0, 100)).resolves.toMatchObject({
      changed: false,
      timeout: true,
      closed: false,
    });
    const pending = feed.waitForChange(0, 30_000);
    feed.close();
    await expect(pending).resolves.toMatchObject({ changed: false, closed: true });
    expect(feed.waiters).toBe(0);
  });

  it("settles a waiter when its request is aborted", async () => {
    const feed = createChangeFeed({ pollMs: 60_000 });
    const controller = new AbortController();
    const pending = feed.waitForChange(0, 30_000, controller.signal);
    expect(feed.waiters).toBe(1);
    controller.abort();
    await expect(pending).resolves.toMatchObject({ changed: false, closed: false });
    expect(feed.waiters).toBe(0);
    feed.close();
  });

  it("broadcasts a watcher event without waiting for the poll interval", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-watch-"));
    temporary.push(dataDir);
    let fire: (() => void) | undefined;
    const closed = vi.fn();
    const feed = createChangeFeed({
      dataDir,
      pollMs: 60_000,
      watchDebounceMs: 5,
      watchFactory: (_dir, listener) => {
        fire = () => listener("change", "runtime.json");
        return {
          on: () => undefined,
          close: closed,
          unref: () => undefined,
        } as unknown as FSWatcher;
      },
    });
    const { res, frames } = response();
    const off = feed.subscribe(res);
    await feed.pollNow();
    await writeFile(join(dataDir, "runtime.json"), '{"sources":[]}\n');
    fire?.();
    // Debounce + stat + frame write all run asynchronously; poll instead of a
    // fixed 40 ms wait so a loaded coverage run cannot fail the assertion.
    const deadline = Date.now() + 2000;
    while (!frames.join("").includes("event: changed") && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(frames.join("")).toContain("event: changed");
    off();
    expect(closed).toHaveBeenCalled();
    feed.close();
  });

  it("falls back to polling after the watcher errors", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-watch-error-"));
    temporary.push(dataDir);
    let fail: (() => void) | undefined;
    const feed = createChangeFeed({
      dataDir,
      pollMs: 60_000,
      watchFactory: () =>
        ({
          on: (event: string, listener: () => void) => {
            if (event === "error") fail = listener;
            return undefined;
          },
          close: () => undefined,
          unref: () => undefined,
        }) as unknown as FSWatcher,
    });
    const { res, frames } = response();
    feed.subscribe(res);
    await feed.pollNow();
    fail?.();
    await writeFile(join(dataDir, "state.json"), '{"revision":1}\n');
    await feed.pollNow();
    expect(frames.join("")).toContain("event: changed");
    feed.close();
  });

  it("wakes a waiter on an in-process bump without a file change", async () => {
    const feed = createChangeFeed({ pollMs: 60_000 });
    feed.bump();
    expect(feed.revision).toBe(0);
    const pending = feed.waitForChange(0, 30_000);
    await new Promise((resolve) => setTimeout(resolve, 10));
    feed.bump();
    await expect(pending).resolves.toMatchObject({
      revision: 1,
      changed: true,
      reset: false,
    });
    feed.close();
  });

  it("keeps polling when the watcher cannot be created", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-watch-missing-"));
    temporary.push(dataDir);
    const feed = createChangeFeed({
      dataDir,
      pollMs: 60_000,
      watchFactory: () => {
        throw new Error("EMFILE");
      },
    });
    const { res, frames } = response();
    feed.subscribe(res);
    await feed.pollNow();
    await writeFile(join(dataDir, "state.json"), '{"revision":3}\n');
    await feed.pollNow();
    expect(frames.join("")).toContain("event: changed");
    feed.close();
  });

  it("ignores unrelated watcher entries and accepts an unnamed event", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-feed-watch-filter-"));
    temporary.push(dataDir);
    let fire: ((fileName: string | null) => void) | undefined;
    const feed = createChangeFeed({
      dataDir,
      pollMs: 60_000,
      watchDebounceMs: 5,
      watchFactory: (_dir, listener) => {
        fire = (fileName) => listener("change", fileName);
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
    fire?.("unrelated.tmp");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(frames.join("")).not.toContain("event: changed");

    await writeFile(join(dataDir, "runtime.json"), '{"sources":[]}\n');
    fire?.(null);
    const deadline = Date.now() + 2_000;
    while (!frames.join("").includes("event: changed") && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(frames.join("")).toContain("event: changed");
    feed.close();
  });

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
