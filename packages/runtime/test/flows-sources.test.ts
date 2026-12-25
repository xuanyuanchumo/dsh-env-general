import { generateKeyPairSync } from "node:crypto";

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "dsh-env-core";
import {
  Config,
  EnvRuntimeService,
  metricsSnapshot,
  resetMetrics,
  type RuntimeSpec,
} from "../src/index.js";
import { cleanupFlows, serve, temporary } from "./flows-support.js";

afterEach(cleanupFlows);
describe("runtime service native lifecycle", () => {
  it("adds, updates, probes and removes sources while rejecting unsafe URLs", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-source-"));
    temporary.push(dataDir);
    const base = await serve(JSON.stringify([{ version: "1.0.0", url: "/x.tgz" }]));
    const ctx = new Context();
    new EnvService(
      ctx,
      {
        storageBackend: "json",
        dataDir,
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const spec: RuntimeSpec = {
      id: "demo",
      displayName: "Demo",
      adapter: "native",
      envKey: "DSH_DEMO_HOME",
      root: join(dataDir, "rt"),
      binSubdir: "",
      exe: "demo",
      versionArgs: ["--version"],
      sources: [{ id: "official", kind: "official", url: `${base}/index.json`, format: "json" }],
    };
    const service = new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [spec] }));
    const jwk = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" });
    if (!jwk.x) throw new Error("missing Ed25519 JWK x");
    const publicKey = Buffer.from(jwk.x, "base64url").toString("base64");

    const added = await service.addSource("demo", {
      id: "local",
      kind: "custom",
      url: `${base}/index.json`,
      format: "json",
    });
    expect(added.id).toBe("local");
    expect(await service.testSources("demo", "local")).toEqual([
      { id: "local", ok: true, count: 1, latencyMs: expect.any(Number) },
    ]);
    const scored = await service.sources("demo");
    expect(scored.find((source) => source.id === "official")?.score).toBe(80);
    const local = scored.find((source) => source.id === "local");
    expect(local?.health?.confidence).toBe(0.65);
    expect(local?.health?.latencyMs).toBeGreaterThanOrEqual(1);
    expect(local?.score).toBeGreaterThan(72);
    const customDefault = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, runtimes: [spec], defaultMirror: "custom" }),
    );
    expect((await customDefault.sources("demo"))[0]?.score).toBe(70);
    await expect(
      service.addSource("demo", {
        id: "official",
        kind: "custom",
        url: `${base}/index.json`,
        format: "json",
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(service.removeSource("demo", "official")).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
    const updated = await service.addSource("demo", {
      id: "local",
      kind: "custom",
      url: "https://x.test/index.json",
      format: "json",
    });
    expect(updated.url).toBe("https://x.test/index.json");
    expect((await service.sources("demo")).map(({ id, builtin }) => ({ id, builtin }))).toEqual([
      { id: "official", builtin: true },
      { id: "local", builtin: false },
    ]);
    await expect(
      service.addSource("demo", { id: "bad", kind: "custom", url: "ftp://x", format: "json" }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      service.addSource("demo", {
        id: "bad-format",
        kind: "custom",
        url: "https://x.test/index",
        format: "yaml" as never,
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      service.addSource("demo", {
        id: "bad id",
        kind: "custom",
        url: "https://x.test/index",
        format: "json",
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      service.addSource("demo", {
        id: "bad-priority",
        kind: "custom",
        url: "https://x.test/index",
        format: "json",
        priority: Number.NaN,
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    const signed = await service.addSource("demo", {
      id: "signed",
      kind: "custom",
      url: "https://x.test/index",
      format: "json",
      signature: {
        algorithm: "ed25519-sha256",
        publicKey,
        url: "{url}.sig",
      },
      indexSignature: {
        algorithm: "ed25519-sha256",
        publicKey,
        url: "{url}.idx.sig",
      },
    });
    expect(signed.signature?.algorithm).toBe("ed25519-sha256");
    expect(signed.indexSignature?.url).toBe("{url}.idx.sig");
    expect(signed.indexSignature?.format).toBe("raw");
    const manifest = await service.addSource("demo", {
      id: "manifest",
      kind: "custom",
      url: "https://x.test/manifest-index",
      format: "json",
      indexSignature: {
        algorithm: "ed25519-sha256",
        publicKey,
        url: "{url}.sig",
        format: "manifest",
      },
    });
    expect(manifest.indexSignature?.format).toBe("manifest");
    await expect(
      service.addSource("demo", {
        id: "manifest-archive",
        kind: "custom",
        url: "https://x.test/archive",
        format: "json",
        signature: {
          algorithm: "ed25519-sha256",
          publicKey,
          url: "{url}.sig",
          format: "manifest",
        },
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      service.addSource("demo", {
        id: "bad-format",
        kind: "custom",
        url: "https://x.test/index",
        format: "json",
        indexSignature: {
          algorithm: "ed25519-sha256",
          publicKey,
          url: "{url}.sig",
          format: "bundle" as never,
        },
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      service.addSource("demo", {
        id: "bad-algorithm",
        kind: "custom",
        url: "https://x.test/index",
        format: "json",
        signature: { algorithm: "rsa-sha256" as never, publicKey, url: "https://x.test/sig" },
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      service.addSource("demo", {
        id: "bad-key",
        kind: "custom",
        url: "https://x.test/index",
        format: "json",
        signature: {
          algorithm: "ed25519-sha256",
          publicKey: "not-a-key",
          url: "https://x.test/sig",
        },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });
    await expect(
      service.addSource("demo", {
        id: "bad-index-key",
        kind: "custom",
        url: "https://x.test/index",
        format: "json",
        indexSignature: {
          algorithm: "ed25519-sha256",
          publicKey: "not-a-key",
          url: "{url}.sig",
        },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });
    await expect(
      service.addSource("demo", {
        id: "bad-signature-url",
        kind: "custom",
        url: "https://x.test/index",
        format: "json",
        signature: {
          algorithm: "ed25519-sha256",
          publicKey,
          url: "file:///tmp/sig",
        },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });
    expect(await service.removeSource("demo", "local")).toEqual({
      runtimeId: "demo",
      sourceId: "local",
      removed: true,
    });
    await expect(service.removeSource("demo", "local")).rejects.toMatchObject({
      code: "E_VALUE_INVALID",
    });
  });

  it("validates GPG, threshold and revocation-list source policy and exposes metrics", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-policy-"));
    temporary.push(dataDir);
    const ctx = new Context();
    new EnvService(
      ctx,
      {
        storageBackend: "json",
        dataDir,
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const spec: RuntimeSpec = {
      id: "demo",
      displayName: "Demo",
      adapter: "native",
      envKey: "DSH_DEMO_HOME",
      root: join(dataDir, "rt"),
      binSubdir: "",
      exe: "demo",
      versionArgs: ["--version"],
      sources: [],
    };
    const service = new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [spec] }));
    const jwk = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" });
    if (!jwk.x) throw new Error("missing Ed25519 JWK x");
    const publicKey = Buffer.from(jwk.x, "base64url").toString("base64");
    const base = {
      id: "p",
      kind: "custom" as const,
      url: "https://x.test/index",
      format: "json" as const,
    };

    // GPG requires a keyring and is archive-only.
    await expect(
      service.addSource("demo", {
        ...base,
        id: "gpg-no-ring",
        signature: { algorithm: "gpg", url: "{url}.asc" },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });
    await expect(
      service.addSource("demo", {
        ...base,
        id: "gpg-index",
        indexSignature: { algorithm: "gpg", gpgKeyring: "/ring.gpg", url: "{url}.asc" } as never,
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    const gpg = await service.addSource("demo", {
      ...base,
      id: "gpg-ok",
      signature: { algorithm: "gpg", gpgKeyring: "/ring.gpg", url: "{url}.asc" },
    });
    expect(gpg.signature?.algorithm).toBe("gpg");
    await expect(
      service.addSource("demo", {
        ...base,
        id: "gpg-manifest",
        signature: {
          algorithm: "gpg",
          gpgKeyring: "/ring.gpg",
          url: "{url}.asc",
          format: "manifest",
        },
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      service.addSource("demo", {
        ...base,
        id: "gpg-threshold",
        signature: { algorithm: "gpg", gpgKeyring: "/ring.gpg", url: "{url}.asc", threshold: 2 },
      }),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });

    // Threshold bounds and key-count / format constraints fail closed.
    for (const threshold of [0, 9, 1.5]) {
      await expect(
        service.addSource("demo", {
          ...base,
          id: `thr-${threshold}`,
          signature: { algorithm: "ed25519-sha256", publicKey, url: "{url}.sig", threshold },
        }),
      ).rejects.toThrow();
    }
    await expect(
      service.addSource("demo", {
        ...base,
        id: "thr-exceeds",
        signature: { algorithm: "ed25519-sha256", publicKey, url: "{url}.sig", threshold: 2 },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });
    await expect(
      service.addSource("demo", {
        ...base,
        id: "thr-manifest",
        indexSignature: {
          algorithm: "ed25519-sha256",
          publicKey,
          url: "{url}.sig",
          format: "manifest",
          threshold: 2,
        },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });

    // Revocation list ids are validated and persisted as trust policy.
    await expect(
      service.addSource("demo", {
        ...base,
        id: "crl-bad",
        signature: {
          algorithm: "ed25519-sha256",
          publicKey,
          url: "{url}.sig",
          revokedKeyIds: ["bad id!"],
        },
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });
    const otherJwk = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" });
    if (!otherJwk.x) throw new Error("missing Ed25519 JWK x");
    const otherPublicKey = Buffer.from(otherJwk.x, "base64url").toString("base64");
    const crl = await service.addSource("demo", {
      ...base,
      id: "crl-ok",
      signature: {
        algorithm: "ed25519-sha256",
        publicKeys: [
          { id: "a", publicKey },
          { id: "b", publicKey: otherPublicKey },
        ],
        url: "{url}.sig",
        revokedKeyIds: ["a"],
      },
    });
    expect(crl.signature?.revokedKeyIds).toContain("a");

    // Observability surface: counters and canonical audit export.
    resetMetrics();
    const metrics = service.metrics();
    expect(metrics.signatureAttempts).toBe(0);
    const audit = service.metricsAudit();
    expect(audit.rows.length).toBeGreaterThan(0);
    expect(audit.generatedAt).toBeTruthy();
    expect(audit.rows[0]).toHaveProperty("metric");
    expect(audit.rows[0]).toHaveProperty("value");
    expect(metricsSnapshot().signatureAttempts).toBe(0);
  });
});
