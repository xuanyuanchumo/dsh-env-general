import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  activeSignatureKeys,
  download,
  INDEX_MANIFEST_SCHEMA,
  INDEX_MANIFEST_VERSION,
  indexManifestMessage,
  MANIFEST_MAX_VALIDITY_MS,
  MAX_SIGNATURE_KEYS,
  MAX_SOURCE_SIGNATURE_BYTES,
  metricsSnapshot,
  parseSignaturePublicKey,
  partialPath,
  resetMetrics,
  signatureKeyList,
  signatureUrlFor,
  verifySourceSignature,
  verifySourceSignatureBytes,
  type GpgRunner,
  type IndexManifestFields,
} from "../src/index.js";

const temporary: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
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

async function serve(
  handler: (
    request: import("node:http").IncomingMessage,
    response: import("node:http").ServerResponse,
  ) => void,
): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server did not bind");
  return `http://127.0.0.1:${address.port}/file`;
}

async function directory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "dsh-env-signature-"));
  temporary.push(path);
  return path;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

function keyPair(): {
  privateKey: KeyObject;
  pem: string;
  raw: string;
} {
  const pair = generateKeyPairSync("ed25519");
  const pem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
  const jwk = pair.publicKey.export({ format: "jwk" });
  if (!jwk.x) throw new Error("missing JWK x");
  return {
    privateKey: pair.privateKey,
    pem,
    raw: Buffer.from(jwk.x, "base64url").toString("base64"),
  };
}

function digestOf(body: string): Buffer {
  return createHash("sha256").update(body).digest();
}

function manifestPayload(
  pair: ReturnType<typeof keyPair>,
  targetUrl: string,
  body: Buffer,
  overrides: Partial<IndexManifestFields> = {},
): Buffer {
  const now = Date.now();
  const fields: IndexManifestFields = {
    sha256: createHash("sha256").update(body).digest("hex"),
    issuedAt: new Date(now - 60_000).toISOString(),
    expiresAt: new Date(now + 3_600_000).toISOString(),
    sequence: 7,
    url: targetUrl,
    ...overrides,
  };
  const signature = sign(null, indexManifestMessage(fields), pair.privateKey).toString("base64");
  return Buffer.from(
    JSON.stringify({
      schema: INDEX_MANIFEST_SCHEMA,
      version: INDEX_MANIFEST_VERSION,
      algorithm: "ed25519-sha256",
      sha256: fields.sha256,
      issuedAt: fields.issuedAt,
      expiresAt: fields.expiresAt,
      sequence: fields.sequence,
      signature,
    }),
  );
}

