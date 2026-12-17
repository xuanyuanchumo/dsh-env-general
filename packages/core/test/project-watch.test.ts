import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { FSWatcher } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { watchProjectDirs, type ProjectWatchHandle } from "../src/project-watch.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

async function directory(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "dsh-env-watch-"));
  temporary.push(dir);
  return dir;
}

async function waitFor(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("project watcher", () => {
  it("closes idempotently and cancels a pending debounce", async () => {
    const dir = await directory();
    const changes: string[] = [];
    const timer = vi.spyOn(globalThis, "setTimeout");
    let handle: ProjectWatchHandle | undefined;
    try {
      handle = watchProjectDirs(dir, {
        maxDepth: 0,
        debounceMs: 5_000,
        onChange: (cwd) => changes.push(cwd),
      });
      await writeFile(join(dir, ".dshenv.toml"), "[project]\nname = 'watched'\n", "utf8");
      await waitFor(() => timer.mock.calls.some((call) => call[1] === 5_000));
      handle.close();
      handle.close();
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(changes).toEqual([]);
    } finally {
      timer.mockRestore();
      handle?.close();
    }
  });

  it("treats a null filename as a marker event and ignores events after close", async () => {
    const dir = await directory();
    const changes: string[] = [];
    let listener: ((event: string, fileName: string | Buffer | null) => void) | undefined;
    const watcher = {
      on: vi.fn(),
      unref: vi.fn(),
      close: vi.fn(),
    } as unknown as FSWatcher;
    const handle = watchProjectDirs(dir, {
      maxDepth: 0,
      debounceMs: 1,
      watchFactory: (_dir, callback) => {
        listener = callback;
        return watcher;
      },
      onChange: (cwd) => changes.push(cwd),
    });
    try {
      listener?.("rename", null);
      await waitFor(() => changes.length === 1);
      handle.close();
      listener?.("rename", null);
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(changes).toEqual([resolve(dir)]);
    } finally {
      handle.close();
    }
  });

  it("matches a relative custom marker name", async () => {
    const dir = await directory();
    const changes: string[] = [];
    const handle = watchProjectDirs(dir, {
      maxDepth: 0,
      fileName: "custom.toml",
      debounceMs: 10,
      onChange: (cwd) => changes.push(cwd),
    });
    try {
      await writeFile(join(dir, "custom.toml"), "x", "utf8");
      await waitFor(() => changes.length > 0);
      expect(changes[0]).toBe(resolve(dir));
    } finally {
      handle.close();
    }
  });

  it("falls back to the default marker for an absolute file name", async () => {
    const dir = await directory();
    const changes: string[] = [];
    const handle = watchProjectDirs(dir, {
      maxDepth: 0,
      fileName: join(dir, "custom.toml"),
      debounceMs: 10,
      onChange: (cwd) => changes.push(cwd),
    });
    try {
      await writeFile(join(dir, "custom.toml"), "x", "utf8");
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(changes).toEqual([]);
      await writeFile(join(dir, ".dshenv.toml"), "x", "utf8");
      await waitFor(() => changes.length > 0);
    } finally {
      handle.close();
    }
  });
});
