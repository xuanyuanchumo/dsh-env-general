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
    expect(jobs.list()).toHaveLength(2);
    expect(jobs.list().map((row) => row.label)).toContain("third");
    expect(jobs.get("missing")).toBeUndefined();
    await expect(jobs.wait("missing")).resolves.toBeUndefined();
    expect(jobs.cancel("missing")).toBe(false);
  });
});
