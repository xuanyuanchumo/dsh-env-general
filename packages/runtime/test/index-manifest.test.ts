import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "dsh-env-core";
import {
  Config,
  EnvRuntimeService,
  INDEX_MANIFEST_SCHEMA,
  INDEX_MANIFEST_VERSION,
  indexManifestMessage,
  type RuntimeSpec,
} from "../src/index.js";

const temporary: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))),
  );
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

function boot(dataDir: string, spec: RuntimeSpec): EnvRuntimeService {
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
  return new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [spec] }));
}

describe("signed index manifests", () => {
  it("persists the accepted sequence and rejects stale or reused manifests", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-manifest-"));
    temporary.push(dataDir);
    const pair = generateKeyPairSync("ed25519");
    const jwk = pair.publicKey.export({ format: "jwk" });
    if (!jwk.x) throw new Error("missing Ed25519 JWK x");
    const publicKey = Buffer.from(jwk.x, "base64url").toString("base64");

    let version = "1.2.3";
    let sequence = 1;
    let expiresInMs = 3_600_000;
    let base = "";
    const body = (): string => JSON.stringify([{ version, url: `${base}/demo.tgz` }]);
    const signature = (): Buffer => {
      const target = `${base}/index.json`;
      const now = Date.now();
      const fields = {
        sha256: createHash("sha256").update(body()).digest("hex"),
        issuedAt: new Date(now - 1_000).toISOString(),
        expiresAt: new Date(now + expiresInMs).toISOString(),
        sequence,
        url: target,
      };
      return Buffer.from(
        JSON.stringify({
          schema: INDEX_MANIFEST_SCHEMA,
          version: INDEX_MANIFEST_VERSION,
          algorithm: "ed25519-sha256",
          sha256: fields.sha256,
          issuedAt: fields.issuedAt,
          expiresAt: fields.expiresAt,
          sequence: fields.sequence,
          signature: sign(null, indexManifestMessage(fields), pair.privateKey).toString("base64"),
        }),
      );
    };

    const server = createServer((request, response) => {
      if (request.url === "/index.json") {
        response.end(body());
        return;
      }
      if (request.url === "/index.json.sig") {
        response.end(signature());
        return;
      }
      response.statusCode = 404;
      response.end("missing");
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind");
    base = `http://127.0.0.1:${address.port}`;

    const spec: RuntimeSpec = {
      id: "demo",
      displayName: "Demo",
      adapter: "native",
      envKey: "DSH_DEMO_HOME",
      root: join(dataDir, "runtimes", "demo"),
      binSubdir: "bin",
      exe: "demo",
      versionArgs: ["--version"],
      sources: [
        {
          id: "manifest",
          kind: "custom",
          url: `${base}/index.json`,
          format: "json",
          indexSignature: {
            algorithm: "ed25519-sha256",
            publicKey,
            url: "{url}.sig",
            format: "manifest",
          },
        },
      ],
    };
    const service = boot(dataDir, spec);
    expect(await service.testSources("demo")).toMatchObject([
      { id: "manifest", ok: true, count: 1 },
    ]);

    // Same sequence with different bytes is a replay/rollback attempt.
    version = "1.2.4";
    expect(await service.testSources("demo")).toMatchObject([
      { id: "manifest", ok: false, error: expect.stringContaining("already used") },
    ]);

    sequence = 2;
    expect(await service.testSources("demo")).toMatchObject([{ id: "manifest", ok: true }]);

    // A fresh service must remember the persisted sequence across restarts.
    const restarted = boot(dataDir, spec);
    sequence = 1;
    expect(await restarted.testSources("demo")).toMatchObject([
      { id: "manifest", ok: false, error: expect.stringContaining("older") },
    ]);
    sequence = 2;
    version = "1.2.5";
    expect(await restarted.testSources("demo")).toMatchObject([
      { id: "manifest", ok: false, error: expect.stringContaining("already used") },
    ]);
    sequence = 3;
    expect(await restarted.testSources("demo")).toMatchObject([{ id: "manifest", ok: true }]);

    // A manifest shorter than the cache TTL must not be reused after expiry.
    expiresInMs = 200;
    sequence = 4;
    version = "1.2.6";
    expect(await restarted.testSources("demo")).toMatchObject([{ id: "manifest", ok: true }]);
    await new Promise((done) => setTimeout(done, 250));
    sequence = 5;
    version = "1.2.7";
    const listed = await restarted.versions("demo");
    expect(listed.versions.some((row) => row.version === "1.2.7")).toBe(true);
  });
});