describe("Ed25519 source signatures", () => {
  it("parses PEM SPKI and raw 32-byte public keys", () => {
    const pair = keyPair();
    expect(parseSignaturePublicKey(pair.pem).asymmetricKeyType).toBe("ed25519");
    expect(parseSignaturePublicKey(pair.raw).asymmetricKeyType).toBe("ed25519");

    const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({
      type: "spki",
      format: "pem",
    });
    expect(() => parseSignaturePublicKey(ec.toString())).toThrow(/expected an Ed25519 key/);
    expect(() => parseSignaturePublicKey("")).toThrow(/public key is empty/);
    expect(() => parseSignaturePublicKey(Buffer.alloc(31).toString("base64"))).toThrow(
      /invalid Ed25519 public key/,
    );
    expect(() => parseSignaturePublicKey("-----BEGIN PUBLIC KEY-----\nnope")).toThrow(
      /invalid Ed25519 public key/,
    );
  });

  it("expands signature URL templates and rejects non-HTTP protocols", () => {
    const archive = "https://example.test/tools/node.zip";
    expect(
      signatureUrlFor({ algorithm: "ed25519-sha256", publicKey: "", url: "{url}.sig" }, archive),
    ).toBe(`${archive}.sig`);
    expect(
      signatureUrlFor(
        {
          algorithm: "ed25519-sha256",
          publicKey: "",
          url: "https://example.test/sign?archive={url}",
        },
        archive,
      ),
    ).toBe(`https://example.test/sign?archive=${archive}`);
    expect(
      signatureUrlFor(
        { algorithm: "ed25519-sha256", publicKey: "", url: "https://example.test/fixed.sig" },
        archive,
      ),
    ).toBe("https://example.test/fixed.sig");

    expect(() =>
      signatureUrlFor(
        { algorithm: "ed25519-sha256", publicKey: "", url: "file:///tmp/{url}.sig" },
        archive,
      ),
    ).toThrow(/must use http or https/);
    expect(() =>
      signatureUrlFor({ algorithm: "ed25519-sha256", publicKey: "", url: "not a url" }, archive),
    ).toThrow(/invalid signature URL/);
  });

  it("verifies raw and base64 detached signatures over the SHA-256 digest", async () => {
    const pair = keyPair();
    const body = "runtime-archive-bytes";
    const bytes = Buffer.from(body);
    const signature = sign(null, digestOf(body), pair.privateKey);
    const rawBase64 = signature.toString("base64");
    let payload = signature;
    const url = await serve((_request, response) => {
      response.end(payload);
    });

    const dir = await directory();
    const file = join(dir, "archive.zip");
    await writeFile(file, bytes);
    const spec = { algorithm: "ed25519-sha256", publicKey: pair.raw, url: `${url}.sig` } as const;
    await verifySourceSignature(file, spec, url, { timeoutMs: 5_000 });

    payload = Buffer.from(rawBase64);
    await verifySourceSignature(file, spec, url, { timeoutMs: 5_000 });

    payload = Buffer.from(`\n ${rawBase64.slice(0, 16)} \n${rawBase64.slice(16)} \n`);
    await verifySourceSignature(file, spec, url, { timeoutMs: 5_000 });
  });

  it("verifies an in-memory index body and rejects changed bytes", async () => {
    const pair = keyPair();
    const body = Buffer.from('{"versions":["1.2.3"]}');
    const signature = sign(null, createHash("sha256").update(body).digest(), pair.privateKey);
    const url = await serve((_request, response) => {
      response.end(signature);
    });
    const spec = {
      algorithm: "ed25519-sha256",
      publicKey: pair.raw,
      url: `${url}.sig`,
    } as const;
    await expect(
      verifySourceSignatureBytes(body, spec, url, { timeoutMs: 5_000 }),
    ).resolves.toBeUndefined();
    await expect(
      verifySourceSignatureBytes(Buffer.concat([body, Buffer.from(" ")]), spec, url, {
        timeoutMs: 5_000,
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });
  });

  it("verifies an index manifest and returns freshness metadata", async () => {
    const pair = keyPair();
    const body = Buffer.from('{"versions":["2.0.0"]}');
    const target = "https://example.test/index.json";
    let payload = manifestPayload(pair, target, body);
    const url = await serve((_request, response) => {
      response.end(payload);
    });
    const spec = {
      algorithm: "ed25519-sha256",
      publicKey: pair.raw,
      url: `${url}.sig`,
      format: "manifest",
    } as const;
    await expect(
      verifySourceSignatureBytes(body, spec, target, { timeoutMs: 5_000 }),
    ).resolves.toMatchObject({
      sequence: 7,
      digest: createHash("sha256").update(body).digest("hex"),
    });

    const issuedAt = new Date(Date.now() - 60_000).toISOString();
    // A manifest signed for another URL must not verify against this target.
    payload = manifestPayload(pair, "https://example.test/other.json", body);
    await expect(
      verifySourceSignatureBytes(body, spec, target, { timeoutMs: 5_000 }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });

    const expired = new Date(Date.now() - 1_000).toISOString();
    payload = manifestPayload(pair, target, body, {
      issuedAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: expired,
    });
    await expect(
      verifySourceSignatureBytes(body, spec, target, { timeoutMs: 5_000 }),
    ).rejects.toThrow(/expired/);

    payload = manifestPayload(pair, target, body, {
      issuedAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
    });
    await expect(
      verifySourceSignatureBytes(body, spec, target, { timeoutMs: 5_000 }),
    ).rejects.toThrow(/future/);

    payload = manifestPayload(pair, target, body, { issuedAt });
    await expect(
      verifySourceSignatureBytes(Buffer.concat([body, Buffer.from(" ")]), spec, target, {
        timeoutMs: 5_000,
      }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });
  });

  it("rejects malformed manifest fields before accepting freshness metadata", async () => {
    const pair = keyPair();
    const body = Buffer.from("manifest-index");
    const target = "https://example.test/index.json";
    const base = JSON.parse(manifestPayload(pair, target, body).toString("utf8")) as Record<
      string,
      unknown
    >;
    let payload = Buffer.alloc(0);
    const url = await serve((_request, response) => {
      response.end(payload);
    });
    const spec = {
      algorithm: "ed25519-sha256",
      publicKey: pair.raw,
      url: `${url}.sig`,
      format: "manifest",
    } as const;
    const rejects = async (pattern: RegExp) => {
      await expect(
        verifySourceSignatureBytes(body, spec, target, { timeoutMs: 5_000 }),
      ).rejects.toThrow(pattern);
    };

    payload = Buffer.from("{");
    await rejects(/not valid JSON/);
    payload = Buffer.from("[]");
    await rejects(/JSON object/);
    payload = Buffer.from(JSON.stringify({ ...base, schema: "other" }));
    await rejects(/schema must be/);
    payload = Buffer.from(JSON.stringify({ ...base, version: 2 }));
    await rejects(/version must be/);
    payload = Buffer.from(JSON.stringify({ ...base, algorithm: "rsa-sha256" }));
    await rejects(/algorithm must be/);
    payload = Buffer.from(JSON.stringify({ ...base, sha256: "ABC" }));
    await rejects(/sha256 must be/);
    payload = Buffer.from(JSON.stringify({ ...base, sha256: "0".repeat(64) }));
    await rejects(/digest does not match/);
    payload = Buffer.from(JSON.stringify({ ...base, sequence: -1 }));
    await rejects(/sequence must be/);
    payload = Buffer.from(JSON.stringify({ ...base, issuedAt: 42 }));
    await rejects(/issuedAt must be a string/);
    payload = Buffer.from(
      JSON.stringify({ ...base, issuedAt: String(base.issuedAt).replace(/\.\d{3}Z$/u, "Z") }),
    );
    await rejects(/canonical UTC ISO/);
    payload = Buffer.from(JSON.stringify({ ...base, expiresAt: base.issuedAt }));
    await rejects(/expiresAt must be after/);
    payload = Buffer.from(JSON.stringify({ ...base, signature: 42 }));
    await rejects(/signature must be a string/);
    payload = Buffer.from(JSON.stringify({ ...base, signature: "AAAA" }));
    await rejects(/64 bytes/);
    payload = Buffer.from(
      JSON.stringify({ ...base, signature: Buffer.alloc(64).toString("base64") }),
    );
    await rejects(/does not match/);
  });

  it("rejects manifest signatures on archives and malformed manifests", async () => {
    const pair = keyPair();
    const body = Buffer.from("archive-bytes");
    const target = "https://example.test/archive.zip";
    let payload = manifestPayload(pair, target, body);
    const url = await serve((_request, response) => {
      response.end(payload);
    });
    const dir = await directory();
    const file = join(dir, "archive.zip");
    await writeFile(file, body);
    await expect(
      verifySourceSignature(
        file,
        {
          algorithm: "ed25519-sha256",
          publicKey: pair.raw,
          url: `${url}.sig`,
          format: "manifest",
        },
        target,
        { timeoutMs: 5_000 },
      ),
    ).rejects.toThrow(/only supported for version indexes/);

    payload = Buffer.from(
      JSON.stringify({
        schema: "other",
        version: INDEX_MANIFEST_VERSION,
        algorithm: "ed25519-sha256",
        sha256: createHash("sha256").update(body).digest("hex"),
        issuedAt: new Date(Date.now() - 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        sequence: 1,
        signature: Buffer.alloc(64).toString("base64"),
      }),
    );
    await expect(
      verifySourceSignatureBytes(
        body,
        {
          algorithm: "ed25519-sha256",
          publicKey: pair.raw,
          url: `${url}.sig`,
          format: "manifest",
        },
        target,
        { timeoutMs: 5_000 },
      ),
    ).rejects.toThrow(/schema must be/);
  });

  it("fails closed on a tampered archive, bad key and missing signature", async () => {
    const pair = keyPair();
    const body = "expected-body";
    const signature = sign(null, digestOf(body), pair.privateKey);
    const url = await serve((request, response) => {
      if (request.url?.endsWith(".missing")) {
        response.statusCode = 404;
        response.end();
        return;
      }
      response.end(signature);
    });
    const dir = await directory();
    const file = join(dir, "archive.zip");
    await writeFile(file, "other-body");

    await expect(
      verifySourceSignature(
        file,
        { algorithm: "ed25519-sha256", publicKey: pair.pem, url: `${url}.sig` },
        url,
        { timeoutMs: 5_000 },
      ),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });

    await writeFile(file, body);
    await expect(
      verifySourceSignature(
        file,
        {
          algorithm: "ed25519-sha256",
          publicKey: Buffer.alloc(32).toString("base64"),
          url: `${url}.sig`,
        },
        url,
        { timeoutMs: 5_000 },
      ),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });

    await expect(
      verifySourceSignature(
        file,
        { algorithm: "ed25519-sha256", publicKey: pair.raw, url: `${url}.missing` },
        url,
        { timeoutMs: 5_000 },
      ),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });
  });

  it("rejects oversized, empty and malformed signature payloads", async () => {
    const pair = keyPair();
    const dir = await directory();
    const file = join(dir, "archive.zip");
    await writeFile(file, "body");
    const spec = { algorithm: "ed25519-sha256", publicKey: pair.raw, url: "{url}.sig" } as const;

    let mode: "large-header" | "large-body" | "stream-large" | "empty" | "short" = "large-header";
    const url = await serve((_request, response) => {
      if (mode === "large-header") {
        response.writeHead(200, { "content-length": String(MAX_SOURCE_SIGNATURE_BYTES + 1) });
        response.end();
      } else if (mode === "large-body") {
        response.end(Buffer.alloc(MAX_SOURCE_SIGNATURE_BYTES + 1));
      } else if (mode === "stream-large") {
        response.writeHead(200, { "transfer-encoding": "chunked" });
        response.write(Buffer.alloc(32 * 1024));
        response.end(Buffer.alloc(32 * 1024 + 1));
      } else if (mode === "empty") {
        response.end();
      } else {
        response.end(Buffer.alloc(3).toString("base64"));
      }
    });

    await expect(verifySourceSignature(file, spec, url, { timeoutMs: 5_000 })).rejects.toThrow(
      /larger than/,
    );
    mode = "large-body";
    await expect(verifySourceSignature(file, spec, url, { timeoutMs: 5_000 })).rejects.toThrow(
      /larger than/,
    );
    mode = "stream-large";
    await expect(verifySourceSignature(file, spec, url, { timeoutMs: 5_000 })).rejects.toThrow(
      /larger than/,
    );
    mode = "empty";
    await expect(verifySourceSignature(file, spec, url, { timeoutMs: 5_000 })).rejects.toThrow(
      /empty/,
    );
    mode = "short";
    await expect(verifySourceSignature(file, spec, url, { timeoutMs: 5_000 })).rejects.toThrow(
      /64 bytes/,
    );
  });

  it("integrates with download and removes the partial archive on failure", async () => {
    const pair = keyPair();
    const body = "downloaded-runtime";
    const signature = sign(null, digestOf(body), pair.privateKey);
    let valid = true;
    const url = await serve((request, response) => {
      if (request.url?.endsWith(".sig")) {
        response.end(valid ? signature : Buffer.alloc(64));
        return;
      }
      response.end(body);
    });
    const dir = await directory();
    const target = join(dir, "archive.zip");
    const spec = { algorithm: "ed25519-sha256", publicKey: pair.raw, url: `${url}.sig` } as const;

    await download(url, target, { timeoutMs: 5_000, signature: spec });
    expect(await readFile(target, "utf8")).toBe(body);

    valid = false;
    const failed = join(dir, "failed.zip");
    await expect(
      download(url, failed, { timeoutMs: 5_000, signature: spec }),
    ).rejects.toMatchObject({ code: "E_SIGNATURE_INVALID" });
    expect(await exists(failed)).toBe(false);
    expect(await exists(partialPath(url, failed))).toBe(false);
  });
});

