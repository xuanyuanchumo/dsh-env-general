import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { Config, EnvRuntimeService } from "../src/index.js";
import type { RuntimeSpec, SourceHealth, SourceSpec } from "../src/types.js";

const temporary: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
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

function runtime(overrides: Partial<RuntimeSpec> = {}): RuntimeSpec {
  return {
    id: "go",
    displayName: "Go",
    adapter: "native",
    envKey: "DSH_GO_HOME",
    root: "",
    binSubdir: "bin",
    exe: "go",
    versionArgs: ["version"],
    sources: [],
    ...overrides,
  } as RuntimeSpec;
}

function serviceWith(dir: string, runtimes: RuntimeSpec[], options: Partial<Config> = {}) {
  const ctx = new Context();
  ctx.provide("envCore", {
    ledger: async () => ({ managed: {} }),
    resolve: async () => ({ values: {} }),
  } as never);
  return new EnvRuntimeService(ctx, Config({ dataDir: dir, offline: true, runtimes, ...options }));
}

describe("install, launcher and removal guards", () => {
  it("rejects unsafe installs and offline work after cleaning a broken launcher install", async () => {
    const dir = await dataDir("dsh-env-install-guards-");
    const nativeRoot = join(dir, "go");
    const broken = join(nativeRoot, "1.2.3", "bin");
    await mkdir(broken, { recursive: true });
    const nativeSpec = runtime({
      root: nativeRoot,
      launchers: [{ name: "go", script: "bin/go.js" }],
    });
    const native = serviceWith(dir, [nativeSpec]);
    await expect(native.install("go", "1.2.3")).rejects.toMatchObject({ code: "E_NETWORK" });
    await expect(stat(join(nativeRoot, "1.2.3"))).rejects.toMatchObject({ code: "ENOENT" });

    const managed = serviceWith(dir, [
      runtime({
        id: "node",
        displayName: "Node",
        root: join(dir, "node"),
        adapter: "fnm",
        exe: "node",
      }),
    ]);
    await expect(managed.install("node", "../evil")).rejects.toMatchObject({
      code: "E_VERSION_NOT_FOUND",
    });
  });

  it("validates and writes package launchers", async () => {
    const dir = await dataDir("dsh-env-launchers-");
    const service = serviceWith(dir, [runtime({ root: join(dir, "go") })]);
    const internals = service as unknown as {
      launchersFor(
        entry: { bin?: Record<string, string> },
        spec: RuntimeSpec,
      ): Array<{ name: string; script: string }>;
      materializeLaunchers(
        target: string,
        launchers: Array<{ name: string; script: string }>,
      ): Promise<void>;
    };
    expect(internals.launchersFor({ bin: {} }, runtime({ root: dir }))).toEqual([]);

    const target = join(dir, "pkg");
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "cli.js"), "");
    await expect(
      internals.materializeLaunchers(target, [{ name: "bad/name", script: "cli.js" }]),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      internals.materializeLaunchers(target, [{ name: "ok", script: "" }]),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      internals.materializeLaunchers(target, [{ name: "ok", script: "../escape.js" }]),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      internals.materializeLaunchers(target, [{ name: "ok", script: "missing.js" }]),
    ).rejects.toMatchObject({ code: "E_VERIFY_FAILED" });

    const dynamic = internals.launchersFor({ bin: { demo: "cli.js" } }, runtime({ root: dir }));
    expect(dynamic).toEqual([{ name: "demo", script: "cli.js" }]);
    await internals.materializeLaunchers(target, dynamic);
    const shim = await readFile(
      join(target, process.platform === "win32" ? "demo.cmd" : "demo"),
      "utf8",
    );
    expect(shim).toContain("cli.js");
  });

  it("refuses to remove a cached path outside every root", async () => {
    const dir = await dataDir("dsh-env-remove-outside-");
    const service = serviceWith(dir, [runtime({ root: join(dir, "go") })]);
    const internals = service as unknown as {
      installedCache: Map<string, { at: number; versions: string[] }>;
      versionPathCache: Map<string, string>;
    };
    internals.installedCache.set("go", { at: Date.now(), versions: ["1.2.3"] });
    internals.versionPathCache.set("go@1.2.3", join(dir, "outside", "1.2.3"));
    await expect(service.remove("go", "1.2.3")).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
      message: expect.stringContaining("outside"),
    });
  });

  it("reports source health snapshots and a missing core service", async () => {
    const dir = await dataDir("dsh-env-source-health-");
    const spec = runtime({
      root: join(dir, "go"),
      sources: [
        { id: "a", kind: "custom", url: "https://a.test", format: "json" },
        { id: "b", kind: "custom", url: "https://b.test", format: "json" },
      ],
    });
    const service = serviceWith(dir, [spec], { offline: false });
    const internals = service as unknown as {
      sourceIndex: {
        indexFor(...args: unknown[]): Promise<Array<Record<string, unknown>>>;
        health: Map<string, SourceHealth>;
      };
    };
    vi.spyOn(internals.sourceIndex, "indexFor").mockResolvedValue([]);
    internals.sourceIndex.health.set("go|a|https://a.test|json|unsigned", {
      ok: false,
      at: 0,
      error: "offline",
      stale: true,
    });
    await expect(service.testSources("go")).resolves.toEqual([
      { id: "a", ok: false, count: 0, error: "offline", stale: true },
      { id: "b", ok: true, count: 0, latencyMs: expect.any(Number) },
    ]);

    const bare = new EnvRuntimeService(
      new Context(),
      Config({ dataDir: dir, offline: true, runtimes: [runtime({ root: join(dir, "go") })] }),
    );
    await expect(bare.current("go", "project")).rejects.toMatchObject({
      code: "E_STATE_INCONSISTENT",
    });
  });
});

