import { describe, expect, it, vi } from "vitest";
import { OsInventoryCache, type OsDomain, type OsDomainRead } from "../src/index.js";

function row(id: OsDomainRead["id"], values: Record<string, string>): OsDomainRead {
  return { id, available: true, writable: id === "user", values, source: id };
}

function cacheWith(read: (ids: readonly OsDomain[]) => Promise<OsDomainRead[]>, cacheMs = 100) {
  let now = 1_000;
  const cache = new OsInventoryCache({
    read,
    defaultDomains: () => ["user", "sys"],
    cacheMs,
    now: () => now,
  });
  return {
    cache,
    read,
    advance(ms: number) {
      now += ms;
    },
  };
}

describe("OsInventoryCache", () => {
  it("warms once and reuses a fresh snapshot until forced", async () => {
    const read = vi.fn(async () => [row("user", { A: "1" }), row("sys", { B: "2" })]);
    const { cache } = cacheWith(read);
    const first = await cache.get();
    expect(first.scan).toMatchObject({
      state: "ready",
      available: 2,
      total: 2,
      entries: 2,
      stale: false,
      revision: 1,
    });
    const second = await cache.get();
    expect(second.scan.revision).toBe(1);
    expect(read).toHaveBeenCalledTimes(1);
    const forced = await cache.get(undefined, { force: true, trigger: "refresh" });
    expect(forced.scan.revision).toBe(2);
    expect(forced.scan.trigger).toBe("refresh");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("re-resolves a dynamic cache lifetime without restarting the cache", async () => {
    let now = 1_000;
    let cacheMs = 100;
    const read = vi.fn(async () => [row("user", { A: "1" })]);
    const cache = new OsInventoryCache({
      read,
      defaultDomains: () => ["user"],
      cacheMs: () => cacheMs,
      now: () => now,
    });
    const first = await cache.get();
    expect(first.scan.cacheMs).toBe(100);
    // A settings-page edit to 0 means "always re-read"; the next get() must
    // observe it immediately instead of keeping the constructor snapshot.
    cacheMs = 0;
    const second = await cache.get();
    expect(second.scan.revision).toBe(2);
    expect(second.scan.cacheMs).toBe(0);
    expect(cache.status().stale).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
    // A later increase takes effect for the next read as well, and reuse
    // resumes without another scan.
    cacheMs = 500;
    now += 100;
    const third = await cache.get();
    expect(third.scan.revision).toBe(2);
    expect(third.scan.cacheMs).toBe(500);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("serves a stale snapshot once and refreshes in the background", async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce([row("user", { A: "1" })])
      .mockResolvedValueOnce([row("user", { A: "2" })]);
    const { cache, advance } = cacheWith(read);
    await cache.get();
    advance(101);
    const stale = await cache.get();
    expect(stale.scan).toMatchObject({ stale: true, refreshing: true, revision: 1 });
    expect(stale.domains[0]?.values.A).toBe("1");
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => {
      expect(cache.status().revision).toBe(2);
      expect(cache.status().stale).toBe(false);
    });
  });

  it("coalesces concurrent reads for the same domain set", async () => {
    let release!: (rows: OsDomainRead[]) => void;
    const read = vi.fn(
      () =>
        new Promise<OsDomainRead[]>((resolve) => {
          release = resolve;
        }),
    );
    const { cache } = cacheWith(read);
    const first = cache.get();
    const second = cache.get();
    expect(read).toHaveBeenCalledTimes(1);
    release([row("user", { A: "1" })]);
    const [a, b] = await Promise.all([first, second]);
    expect(a.scan.revision).toBe(1);
    expect(b.scan.revision).toBe(1);
  });

  it("reports degraded domains without hiding readable values", async () => {
    const { cache } = cacheWith(async () => [
      row("user", { A: "1" }),
      {
        id: "sys",
        available: false,
        writable: false,
        values: {},
        reason: "access denied",
      },
    ]);
    const result = await cache.get();
    expect(result.scan).toMatchObject({
      state: "degraded",
      available: 1,
      unavailable: 1,
      total: 2,
      entries: 1,
    });
    expect(result.scan.domains[1]).toMatchObject({ id: "sys", reason: "access denied" });
  });

  it("keeps a failure visible, retries on the next read, and clears it after success", async () => {
    const read = vi
      .fn()
      .mockRejectedValueOnce(new Error("reg.exe unavailable"))
      .mockResolvedValueOnce([row("user", { A: "1" })]);
    const { cache } = cacheWith(read);
    const failed = await cache.get();
    expect(failed.scan).toMatchObject({ state: "error", error: "reg.exe unavailable" });
    expect(cache.status()).toMatchObject({ state: "error", error: "reg.exe unavailable" });
    const recovered = await cache.get();
    expect(recovered.scan.state).toBe("ready");
    expect(recovered.scan.error).toBeUndefined();
    expect(cache.status().state).toBe("ready");
  });

  it("backs off failing status polls until the retry window elapses", async () => {
    const read = vi.fn().mockRejectedValue(new Error("access denied"));
    const { cache, advance } = cacheWith(read);
    const failed = await cache.get();
    expect(failed.scan.state).toBe("error");
    expect(cache.status()).toMatchObject({ state: "error", stale: false });
    advance(2_999);
    expect(cache.status().stale).toBe(false);
    advance(1);
    expect(cache.status().stale).toBe(true);
    // Only the status projection is gated; an explicit read still retries.
    await cache.get();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("drops cached values after invalidate so the next read is fresh", async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce([row("user", { A: "1" })])
      .mockResolvedValueOnce([row("user", { A: "2" })]);
    const { cache } = cacheWith(read);
    await cache.get();
    cache.invalidate();
    const next = await cache.get();
    expect(read).toHaveBeenCalledTimes(2);
    expect(next.domains[0]?.values.A).toBe("2");
    expect(next.scan.revision).toBe(2);
  });

  it("shares one snapshot when callers request the same domains in another order", async () => {
    const read = vi.fn(async (ids: readonly OsDomain[]) => ids.map((id) => row(id, { A: id })));
    const { cache } = cacheWith(read);
    await cache.get(["user", "sys"]);
    const second = await cache.get(["sys", "user"]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(second.scan.stale).toBe(false);
  });

  it("refresh() always awaits a new revision", async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce([row("user", { A: "1" })])
      .mockResolvedValueOnce([row("user", { A: "2" })]);
    const { cache } = cacheWith(read);
    await cache.get();
    const next = await cache.refresh(["user"], "write");
    expect(read).toHaveBeenCalledTimes(2);
    expect(next.scan.revision).toBe(2);
    expect(next.scan.trigger).toBe("write");
  });

  it("never reuses a snapshot when cacheMs is zero", async () => {
    const read = vi.fn(async () => [row("user", { A: String(read.mock.calls.length) })]);
    const { cache } = cacheWith(read, 0);
    await cache.get();
    await cache.get();
    expect(read).toHaveBeenCalledTimes(2);
    expect(cache.status().stale).toBe(true);
  });

  it("reports idle before a scan and error for an empty read", async () => {
    const read = vi.fn(async () => [] as OsDomainRead[]);
    const { cache } = cacheWith(read);
    expect(cache.status().state).toBe("idle");
    const result = await cache.get();
    expect(result.scan).toMatchObject({
      state: "error",
      error: "no OS domains were read",
      available: 0,
      total: 2,
    });
    expect(cache.status().state).toBe("error");
  });

  it("drops stale values when the background refresh fails", async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce([row("user", { A: "1" })])
      .mockRejectedValueOnce(new Error("access denied"));
    const { cache, advance } = cacheWith(read);
    await cache.get();
    advance(101);
    const stale = await cache.get();
    expect(stale.scan.stale).toBe(true);
    await vi.waitFor(() => expect(cache.status().state).toBe("error"));
    expect(cache.status().error).toBe("access denied");
    expect(cache.status().available).toBe(0);
  });

  it("normalizes duplicate domains and keeps unresolved counts in the status", async () => {
    const read = vi.fn(async (ids: readonly OsDomain[]) => [
      { ...row("user", { A: "$HOME" }), unresolved: ["A"] },
      ...ids.filter((id) => id === "sys").map(() => row("sys", { B: "2" })),
    ]);
    const { cache } = cacheWith(read);
    const result = await cache.get(["user", "user", "sys"]);
    expect(read.mock.calls[0]?.[0]).toEqual(["user", "sys"]);
    expect(result.scan.domains[0]).toMatchObject({ unresolved: 1 });
  });

  it("refuses new reads after dispose", async () => {
    const read = vi.fn(async () => [row("user", { A: "1" })]);
    const { cache } = cacheWith(read);
    cache.dispose();
    const result = await cache.get();
    expect(result.scan).toMatchObject({ state: "error", error: "inventory disposed" });
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps a newer snapshot when an invalidated scan fails late", async () => {
    let rejectStale!: (reason: Error) => void;
    let resolveFresh!: (rows: OsDomainRead[]) => void;
    const stale = new Promise<OsDomainRead[]>((_resolve, reject) => {
      rejectStale = reject;
    });
    const fresh = new Promise<OsDomainRead[]>((resolve) => {
      resolveFresh = resolve;
    });
    const read = vi.fn().mockReturnValueOnce(stale).mockReturnValueOnce(fresh);
    const { cache } = cacheWith(read);
    const staleScan = cache.get();
    cache.invalidate();
    const freshScan = cache.get();
    resolveFresh([row("user", { A: "2" })]);
    const published = await freshScan;
    expect(published.scan.state).toBe("ready");
    rejectStale(new Error("stale access denied"));
    const failed = await staleScan;
    expect(failed.scan).toMatchObject({ state: "error", error: "stale access denied" });
    // The late failure neither deleted the newer entry nor poisoned failures.
    expect(cache.status()).toMatchObject({
      state: "ready",
      stale: false,
      revision: published.scan.revision,
    });
    const again = await cache.get();
    expect(again.scan.revision).toBe(published.scan.revision);
    expect(again.domains[0]?.values.A).toBe("2");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not record a failure from a scan detached by dispose", async () => {
    let rejectScan!: (reason: Error) => void;
    const read = vi.fn(
      () =>
        new Promise<OsDomainRead[]>((_resolve, reject) => {
          rejectScan = reject;
        }),
    );
    const { cache } = cacheWith(read);
    const pending = cache.get();
    cache.dispose();
    rejectScan(new Error("reader torn down"));
    const result = await pending;
    expect(result.scan).toMatchObject({ state: "error", error: "reader torn down" });
    expect(cache.status()).toMatchObject({ state: "idle" });
    expect(cache.status().error).toBeUndefined();
  });
});
