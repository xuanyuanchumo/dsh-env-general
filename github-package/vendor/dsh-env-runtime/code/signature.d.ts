import type { SourceSignatureMetadata } from "./signature-keys.js";
import type { SourceSignatureSpec } from "./types.js";
export { INDEX_MANIFEST_SCHEMA, INDEX_MANIFEST_VERSION, MANIFEST_MAX_VALIDITY_MS, MAX_SIGNATURE_KEYS, MAX_SOURCE_SIGNATURE_BYTES, activeSignatureKeys, indexManifestMessage, parseSignaturePublicKey, signatureKeyList, signatureUrlFor, type IndexManifestFields, type ParsedSignatureKey, type SourceSignatureMetadata, } from "./signature-keys.js";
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