describe("signature keyring rotation and validity policy", () => {
  const day = 86_400_000;

  it("verifies with any trusted key during overlap rotation", async () => {
    const oldKey = keyPair();
    const newKey = keyPair();
    const stranger = keyPair();
    const body = Buffer.from("rotation-index");
    let signer = oldKey;
    const url = await serve((_request, response) => {
      response.end(sign(null, createHash("sha256").update(body).digest(), signer.privateKey));
    });
    const spec = {
      algorithm: "ed25519-sha256",
      publicKey: oldKey.raw,
      publicKeys: [{ id: "2026-b", publicKey: newKey.raw }],
      url: `${url}.sig`,
    } as const;
    const target = "https://example.test/index.json";
    // Old key still signs: accepted.
    await expect(
      verifySourceSignatureBytes(body, spec, target, { timeoutMs: 5_000 }),
    ).resolves.toBeUndefined();
    // Publisher switches to the new key during the overlap: still accepted.
    signer = newKey;
    await expect(
      verifySourceSignatureBytes(body, spec, target, { timeoutMs: 5_000 }),
    ).resolves.toBeUndefined();
    // A key outside the keyring never verifies.
    signer = stranger;
    await expect(
      verifySourceSignatureBytes(body, spec, target, { timeoutMs: 5_000 }),
    ).rejects.toThrow(/tried 2 keys/);
  });

  it("accepts a keyring without a primary publicKey", async () => {
    const pair = keyPair();
    const body = Buffer.from("keyring-only");
    const url = await serve((_request, response) => {
      response.end(sign(null, createHash("sha256").update(body).digest(), pair.privateKey));
    });
    await expect(
      verifySourceSignatureBytes(
        body,
        {
          algorithm: "ed25519-sha256",
          publicKeys: [{ publicKey: pair.raw }],
          url: `${url}.sig`,
        },
        "https://example.test/index.json",
        { timeoutMs: 5_000 },
      ),
    ).resolves.toBeUndefined();
  });

  it("rejects empty, oversized and malformed keyrings before verification", () => {
    const pair = keyPair();
    const base = { algorithm: "ed25519-sha256", url: "{url}.sig" } as const;
    expect(() => signatureKeyList({ ...base })).toThrow(/no public key/);
    expect(() => signatureKeyList({ ...base, publicKey: "   " })).toThrow(/no public key/);
    expect(() =>
      signatureKeyList({
        ...base,
        publicKeys: Array.from({ length: MAX_SIGNATURE_KEYS + 1 }, () => ({
          publicKey: pair.raw,
        })),
      }),
    ).toThrow(/more than 8 keys/);
    expect(() =>
      signatureKeyList({
        ...base,
        publicKeys: [
          { id: "a", publicKey: pair.raw },
          { id: "a", publicKey: pair.raw },
        ],
      }),
    ).toThrow(/duplicate signature key id/);
    expect(() =>
      signatureKeyList({ ...base, publicKeys: [{ id: "bad id!", publicKey: pair.raw }] }),
    ).toThrow(/invalid signature key id/);
    expect(() => signatureKeyList({ ...base, publicKeys: [{ publicKey: "AAAA" }] })).toThrow(
      /invalid Ed25519 public key/,
    );
    // The primary key plus seven distinct rotation keys is the supported maximum.
    expect(
      signatureKeyList({
        ...base,
        publicKey: pair.raw,
        publicKeys: Array.from({ length: MAX_SIGNATURE_KEYS - 1 }, (_, index) => ({
          id: `k${index}`,
          publicKey: keyPair().raw,
        })),
      }),
    ).toHaveLength(MAX_SIGNATURE_KEYS);
  });

  it("rejects the same physical key under two labels, including unlabeled aliases", () => {
    const pair = keyPair();
    const base = { algorithm: "ed25519-sha256", url: "{url}.sig" } as const;
    expect(() =>
      signatureKeyList({
        ...base,
        publicKey: pair.raw,
        publicKeys: [{ id: "backup", publicKey: pair.raw }],
      }),
    ).toThrow(/duplicate signature public key/);
    expect(() =>
      signatureKeyList({
        ...base,
        publicKeys: [
          { id: "primary", publicKey: pair.pem },
          { id: "renamed", publicKey: pair.raw },
        ],
      }),
    ).toThrow(/duplicate signature public key/);
  });

  it("reports the key id that verified a manifest", async () => {
    const oldKey = keyPair();
    const newKey = keyPair();
    const body = Buffer.from("manifest-rotation");
    const target = "https://example.test/index.json";
    let signer = newKey;
    const url = await serve((_request, response) => {
      response.end(manifestPayload(signer, target, body));
    });
    const spec = {
      algorithm: "ed25519-sha256",
      publicKey: oldKey.raw,
      publicKeys: [{ id: "2026-b", publicKey: newKey.raw }],
      url: `${url}.sig`,
      format: "manifest",
    } as const;
    await expect(
      verifySourceSignatureBytes(body, spec, target, { timeoutMs: 5_000 }),
    ).resolves.toMatchObject({ sequence: 7, keyId: "2026-b" });
    signer = oldKey;
    const meta = await verifySourceSignatureBytes(body, spec, target, { timeoutMs: 5_000 });
    expect(meta?.keyId).toBeUndefined();
  });

  it("caps the signed validity window by default and honours explicit overrides", async () => {
    const pair = keyPair();
    const body = Buffer.from("validity-window");
    const target = "https://example.test/index.json";
    const issued = Date.now() - 60_000;
    let payload = manifestPayload(pair, target, body, {
      issuedAt: new Date(issued).toISOString(),
      expiresAt: new Date(issued + MANIFEST_MAX_VALIDITY_MS + day).toISOString(),
    });
    const url = await serve((_request, response) => {
      response.end(payload);
    });
    const spec = {
      algorithm: "ed25519-sha256",
      publicKey: pair.raw,
      url: `${url}.sig`,
      format: "manifest",
    } as const;
    // A 31-day window is rejected by the default 30-day cap.
    await expect(
      verifySourceSignatureBytes(body, spec, target, { timeoutMs: 5_000 }),
    ).rejects.toThrow(/validity window exceeds/);
    // An explicit 60-day cap accepts the same manifest.
    await expect(
      verifySourceSignatureBytes(body, { ...spec, maxValidityMs: 60 * day }, target, {
        timeoutMs: 5_000,
      }),
    ).resolves.toMatchObject({ sequence: 7 });
    // A 365-day window is accepted only with the cap explicitly disabled.
    payload = manifestPayload(pair, target, body, {
      issuedAt: new Date(issued).toISOString(),
      expiresAt: new Date(issued + 365 * day).toISOString(),
    });
    await expect(
      verifySourceSignatureBytes(body, { ...spec, maxValidityMs: 0 }, target, { timeoutMs: 5_000 }),
    ).resolves.toMatchObject({ sequence: 7 });
    await expect(
      verifySourceSignatureBytes(body, spec, target, { timeoutMs: 5_000 }),
    ).rejects.toThrow(/validity window exceeds/);
  });

  it("rejects maxValidityMs on raw signatures", async () => {
    const pair = keyPair();
    const body = Buffer.from("raw-with-cap");
    const url = await serve((_request, response) => {
      response.end(sign(null, createHash("sha256").update(body).digest(), pair.privateKey));
    });
    await expect(
      verifySourceSignatureBytes(
        body,
        {
          algorithm: "ed25519-sha256",
          publicKey: pair.raw,
          url: `${url}.sig`,
          maxValidityMs: 1_000,
        },
        "https://example.test/index.json",
        { timeoutMs: 5_000 },
      ),
    ).rejects.toThrow(/only valid for a manifest/);
  });
});

