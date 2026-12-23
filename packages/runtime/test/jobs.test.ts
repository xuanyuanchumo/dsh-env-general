import { describe, expect, it } from "vitest";
import { RuntimeJobs } from "../src/index.js";

describe("runtime background jobs", () => {
  it("reports progress and a terminal result", async () => {
    const jobs = new RuntimeJobs();
    const id = jobs.start("install", "install node", async (context) => {
      context.progress("downloading");
      await Promise.resolve();
      return { version: "24.11.0" };
    });
    expect(id).toMatch(/^install-/);
    await jobs.wait(id);
    const view = jobs.get(id)!;
    expect(view.status).toBe("completed");
    expect(view.result).toEqual({ version: "24.11.0" });
    expect(jobs.list()).toHaveLength(1);
  });

  it("records a failure and supports cancellation", async () => {
    const jobs = new RuntimeJobs();
    const failed = jobs.start("install", "bad", async () => {
      throw Object.assign(new Error("boom"), { code: "E_NETWORK" });
    });
    const failedView = jobs.get(failed)!;
    expect(failedView.status).toBe("running");
    await jobs.wait(failed, 100);
    expect(jobs.get(failed)?.status).toBe("failed");
    expect(jobs.get(failed)?.error?.code).toBe("E_NETWORK");

    let signal: AbortSignal | undefined;
    const killed = jobs.start("install", "slow", async (context) => {
      signal = context.signal;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return "done";
    });
    expect(jobs.cancel(killed)).toBe(true);
    expect(signal?.aborted).toBe(true);
    expect(jobs.get(killed)?.status).toBe("killed");
    expect(jobs.cancel(killed)).toBe(false);
  });

  it("falls back to a provider error for non-Error throws", async () => {
    const jobs = new RuntimeJobs();
    const id = jobs.start("install", "odd", async () => {
      throw { code: 7, message: 9 };
    });
    await jobs.wait(id);
    expect(jobs.get(id)?.error).toEqual({
      code: "E_PROVIDER_FAILED",
      message: "[object Object]",
    });
  });

  it("returns a running projection when the wait times out", async () => {
    const jobs = new RuntimeJobs();
    const id = jobs.start("install", "slow", async () => new Promise(() => undefined));
    const view = await jobs.wait(id, 10);
    expect(view?.status).toBe("running");
    expect(jobs.cancel(id)).toBe(true);
  });

  it("persists start and settlement projections", async () => {
    const saved: Array<Array<{ status: string }>> = [];
    const jobs = new RuntimeJobs(20, {
      save: (views) => {
        saved.push(views.map((view) => ({ status: view.status })));
      },
    });
    const id = jobs.start("install", "persisted", async () => "ok");
    expect(saved.at(-1)).toEqual([{ status: "running" }]);
    await jobs.wait(id);
    expect(saved.at(-1)).toEqual([{ status: "completed" }]);
  });

  it("marks restored running jobs interrupted and keeps settled ones", () => {
    const jobs = new RuntimeJobs();
    jobs.restore([
      {
        id: "install-old",
        kind: "install",
        label: "old",
        status: "running",
        startedAt: 1,
      },
      {
        id: "install-done",
        kind: "install",
        label: "done",
        status: "completed",
        result: { version: "1.0.0" },
        startedAt: 2,
        finishedAt: 3,
      },
      // Malformed records are ignored instead of crashing startup.
      { id: "bad", kind: "install", label: "bad", status: "weird", startedAt: 4 } as never,
    ]);
    expect(jobs.get("install-old")).toMatchObject({
      status: "interrupted",
      error: { code: "E_JOB_INTERRUPTED" },
    });
    expect(jobs.get("install-done")).toMatchObject({
      status: "completed",
      result: { version: "1.0.0" },
    });
    expect(jobs.get("bad")).toBeUndefined();
  });

  it("keeps a well-formed retry request and drops a malformed one", async () => {
    const jobs = new RuntimeJobs();
    const id = jobs.start("install", "retryable", async () => "failed", {
      runtimeId: "node",
      version: "24.11.0",
      sourceId: "official",
    });
    await jobs.wait(id);
    expect(jobs.get(id)?.request).toEqual({
      runtimeId: "node",
      version: "24.11.0",
      sourceId: "official",
    });

    const restored = new RuntimeJobs();
    restored.restore([
      {
        id: "install-keep",
        kind: "install",
        label: "keep",
        status: "failed",
        startedAt: 1,
        request: { runtimeId: "node", version: "22.0.0" },
      },
      {
        id: "install-drop",
        kind: "install",
        label: "drop",
        status: "failed",
        startedAt: 2,
        request: { runtimeId: 7 } as never,
      },
    ]);
    expect(restored.get("install-keep")?.request).toEqual({ runtimeId: "node", version: "22.0.0" });
    expect(restored.get("install-drop")?.request).toBeUndefined();
  });

  it("keeps a foreign live job running and refuses to cancel it", () => {
    const jobs = new RuntimeJobs();
    jobs.restore(
      [
        {
          id: "install-live",
          kind: "install",
          label: "other host",
          status: "running",
          ownerPid: 4242,
          startedAt: 1,
        },
      ],
      { isAlive: (pid) => pid === 4242 },
    );
    expect(jobs.get("install-live")?.status).toBe("running");
    expect(jobs.cancel("install-live")).toBe(false);

    const dead = new RuntimeJobs();
    dead.restore(
      [
        {
          id: "install-dead",
          kind: "install",
          label: "gone host",
          status: "running",
          ownerPid: 4243,
          startedAt: 1,
        },
      ],
      { isAlive: () => false },
    );
    expect(dead.get("install-dead")?.status).toBe("interrupted");
  });

  it("keeps a job successful when persistence throws", async () => {
    const jobs = new RuntimeJobs(20, {
      save: () => {
        throw new Error("disk full");
      },
    });
    const id = jobs.start("install", "resilient", async () => "ok");
    await jobs.wait(id);
    expect(jobs.get(id)?.status).toBe("completed");
  });

  it("ignores late progress and forgets settled jobs beyond the retention bound", async () => {
    const jobs = new RuntimeJobs(1);
    let late: ((line: string) => void) | undefined;
    const first = jobs.start("install", "first", async (context) => {
      late = context.progress;
      return "ok";
    });
    await jobs.wait(first);
    late?.("too late");
    expect(jobs.get(first)?.progress).toBeUndefined();

    const second = jobs.start("install", "second", async () => "ok");
    await jobs.wait(second);
    const third = jobs.start("install", "third", async () => "ok");
    await jobs.wait(third);
    expect(jobs.list()).toHaveLength(1);
    expect(jobs.list().map((row) => row.label)).toContain("third");
    expect(jobs.get("missing")).toBeUndefined();
    await expect(jobs.wait("missing")).resolves.toBeUndefined();
    expect(jobs.cancel("missing")).toBe(false);
  });

  it("adopts and refreshes foreign jobs from disk without rewinding owned ones", () => {
    const jobs = new RuntimeJobs();
    const owned = jobs.start("install", "mine", async () => new Promise(() => undefined));
    jobs.syncExternal(
      [
        {
          id: "install-foreign",
          kind: "install",
          label: "other",
          status: "running",
          ownerPid: 4242,
          startedAt: 1,
        },
        {
          id: "install-dead",
          kind: "install",
          label: "dead",
          status: "running",
          ownerPid: 4243,
          startedAt: 2,
        },
        // A malformed row is ignored instead of entering the registry.
        { id: "install-bad", status: "running" } as unknown as RuntimeJobView,
        // Disk must never rewind a job this process owns.
        {
          id: owned,
          kind: "install",
          label: "stale",
          status: "completed",
          startedAt: 3,
          finishedAt: 4,
        },
      ],
      (pid) => pid === 4242,
    );
    expect(jobs.get("install-foreign")?.status).toBe("running");
    expect(jobs.get("install-dead")).toMatchObject({
      status: "interrupted",
      error: { code: "E_JOB_INTERRUPTED" },
    });
    expect(jobs.get("install-bad")).toBeUndefined();
    expect(jobs.get(owned)?.status).toBe("running");

    jobs.syncExternal(
      [
        {
          id: "install-foreign",
          kind: "install",
          label: "other",
          status: "completed",
          ownerPid: 4242,
          startedAt: 1,
          finishedAt: 9,
          result: { version: "1.0.0" },
        },
      ],
      (pid) => pid === 4242,
    );
    expect(jobs.get("install-foreign")).toMatchObject({
      status: "completed",
      result: { version: "1.0.0" },
    });
    jobs.cancel(owned);
  });
});

