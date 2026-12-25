import { sign } from "node:crypto";

import { writeFile } from "node:fs/promises";

import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  metricsSnapshot,
  resetMetrics,
  signatureKeyList,
  verifySourceSignature,
  verifySourceSignatureBytes,
  type GpgRunner,
} from "../src/index.js";
import {
  cleanupSignatureResources,
  digestOf,
  directory,
  keyPair,
  serve,
} from "./signature-support.js";

afterEach(cleanupSignatureResources);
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