describe("signature key revocation and key-level expiry", () => {
  const iso = (ms: number): string => new Date(ms).toISOString();

  it("parses revoked and notAfter status and filters active keys at the boundary", () => {
    const livePair = keyPair();
    const deadPair = keyPair();
    const base = { algorithm: "ed25519-sha256", url: "{url}.sig" } as const;
    const notAfter = Date.now() + 3_600_000;
    const keys = signatureKeyList({
      ...base,
      publicKeys: [
        { id: "live", publicKey: livePair.raw, notAfter: iso(notAfter) },
        { id: "dead", publicKey: deadPair.raw, revoked: true },
      ],
    });
    expect(keys[0]).toMatchObject({ id: "live", revoked: false, notAfter });
    expect(keys[1]).toMatchObject({ id: "dead", revoked: true });
    // A key is active strictly before notAfter and expires exactly at it.
    expect(activeSignatureKeys(keys, notAfter - 1).map((k) => k.id)).toEqual(["live"]);
    expect(activeSignatureKeys(keys, notAfter)).toHaveLength(0);
    expect(activeSignatureKeys(keys, notAfter - 1_000).map((k) => k.id)).toEqual(["live"]);
  });

  it("rejects a non-canonical notAfter timestamp", () => {
    const pair = keyPair();
    const base = { algorithm: "ed25519-sha256", url: "{url}.sig" } as const;
    expect(() =>
      signatureKeyList({ ...base, publicKeys: [{ publicKey: pair.raw, notAfter: "2027-01-01" }] }),
    ).toThrow(/canonical UTC ISO/);
    expect(() =>
      signatureKeyList({
        ...base,
        publicKeys: [{ publicKey: pair.raw, notAfter: "not-a-date" }],
      }),
    ).toThrow(/canonical UTC ISO/);
  });

  it("excludes a revoked primary key but still verifies with an active rotation key", async () => {
    const oldKey = keyPair();
    const newKey = keyPair();
    const body = Buffer.from("revoked-primary");
    let signer = newKey;
    const url = await serve((_request, response) => {
      response.end(sign(null, createHash("sha256").update(body).digest(), signer.privateKey));
    });
    const spec = {
      algorithm: "ed25519-sha256",
      publicKey: oldKey.raw,
      publicKeys: [{ id: "2026-b", publicKey: newKey.raw, revoked: false }],
      url: `${url}.sig`,
    } as const;
    const target = "https://example.test/index.json";
    // Revoke the primary key in place; the rotation key keeps verifying.
    const revoked = { ...spec, publicKeys: [{ id: "2026-b", publicKey: newKey.raw }] };
    await expect(
      verifySourceSignatureBytes(body, { ...revoked, publicKey: oldKey.raw }, target, {
        timeoutMs: 5_000,
      }),
    ).resolves.toBeUndefined();
    // Mark the primary revoked by moving it into the keyring as a revoked row.
    const onlyRotation = {
      algorithm: "ed25519-sha256",
      publicKeys: [
        { id: "old", publicKey: oldKey.raw, revoked: true },
        { id: "2026-b", publicKey: newKey.raw },
      ],
      url: `${url}.sig`,
    } as const;
    await expect(
      verifySourceSignatureBytes(body, onlyRotation, target, { timeoutMs: 5_000 }),
    ).resolves.toBeUndefined();
    // The revoked old key can no longer verify on its own.
    signer = oldKey;
    await expect(
      verifySourceSignatureBytes(body, onlyRotation, target, { timeoutMs: 5_000 }),
    ).rejects.toThrow(/tried 1 key/);
  });

  it("fails closed when every key is revoked or expired", async () => {
    const pair = keyPair();
    const body = Buffer.from("all-inactive");
    const url = await serve((_request, response) => {
      response.end(sign(null, createHash("sha256").update(body).digest(), pair.privateKey));
    });
    const target = "https://example.test/index.json";
    await expect(
      verifySourceSignatureBytes(
        body,
        {
          algorithm: "ed25519-sha256",
          publicKeys: [{ publicKey: pair.raw, revoked: true }],
          url: `${url}.sig`,
        },
        target,
        { timeoutMs: 5_000 },
      ),
    ).rejects.toThrow(/no active trusted key/);
    await expect(
      verifySourceSignatureBytes(
        body,
        {
          algorithm: "ed25519-sha256",
          publicKeys: [{ publicKey: pair.raw, notAfter: iso(Date.now() - 1_000) }],
          url: `${url}.sig`,
        },
        target,
        { timeoutMs: 5_000 },
      ),
    ).rejects.toThrow(/no active trusted key/);
  });

  it("expires the old key automatically during an overlap rotation", async () => {
    const oldKey = keyPair();
    const newKey = keyPair();
    const body = Buffer.from("expiry-rotation");
    let signer = newKey;
    const url = await serve((_request, response) => {
      response.end(sign(null, createHash("sha256").update(body).digest(), signer.privateKey));
    });
    const target = "https://example.test/index.json";
    const spec = {
      algorithm: "ed25519-sha256",
      publicKeys: [
        { id: "old", publicKey: oldKey.raw, notAfter: iso(Date.now() - 1_000) },
        { id: "new", publicKey: newKey.raw, notAfter: iso(Date.now() + 3_600_000) },
      ],
      url: `${url}.sig`,
    } as const;
    // The expired old key is ignored; the live new key verifies.
    await expect(
      verifySourceSignatureBytes(body, spec, target, { timeoutMs: 5_000 }),
    ).resolves.toBeUndefined();
    signer = oldKey;
    await expect(
      verifySourceSignatureBytes(body, spec, target, { timeoutMs: 5_000 }),
    ).rejects.toThrow(/tried 1 key/);
  });

  it("rejects a manifest signed by a revoked key", async () => {
    const oldKey = keyPair();
    const newKey = keyPair();
    const body = Buffer.from("manifest-revoked");
    const target = "https://example.test/index.json";
    const url = await serve((_request, response) => {
      response.end(manifestPayload(oldKey, target, body));
    });
    const spec = {
      algorithm: "ed25519-sha256",
      publicKeys: [
        { id: "old", publicKey: oldKey.raw, revoked: true },
        { id: "new", publicKey: newKey.raw },
      ],
      url: `${url}.sig`,
      format: "manifest",
    } as const;
    await expect(
      verifySourceSignatureBytes(body, spec, target, { timeoutMs: 5_000 }),
    ).rejects.toThrow(/tried 1 key/);
  });
});

