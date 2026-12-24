// R43: public signature facade; key handling and verification live in sibling modules.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { EnvError, ErrorCode } from "dsh-env-core";
import { sanitizeEnv } from "dsh-env-system";
import { recordMetric } from "./metrics.js";
import { removeTree } from "./fsx.js";
import { signatureUrlFor } from "./signature-keys.js";
import {
  fetchSignaturePayload,
  sha256Digest,
  verifyDigestSignature,
} from "./signature-manifest.js";
import type { SourceSignatureMetadata } from "./signature-keys.js";
import type { SourceSignatureSpec } from "./types.js";

export {
  INDEX_MANIFEST_SCHEMA,
  INDEX_MANIFEST_VERSION,
  MANIFEST_MAX_VALIDITY_MS,
  MAX_SIGNATURE_KEYS,
  MAX_SOURCE_SIGNATURE_BYTES,
  activeSignatureKeys,
  indexManifestMessage,
  parseSignaturePublicKey,
  signatureKeyList,
  signatureUrlFor,
  type IndexManifestFields,
  type ParsedSignatureKey,
  type SourceSignatureMetadata,
} from "./signature-keys.js";

const execFileAsync = promisify(execFile);

/** Runner used to execute `gpg --verify`; injected by tests. */
export type GpgRunner = (
  args: readonly string[],
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<{ code: number; stdout: string; stderr: string }>;

/** Default GPG runner: system `gpg` with a sanitized environment. */
const defaultGpgRunner: GpgRunner = async (args, timeoutMs, signal) => {
  try {
    const { stdout, stderr } = await execFileAsync("gpg", [...args], {
      timeout: timeoutMs,
      signal,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      env: sanitizeEnv(process.env),
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const value = error as { code?: unknown; stdout?: string; stderr?: string; message?: string };
    return {
      code: typeof value.code === "number" ? value.code : 1,
      stdout: value.stdout ?? "",
      stderr: value.stderr ?? value.message ?? String(error),
    };
  }
};

/**
 * Verify a GPG detached signature over an archive file against a configured
 * trusted keyring. Fails closed when `gpg`, the keyring or the signature is
 * unavailable or invalid. Only the raw archive format is supported.
 */
async function verifyGpgSignature(
  file: string,
  signature: SourceSignatureSpec,
  archiveUrl: string,
  options: { timeoutMs: number; signal?: AbortSignal; gpgRunner?: GpgRunner },
): Promise<void> {
  recordMetric("signatureAttempts");
  recordMetric("gpgAttempts");
  const fail = (message: string): never => {
    recordMetric("gpgFailed");
    recordMetric("signatureRejected");
    throw new EnvError(ErrorCode.signatureInvalid, message);
  };
  if ((signature.format ?? "raw") !== "raw") {
    fail("gpg signatures must use the raw format");
  }
  if (signature.threshold !== undefined && signature.threshold > 1) {
    fail("gpg signatures do not support a threshold above 1");
  }
  const keyring = signature.gpgKeyring?.trim();
  if (!keyring) fail("gpg signature requires a gpgKeyring trust root");
  const runner = options.gpgRunner ?? defaultGpgRunner;
  const url = signatureUrlFor(signature, archiveUrl);
  const payload = await fetchSignaturePayload(url, options.timeoutMs, options.signal);
  const dir = await mkdtemp(join(tmpdir(), "dsh-env-gpg-"));
  try {
    const sigPath = join(dir, "payload.sig");
    await writeFile(sigPath, payload);
    const home = signature.gpgHome?.trim() || join(dir, "home");
    await mkdir(home, { recursive: true });
    const args = [
      "--homedir",
      home,
      "--no-default-keyring",
      "--keyring",
      keyring!,
      "--trust-model",
      "always",
      "--batch",
      "--verify",
      sigPath,
      file,
    ];
    const result = await runner(args, options.timeoutMs, options.signal);
    if (result.code !== 0) {
      fail(`gpg verification failed for ${archiveUrl}: ${result.stderr.slice(0, 200)}`);
    }
    recordMetric("signatureAccepted");
  } finally {
    await removeTree(dir);
  }
}

/**
 * Verify a detached signature over an archive file. `ed25519-sha256` signs the
 * SHA-256 digest; `gpg` verifies the file against a trusted keyring. Any failure
 * removes the partial archive and fails closed.
 */
export async function verifySourceSignature(
  file: string,
  signature: SourceSignatureSpec,
  archiveUrl: string,
  options: { timeoutMs: number; signal?: AbortSignal; gpgRunner?: GpgRunner },
): Promise<void> {
  if (signature.algorithm === "gpg") {
    await verifyGpgSignature(file, signature, archiveUrl, options);
    return;
  }
  if ((signature.format ?? "raw") === "manifest") {
    throw new EnvError(
      ErrorCode.signatureInvalid,
      "manifest signatures are only supported for version indexes",
    );
  }
  await verifyDigestSignature(await sha256Digest(file), signature, archiveUrl, options);
}

/**
 * Verify a detached signature over an in-memory body (for example a version
 * index) before the bytes are parsed or cached. A `manifest` signature returns
 * its freshness metadata; a `raw` signature returns `undefined`. GPG needs a
 * file and is rejected here.
 */
export async function verifySourceSignatureBytes(
  content: Buffer,
  signature: SourceSignatureSpec,
  targetUrl: string,
  options: { timeoutMs: number; signal?: AbortSignal },
): Promise<SourceSignatureMetadata | undefined> {
  if (signature.algorithm === "gpg") {
    recordMetric("signatureAttempts");
    recordMetric("signatureRejected");
    throw new EnvError(
      ErrorCode.signatureInvalid,
      "gpg signatures are only supported for archive files, not in-memory indexes",
    );
  }
  const digest = createHash("sha256").update(content).digest();
  return verifyDigestSignature(digest, signature, targetUrl, options);
}
