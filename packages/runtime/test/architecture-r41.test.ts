import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { Config, EnvRuntimeService } from "../src/index.js";
import { Config as ServiceConfig } from "../src/service.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

interface CacheView {
  adapterCache: Map<string, unknown>;
  rootCache: Map<string, unknown>;
  installedCache: Map<string, unknown>;
  locationCache: Map<string, unknown>;
  versionPathCache: Map<string, unknown>;
  sourceIndex: {
    cache: Map<string, unknown>;
    inflight: Map<string, unknown>;
    health: Map<string, unknown>;
  };
}

describe("R41 runtime module boundaries", () => {
  it("keeps service.ts config re-exports identical to the package entry", () => {
    expect(ServiceConfig).toBe(Config);
  });

  it("drops read-side caches when the service is disposed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-r41-"));
    temporary.push(dir);
    const ctx = new Context();
    ctx.provide("envCore", {
      ledger: async () => ({ managed: {} }),
      resolve: async () => ({ values: {} }),
    } as never);
    const service = new EnvRuntimeService(ctx, Config({ dataDir: dir, offline: true }));
    await service.list();

    const caches = service as unknown as CacheView;
    caches.adapterCache.set("node", Promise.resolve("native"));
    caches.rootCache.set("native", Promise.resolve(dir));
    caches.installedCache.set("node", { at: Date.now(), versions: ["24.0.0"] });
    caches.locationCache.set("node", { at: Date.now(), locations: new Map() });
    caches.versionPathCache.set("node|24.0.0", dir);
    caches.sourceIndex.cache.set("node|official", { at: Date.now(), rows: [] });
    caches.sourceIndex.inflight.set("node|official", Promise.resolve([]));
    caches.sourceIndex.health.set("node|official", {
      ok: true,
      failures: 0,
      checkedAt: 0,
    } as never);

    service.dispose();

    const cacheNames = [
      "adapterCache",
      "rootCache",
      "installedCache",
      "locationCache",
      "versionPathCache",
    ] as const;
    for (const name of cacheNames) {
      expect(caches[name]).toBeInstanceOf(Map);
      expect(caches[name].size).toBe(0);
    }
    expect(caches.sourceIndex.cache.size).toBe(0);
    expect(caches.sourceIndex.inflight.size).toBe(0);
    expect(caches.sourceIndex.health.size).toBe(0);
  });
});
