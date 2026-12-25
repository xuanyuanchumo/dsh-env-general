import { createHash, generateKeyPairSync, sign } from "node:crypto";

import { readFile, writeFile } from "node:fs/promises";

import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  download,
  INDEX_MANIFEST_VERSION,
  MAX_SOURCE_SIGNATURE_BYTES,
  parseSignaturePublicKey,
  partialPath,
  signatureUrlFor,
  verifySourceSignature,
  verifySourceSignatureBytes,
} from "../src/index.js";
import {
  cleanupSignatureResources,
  digestOf,
  directory,
  exists,
  keyPair,
  manifestPayload,
  serve,
} from "./signature-support.js";

afterEach(cleanupSignatureResources);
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
