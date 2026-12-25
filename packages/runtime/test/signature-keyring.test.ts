import { createHash, sign } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";
import {
  activeSignatureKeys,
  MANIFEST_MAX_VALIDITY_MS,
  MAX_SIGNATURE_KEYS,
  signatureKeyList,
  verifySourceSignatureBytes,
} from "../src/index.js";
import { cleanupSignatureResources, keyPair, manifestPayload, serve } from "./signature-support.js";

afterEach(cleanupSignatureResources);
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
