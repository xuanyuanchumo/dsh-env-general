import { type KeyObject } from "node:crypto";
import type { SourceSignatureSpec } from "./types.js";
/** Size cap for a detached signature file or base64 payload. */
export declare const MAX_SOURCE_SIGNATURE_BYTES: number;
/** Hard cap for one signature keyring; bounds per-archive verify attempts. */
export declare const MAX_SIGNATURE_KEYS = 8;
/** Schema name and version of a signed index manifest. */
export declare const INDEX_MANIFEST_SCHEMA = "dsh-env-index-manifest";
export declare const INDEX_MANIFEST_VERSION = 1;
/**
 * Default cap for the signed `expiresAt - issuedAt` window. A publisher cannot
 * silently sign a decade-long manifest; a longer window needs an explicit
 * `maxValidityMs` in the source configuration.
 */
export declare const MANIFEST_MAX_VALIDITY_MS: number;
/** Signed freshness metadata returned by a manifest index signature. */
export interface SourceSignatureMetadata {
    sequence: number;
    /** Lower-case SHA-256 of the verified index body. */
    digest: string;
    issuedAt: string;
    expiresAt: string;
    /** Label of the keyring key that verified the manifest, when it has one. */
    keyId?: string;
}
/** Fields covered by an index manifest signature. */
export interface IndexManifestFields {
    sha256: string;
    issuedAt: string;
    expiresAt: string;
    sequence: number;
    url: string;
}
/**
 * Canonical bytes signed by an index manifest. Publishers and verifiers must
 * use this exact line-delimited form; JSON whitespace is not signed.
 */
export declare function indexManifestMessage(fields: IndexManifestFields): Buffer;
/**
 * Parse a PEM SPKI public key or a base64 raw 32-byte Ed25519 key.
 * A malformed key is a configuration error, not a transient download error.
 */
export declare function parseSignaturePublicKey(value: string): KeyObject;
/** One parsed keyring entry; `id` is the optional rotation label. */
export interface ParsedSignatureKey {
    id?: string;
    key: KeyObject;
    /** Explicitly revoked keys stay for audit but never verify. */
    revoked: boolean;
    /** Epoch milliseconds at or after which the key is no longer trusted. */
    notAfter?: number;
}
/**
 * Keys still trusted at `now`: not revoked and before their `notAfter`. A key
 * expires exactly at `notAfter`, matching the manifest `expiresAt` boundary.
 */
export declare function activeSignatureKeys(keys: readonly ParsedSignatureKey[], now?: number): ParsedSignatureKey[];
/**
 * Merge `publicKey` and `publicKeys` into one parsed keyring. Any one trusted
 * key may verify, which lets a publisher overlap an old and a new key during
 * rotation. Structural problems (no key, too many keys, duplicate or malformed
 * ids, non-Ed25519 material) fail closed here, both at configuration time and
 * before any verification.
 */
export declare function signatureKeyList(spec: SourceSignatureSpec): ParsedSignatureKey[];
/** Expand the signature URL template; only HTTP(S) is accepted. */
export declare function signatureUrlFor(spec: SourceSignatureSpec, archiveUrl: string): string;
/** Runner used to execute `gpg --verify`; injected by tests. */
export type GpgRunner = (args: readonly string[], timeoutMs: number, signal?: AbortSignal) => Promise<{
    code: number;
    stdout: string;
    stderr: string;
}>;
/**
 * Verify a detached signature over an archive file. `ed25519-sha256` signs the
 * SHA-256 digest; `gpg` verifies the file against a trusted keyring. Any failure
 * removes the partial archive and fails closed.
 */
export declare function verifySourceSignature(file: string, signature: SourceSignatureSpec, archiveUrl: string, options: {
    timeoutMs: number;
    signal?: AbortSignal;
    gpgRunner?: GpgRunner;
}): Promise<void>;
/**
 * Verify a detached signature over an in-memory body (for example a version
 * index) before the bytes are parsed or cached. A `manifest` signature returns
 * its freshness metadata; a `raw` signature returns `undefined`. GPG needs a
 * file and is rejected here.
 */
export declare function verifySourceSignatureBytes(content: Buffer, signature: SourceSignatureSpec, targetUrl: string, options: {
    timeoutMs: number;
    signal?: AbortSignal;
}): Promise<SourceSignatureMetadata | undefined>;