describe("R39 runtime job log tail", () => {
  it("bounds and sanitizes progress lines and reports failures once", async () => {
    const failures: Array<{
      id: string;
      status: string;
      error?: { code: string };
      logTail?: string[];
    }> = [];
    const jobs = new RuntimeJobs(20, undefined, (view) => failures.push(view));
    const id = jobs.start("install", "install node", async (context) => {
      for (let index = 0; index < 30; index += 1) {
        context.progress(`step ${index} token=secret-${index}`);
      }
      context.progress("multi\nline");
      throw Object.assign(new Error("download failed password=hidden"), { code: "E_NETWORK" });
    });
    await jobs.wait(id);
    const view = jobs.get(id)!;
    expect(view.status).toBe("failed");
    expect(view.logTail).toHaveLength(24);
    expect(view.logTail?.every((line) => !line.includes("secret-"))).toBe(true);
    expect(view.logTail?.some((line) => line.includes("token=[redacted]"))).toBe(true);
    expect(view.logTail?.at(-1)).toContain("E_NETWORK");
    expect(view.logTail?.at(-1)).not.toContain("hidden");
    expect(JSON.stringify(view.logTail)).not.toContain("\n");
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      id,
      status: "failed",
      error: { code: "E_NETWORK" },
    });
    expect(failures[0]?.logTail).toHaveLength(24);
  });

  it("validates restored tails and appends a cancellation line", async () => {
    const jobs = new RuntimeJobs();
    jobs.restore([
      {
        id: "install-tail",
        kind: "install",
        label: "tail",
        status: "completed",
        startedAt: 1,
        logTail: Array.from({ length: 30 }, (_, index) => `line ${index} secret=abc${index}\u0007`),
      },
    ]);
    const restored = jobs.get("install-tail")!;
    expect(restored.logTail).toHaveLength(24);
    expect(restored.logTail?.every((line) => line.includes("secret=[redacted]"))).toBe(true);

    const id = jobs.start("install", "slow", async (context) => {
      context.progress("waiting");
      await new Promise((resolve) => setTimeout(resolve, 50));
      return "done";
    });
    expect(jobs.cancel(id, "stop now")).toBe(true);
    const cancelled = jobs.get(id)!;
    expect(cancelled.logTail?.at(-1)).toBe("cancelled: stop now");
  });
});