function thresholdBundle(
  pairs: ReturnType<typeof keyPair>[],
  digest: Buffer,
  ids: (string | undefined)[] = [],
): Buffer {
  return Buffer.from(
    JSON.stringify({
      signatures: pairs.map((pair, index) => ({
        ...(ids[index] ? { keyId: ids[index] } : {}),
        signature: sign(null, digest, pair.privateKey).toString("base64"),
      })),
    }),
  );
}

describe("threshold signatures, revocation lists and GPG", () => {
  it("accepts a raw bundle signed by the required distinct keys", async () => {
    const a = keyPair();
    const b = keyPair();
    const body = Buffer.from("threshold-body");
    const url = await serve((_request, response) => {
      response.end(thresholdBundle([a, b], digestOf(body.toString())));
    });
    const spec = {
      algorithm: "ed25519-sha256",
      publicKeys: [
        { id: "a", publicKey: a.raw },
        { id: "b", publicKey: b.raw },
      ],
      url: `${url}.sig`,
      threshold: 2,
    } as const;
    await expect(
      verifySourceSignatureBytes(body, spec, "https://example.test/i.json", { timeoutMs: 5_000 }),
    ).resolves.toBeUndefined();
  });

  it("rejects a bundle below the threshold or with duplicate keys", async () => {
    const a = keyPair();
    const b = keyPair();
    const body = Buffer.from("threshold-short");
    const digest = digestOf(body.toString());
    const spec = {
      algorithm: "ed25519-sha256",
      publicKeys: [
        { id: "a", publicKey: a.raw },
        { id: "b", publicKey: b.raw },
      ],
      threshold: 2,
    } as const;
    const one = await serve((_request, response) => response.end(thresholdBundle([a], digest)));
    await expect(
      verifySourceSignatureBytes(
        body,
        { ...spec, url: `${one}.sig` },
        "https://example.test/i.json",
        {
          timeoutMs: 5_000,
        },
      ),
    ).rejects.toThrow(/threshold not met/);
    const dup = await serve((_request, response) => response.end(thresholdBundle([a, a], digest)));
    await expect(
      verifySourceSignatureBytes(
        body,
        { ...spec, url: `${dup}.sig` },
        "https://example.test/i.json",
        {
          timeoutMs: 5_000,
        },
      ),
    ).rejects.toThrow(/threshold not met/);
  });

  it("rejects a named key id that does not match, or a threshold above the key count", async () => {
    const a = keyPair();
    const b = keyPair();
    const body = Buffer.from("threshold-id");
    const digest = digestOf(body.toString());
    const url = await serve((_request, response) =>
      response.end(thresholdBundle([a, b], digest, ["a", "wrong"])),
    );
    await expect(
      verifySourceSignatureBytes(
        body,
        {
          algorithm: "ed25519-sha256",
          publicKeys: [
            { id: "a", publicKey: a.raw },
            { id: "b", publicKey: b.raw },
          ],
          url: `${url}.sig`,
          threshold: 2,
        },
        "https://example.test/i.json",
        { timeoutMs: 5_000 },
      ),
    ).rejects.toThrow(/threshold not met/);
    await expect(
      verifySourceSignatureBytes(
        body,
        {
          algorithm: "ed25519-sha256",
          publicKeys: [{ id: "a", publicKey: a.raw }],
          url: `${url}.sig`,
          threshold: 2,
        },
        "https://example.test/i.json",
        { timeoutMs: 5_000 },
      ),
    ).rejects.toThrow(/threshold not met/);
  });

  it("applies an offline revocation list to the trusted key ring", () => {
    const a = keyPair();
    const b = keyPair();
    const keys = signatureKeyList({
      algorithm: "ed25519-sha256",
      publicKeys: [
        { id: "a", publicKey: a.raw },
        { id: "b", publicKey: b.raw },
      ],
      revokedKeyIds: ["a"],
    });
    expect(keys.find((key) => key.id === "a")?.revoked).toBe(true);
    expect(keys.find((key) => key.id === "b")?.revoked).toBe(false);
    expect(() =>
      signatureKeyList({
        algorithm: "ed25519-sha256",
        publicKey: a.raw,
        revokedKeyIds: ["bad id!"],
      }),
    ).toThrow();
  });

  it("fails closed when the only signing key is revoked by id", async () => {
    const a = keyPair();
    const body = Buffer.from("crl-body");
    const url = await serve((_request, response) =>
      response.end(sign(null, digestOf(body.toString()), a.privateKey)),
    );
    await expect(
      verifySourceSignatureBytes(
        body,
        {
          algorithm: "ed25519-sha256",
          publicKeys: [{ id: "a", publicKey: a.raw }],
          url: `${url}.sig`,
          revokedKeyIds: ["a"],
        },
        "https://example.test/i.json",
        { timeoutMs: 5_000 },
      ),
    ).rejects.toThrow(/no active trusted key/);
  });

  it("verifies a GPG detached signature through an injected runner", async () => {
    const dir = await directory();
    const archive = join(dir, "node.tar.gz");
    await writeFile(archive, "archive");
    const url = await serve((_request, response) => response.end("gpg-signature"));
    const calls: string[][] = [];
    const runner: GpgRunner = async (args) => {
      calls.push([...args]);
      return { code: 0, stdout: "", stderr: "Good signature" };
    };
    await expect(
      verifySourceSignature(
        archive,
        { algorithm: "gpg", gpgKeyring: join(dir, "ring.gpg"), url: `${url}.asc` },
        "https://example.test/node.tar.gz",
        { timeoutMs: 5_000, gpgRunner: runner },
      ),
    ).resolves.toBeUndefined();
    expect(calls[0]).toContain("--verify");
    expect(calls[0]).toContain("--trust-model");
    expect(calls[0]).toContain("--no-default-keyring");
  });

  it("fails closed on a GPG rejection, a missing keyring or an in-memory index", async () => {
    const dir = await directory();
    const archive = join(dir, "node.tar.gz");
    await writeFile(archive, "archive");
    const url = await serve((_request, response) => response.end("gpg-signature"));
    const spec = {
      algorithm: "gpg",
      gpgKeyring: join(dir, "ring.gpg"),
      url: `${url}.asc`,
    } as const;
    await expect(
      verifySourceSignature(archive, spec, "https://example.test/node.tar.gz", {
        timeoutMs: 5_000,
        gpgRunner: async () => ({ code: 1, stdout: "", stderr: "BAD signature" }),
      }),
    ).rejects.toThrow(/gpg verification failed/);
    await expect(
      verifySourceSignature(
        archive,
        { algorithm: "gpg", url: `${url}.asc` },
        "https://example.test/node.tar.gz",
        { timeoutMs: 5_000 },
      ),
    ).rejects.toThrow(/gpgKeyring/);
    await expect(
      verifySourceSignatureBytes(Buffer.from("x"), spec, "https://example.test/i.json", {
        timeoutMs: 5_000,
      }),
    ).rejects.toThrow(/archive files/);
  });

  it("rejects GPG manifests and thresholds, and fails closed without a system gpg", async () => {
    const dir = await directory();
    const archive = join(dir, "node.tar.gz");
    await writeFile(archive, "archive");
    const url = await serve((_request, response) => response.end("gpg-signature"));
    const root = {
      algorithm: "gpg",
      gpgKeyring: join(dir, "ring.gpg"),
      url: `${url}.asc`,
    } as const;
    await expect(
      verifySourceSignature(archive, { ...root, format: "manifest" }, "https://example.test/a", {
        timeoutMs: 5_000,
        gpgRunner: async () => ({ code: 0, stdout: "", stderr: "" }),
      }),
    ).rejects.toThrow(/raw format/);
    await expect(
      verifySourceSignature(archive, { ...root, threshold: 2 }, "https://example.test/a", {
        timeoutMs: 5_000,
        gpgRunner: async () => ({ code: 0, stdout: "", stderr: "" }),
      }),
    ).rejects.toThrow(/threshold above 1/);
    // No injected runner: the default runner shells out to gpg. Where gpg is
    // absent it must fail closed rather than accept the archive.
    await expect(
      verifySourceSignature(archive, root, "https://example.test/a", { timeoutMs: 5_000 }),
    ).rejects.toThrow();
  });

  it("records trust counters for threshold and GPG failures", async () => {
    resetMetrics();
    const a = keyPair();
    const b = keyPair();
    const body = Buffer.from("metric-body");
    const url = await serve((_request, response) =>
      response.end(thresholdBundle([a], digestOf(body.toString()))),
    );
    await expect(
      verifySourceSignatureBytes(
        body,
        {
          algorithm: "ed25519-sha256",
          publicKeys: [
            { id: "a", publicKey: a.raw },
            { id: "b", publicKey: b.raw },
          ],
          url: `${url}.sig`,
          threshold: 2,
        },
        "https://example.test/i.json",
        { timeoutMs: 5_000 },
      ),
    ).rejects.toThrow();
    const snapshot = metricsSnapshot();
    expect(snapshot.signatureAttempts).toBeGreaterThan(0);
    expect(snapshot.signatureThresholdFailed).toBeGreaterThan(0);
    expect(snapshot.signatureRejected).toBeGreaterThan(0);
    resetMetrics();
  });
});
