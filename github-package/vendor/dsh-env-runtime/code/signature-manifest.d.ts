import { type SourceSignatureMetadata } from "./signature-keys.js";
import type { SourceSignatureSpec } from "./types.js";
/** Fetch a detached signature payload with a hard size cap and abort support. */
export declare function fetchSignaturePayload(url: string, timeoutMs: number, signal?: AbortSignal): Promise<Buffer>;
/** SHA-256 digest of one file as raw bytes, used as the signed message. */
export declare function sha256Digest(file: string): Promise<Buffer>;
/** Verify a detached Ed25519 signature over a raw SHA-256 digest. */
export declare function verifyDigestSignature(digest: Buffer, signature: SourceSignatureSpec, targetUrl: string, options: {
    timeoutMs: number;
    signal?: AbortSignal;
}): Promise<SourceSignatureMetadata | undefined>;
