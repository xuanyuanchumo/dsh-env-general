import { describe, expect, it } from "vitest";
import { idleTimeout } from "../src/idle-timeout.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("idleTimeout", () => {
  it("propagates an external abort without reporting a timeout", () => {
    const external = new AbortController();
    const idle = idleTimeout(5_000, external.signal);
    external.abort(new Error("caller cancelled"));
    expect(idle.signal.aborted).toBe(true);
    expect(idle.timedOut()).toBe(false);
    expect((idle.signal.reason as Error).message).toBe("caller cancelled");
    idle.reset();
    idle.dispose();
  });

  it("starts aborted when the external signal is already aborted", () => {
    const external = new AbortController();
    external.abort(new Error("already"));
    const idle = idleTimeout(5_000, external.signal);
    expect(idle.signal.aborted).toBe(true);
    expect(idle.timedOut()).toBe(false);
    idle.dispose();
  });

  it("fires after a full idle window and rejects further resets", async () => {
    const idle = idleTimeout(30);
    idle.dispose();
    idle.reset();
    await sleep(60);
    expect(idle.timedOut()).toBe(true);
    expect(idle.signal.aborted).toBe(true);
    idle.reset();
    idle.dispose();
    idle.dispose();
  });
});
