import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServerResponse } from "node:http";
import { createChangeFeed } from "../src/change-feed.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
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
});