describe("signature keyring configuration", () => {
  const rawKey = Buffer.alloc(32, 7).toString("base64");

  it("accepts overlap keyrings and rejects malformed ones at addSource", async () => {
    const dir = await dataDir("dsh-env-keyring-");
    const service = serviceWith(dir, [runtime()]);
    const base = { url: "https://mirror.test/index.json", format: "json" as const };

    const added = await service.addSource("go", {
      ...base,
      id: "signed",
      indexSignature: {
        algorithm: "ed25519-sha256",
        publicKeys: [{ id: "2026-a", publicKey: rawKey }],
        url: "{url}.sig",
        format: "manifest",
        maxValidityMs: 60 * 86_400_000,
      },
    });
    expect(added.indexSignature?.publicKeys).toEqual([{ id: "2026-a", publicKey: rawKey }]);
    expect(added.indexSignature?.maxValidityMs).toBe(60 * 86_400_000);

    await expect(
      service.addSource("go", {
        ...base,
        id: "dup",
        indexSignature: {
          algorithm: "ed25519-sha256",
          publicKeys: [
            { id: "a", publicKey: rawKey },
            { id: "a", publicKey: rawKey },
          ],
          url: "{url}.sig",
        },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });

    await expect(
      service.addSource("go", {
        ...base,
        id: "nokey",
        indexSignature: { algorithm: "ed25519-sha256", url: "{url}.sig" },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });

    await expect(
      service.addSource("go", {
        ...base,
        id: "badcap",
        signature: {
          algorithm: "ed25519-sha256",
          publicKey: rawKey,
          url: "{url}.sig",
          maxValidityMs: 1_000,
        },
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });

    await expect(
      service.addSource("go", {
        ...base,
        id: "rawcap",
        indexSignature: {
          algorithm: "ed25519-sha256",
          publicKey: rawKey,
          url: "{url}.sig",
          maxValidityMs: 1_000,
        },
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });

    await expect(
      service.addSource("go", {
        ...base,
        id: "negcap",
        indexSignature: {
          algorithm: "ed25519-sha256",
          publicKey: rawKey,
          url: "{url}.sig",
          format: "manifest",
          maxValidityMs: -1,
        },
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
  });

  it("keeps the legacy cache fingerprint and extends it only for keyrings", async () => {
    const dir = await dataDir("dsh-env-fingerprint-");
    const service = serviceWith(dir, [runtime()]);
    const internals = service as unknown as {
      sourceIndex: { key(runtimeId: string, source: SourceSpec): string };
    };
    const legacy: SourceSpec = {
      id: "s",
      kind: "custom",
      url: "https://m.test/i.json",
      format: "json",
      indexSignature: {
        algorithm: "ed25519-sha256",
        publicKey: rawKey,
        url: "{url}.sig",
      },
    };
    // The pre-keyring formula must stay byte-for-byte identical so an upgrade
    // keeps cached indexes and accepted manifest sequences.
    const digest = createHash("sha256")
      .update(`ed25519-sha256\0raw\0{url}.sig\0${rawKey}`)
      .digest("hex");
    expect(internals.sourceIndex.key("go", legacy)).toBe(
      `go|s|https://m.test/i.json|json|${digest}`,
    );

    const withRing: SourceSpec = {
      ...legacy,
      indexSignature: {
        ...legacy.indexSignature!,
        publicKeys: [{ id: "b", publicKey: rawKey }],
      },
    };
    expect(internals.sourceIndex.key("go", withRing)).not.toBe(
      internals.sourceIndex.key("go", legacy),
    );

    // maxValidityMs is a local verification policy, not part of the trust
    // root: changing it must not reset the accepted sequence history.
    const withCap: SourceSpec = {
      ...legacy,
      indexSignature: { ...legacy.indexSignature!, maxValidityMs: 0 },
    };
    expect(internals.sourceIndex.key("go", withCap)).toBe(internals.sourceIndex.key("go", legacy));

    // Revocation and key-level expiry are trust policy, not key material: they
    // must not reset the accepted sequence history either.
    const withStatus: SourceSpec = {
      ...legacy,
      indexSignature: {
        ...legacy.indexSignature!,
        publicKeys: [
          { id: "b", publicKey: rawKey, revoked: true, notAfter: "2020-01-01T00:00:00.000Z" },
        ],
      },
    };
    const plainRing: SourceSpec = {
      ...legacy,
      indexSignature: { ...legacy.indexSignature!, publicKeys: [{ id: "b", publicKey: rawKey }] },
    };
    expect(internals.sourceIndex.key("go", withStatus)).toBe(
      internals.sourceIndex.key("go", plainRing),
    );
  });

  it("rejects an all-revoked keyring and preserves key status through addSource", async () => {
    const dir = await dataDir("dsh-env-revoke-");
    const service = serviceWith(dir, [runtime()]);
    const base = { url: "https://mirror.test/index.json", format: "json" as const };

    await expect(
      service.addSource("go", {
        ...base,
        id: "allrevoked",
        indexSignature: {
          algorithm: "ed25519-sha256",
          publicKeys: [{ publicKey: rawKey, revoked: true }],
          url: "{url}.sig",
        },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });

    // A non-canonical notAfter is a signature configuration error.
    await expect(
      service.addSource("go", {
        ...base,
        id: "badexpiry",
        indexSignature: {
          algorithm: "ed25519-sha256",
          publicKeys: [{ publicKey: rawKey, notAfter: "2027-01-01" }],
          url: "{url}.sig",
        },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });

    // A mixed keyring keeps one active key and round-trips the status fields.
    const nextKey = Buffer.alloc(32, 8).toString("base64");
    const added = await service.addSource("go", {
      ...base,
      id: "mixed",
      indexSignature: {
        algorithm: "ed25519-sha256",
        publicKeys: [
          { id: "old", publicKey: rawKey, revoked: true },
          { id: "new", publicKey: nextKey, notAfter: "2027-01-01T00:00:00.000Z" },
        ],
        url: "{url}.sig",
      },
    });
    expect(added.indexSignature?.publicKeys).toEqual([
      { id: "old", publicKey: rawKey, revoked: true },
      { id: "new", publicKey: nextKey, notAfter: "2027-01-01T00:00:00.000Z" },
    ]);
  });
});
