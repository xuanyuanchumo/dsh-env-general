import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { Config, EnvRuntimeService } from "../src/index.js";
import type { RuntimeSpec, SourceHealth, SourceSpec } from "../src/types.js";

const temporary: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((done) => {
          server.close(() => done());
        }),
    ),
  );
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

async function dataDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

async function serve(body: string): Promise<string> {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(body);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server did not bind");
  return `http://127.0.0.1:${address.port}/index.json`;
}

function runtime(url: string): RuntimeSpec {
  return {
    id: "demo",
    displayName: "Demo",
    adapter: "native",
    envKey: "DSH_DEMO_HOME",
    root: "",
    binSubdir: "",
    exe: "demo",
    versionArgs: ["--version"],
    sources: [{ id: "official", kind: "official", url, format: "json" }],
  } as RuntimeSpec;
}

function serviceWith(dir: string, spec: RuntimeSpec, offline = false): EnvRuntimeService {
  const ctx = new Context();
  ctx.provide("envCore", {
    ledger: async () => ({ managed: {} }),
    resolve: async () => ({ values: {} }),
  } as never);
  return new EnvRuntimeService(ctx, Config({ dataDir: dir, offline, runtimes: [spec] }));
}

interface SourceIndexInternals {
  health: Map<string, SourceHealth>;
  key(runtimeId: string, source: SourceSpec): string;
  score(source: SourceSpec, health?: SourceHealth): number;
  nextLatency(key: string, sampleMs: number): number;
  indexFor(...args: unknown[]): Promise<Array<Record<string, unknown>>>;
}

type Internals = { sourceIndex: SourceIndexInternals };

describe("source latency probing and scoring (R24)", () => {
  it("records probe latency and lifts the score above the unprobed value", async () => {
    const dir = await dataDir("dsh-env-latency-probe-");
    const url = await serve(JSON.stringify([{ version: "1.0.0", url: "/x.tgz" }]));
    const service = serviceWith(dir, { ...runtime(url), root: join(dir, "rt") });

    const before = (await service.sources("demo"))[0];
    expect(before?.health).toBeUndefined();
    expect(before?.score).toBe(80);

    const probes = await service.testSources("demo");
    expect(probes).toEqual([{ id: "official", ok: true, count: 1, latencyMs: expect.any(Number) }]);
    expect(probes[0]?.latencyMs).toBeGreaterThanOrEqual(1);

    const after = (await service.sources("demo"))[0];
    expect(after?.health?.latencyMs).toBe(probes[0]?.latencyMs);
    expect(after?.health?.confidence).toBe(0.65);
    // Availability (20 + 80 * 0.65 = 72) + mirror preference (10) + latency bonus.
    expect(after?.score).toBeGreaterThan(82);
    expect(after?.score).toBeLessThanOrEqual(87);
  });

  it("adds the bounded latency bonus only for fresh successful probes", async () => {
    const dir = await dataDir("dsh-env-latency-buckets-");
    const source: SourceSpec = {
      id: "official",
      kind: "official",
      url: "https://example.test/index.json",
      format: "json",
    };
    const service = serviceWith(dir, runtime(source.url), true);
    const internals = service as unknown as Internals;
    const key = internals.sourceIndex.key("demo", source);
    const scoreWith = (health: SourceHealth): number => internals.sourceIndex.score(source, health);

    const fresh = (latencyMs: number): SourceHealth => ({
      ok: true,
      at: 1,
      latencyMs,
    });
    // Availability without confidence is 100, mirror preference is 10.
    expect(scoreWith(fresh(50))).toBe(115);
    expect(scoreWith(fresh(100))).toBe(115);
    expect(scoreWith(fresh(1050))).toBe(112.5);
    expect(scoreWith(fresh(2000))).toBe(110);
    expect(scoreWith(fresh(5000))).toBe(110);
    expect(scoreWith({ ok: true, at: 1, confidence: 0.65, latencyMs: 100 })).toBe(87);
    // Stale and failed records never earn the latency bonus.
    expect(scoreWith({ ok: false, at: 1, stale: true, latencyMs: 10 })).toBe(65);
    expect(scoreWith({ ok: false, at: 1, latencyMs: 10 })).toBe(30);

    internals.sourceIndex.health.set(key, fresh(100));
    expect((await service.sources("demo"))[0]?.score).toBe(115);
  });

  it("keeps an EMA of repeated latency samples", async () => {
    const dir = await dataDir("dsh-env-latency-ema-");
    const service = serviceWith(dir, runtime("https://example.test/index.json"), true);
    const internals = service as unknown as Internals;
    const key = internals.sourceIndex.key("demo", {
      id: "official",
      kind: "official",
      url: "https://example.test/index.json",
      format: "json",
    });
    expect(internals.sourceIndex.nextLatency(key, 120)).toBe(120);
    internals.sourceIndex.health.set(key, { ok: true, at: 1, latencyMs: 100 });
    expect(internals.sourceIndex.nextLatency(key, 200)).toBe(130);
    internals.sourceIndex.health.set(key, { ok: true, at: 1, latencyMs: 50 });
    expect(internals.sourceIndex.nextLatency(key, 20)).toBe(41);
  });

  it("reports probe failures without a latency sample", async () => {
    const dir = await dataDir("dsh-env-latency-failure-");
    const service = serviceWith(dir, runtime("https://example.test/index.json"), true);
    const internals = service as unknown as Internals;
    vi.spyOn(internals.sourceIndex, "indexFor").mockRejectedValue(new Error("index offline"));
    const probes = await service.testSources("demo");
    expect(probes).toEqual([{ id: "official", ok: false, count: 0, error: "index offline" }]);
    expect(internals.sourceIndex.health.size).toBe(0);
  });
});
