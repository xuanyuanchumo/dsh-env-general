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
});
