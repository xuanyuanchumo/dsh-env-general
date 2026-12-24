/** Where a version list comes from. */
export type SourceKind = "official" | "custom" | "mirror";
export declare const SOURCE_FORMATS: readonly ["node", "go", "json", "npm", "text", "adoptium", "python", "maven", "gradle", "github", "html"];
export type SourceFormat = (typeof SOURCE_FORMATS)[number];
/** Per-source checksum policy; `inherit` uses the service default. */
export type SourceChecksumPolicy = "inherit" | "off" | "warn" | "require";
/** Detached signature algorithms accepted by the runtime downloader. */
export declare const SOURCE_SIGNATURE_ALGORITHMS: readonly ["ed25519-sha256", "gpg"];
export type SourceSignatureAlgorithm = (typeof SOURCE_SIGNATURE_ALGORITHMS)[number];
/** Payload shape of a detached source signature. */
export declare const SOURCE_SIGNATURE_FORMATS: readonly ["raw", "manifest"];
export type SourceSignatureFormat = (typeof SOURCE_SIGNATURE_FORMATS)[number];
/**
 * One trusted public key in a signature keyring. `id` is an optional label
 * used in diagnostics and rotation audits; it must be unique within one
 * signature spec.
 *
 * `notAfter` (canonical UTC ISO) bounds the key's trust in time so an overlap
 * rotation can expire the old key automatically. `revoked` keeps the key in the
 * configuration for audit but excludes it from verification; both leave the
 * cache fingerprint (key material) unchanged so revocation does not reset the
 * accepted manifest sequence history.
 */
export interface SourceSignatureKey {
    id?: string;
    /** PEM SPKI or base64 raw 32-byte Ed25519 public key. */
    publicKey: string;
    /** Canonical UTC ISO time at or after which this key is no longer trusted. */
    notAfter?: string;
    /** Explicit revocation: the key stays for audit but never verifies. */
    revoked?: boolean;
}
/**
 * Optional detached signature for one source's archives.
 *
 * `ed25519-sha256` signs the SHA-256 digest bytes of the archive. `url` is a
 * template; `{url}` is replaced with the archive URL. A public key may be a
 * PEM SPKI key or a base64 raw 32-byte Ed25519 key.
 *
 * `publicKey` is the primary key; `publicKeys` adds further trusted keys for
 * overlap rotation. Any one trusted key may verify; at least one key must be
 * configured. `format: "manifest"` is only valid for `indexSignature`: the
 * signature file is a JSON manifest carrying the index digest, issue/expiry
 * times and a monotonic sequence. `format` defaults to `"raw"` for
 * compatibility.
 */
export interface SourceSignatureSpec {
    algorithm: SourceSignatureAlgorithm;
    /** Primary key; may be omitted when `publicKeys` supplies at least one key. */
    publicKey?: string;
    /** Additional trusted keys for overlap rotation; any one key may verify. */
    publicKeys?: SourceSignatureKey[];
    url: string;
    format?: SourceSignatureFormat;
    /**
     * Manifest only: maximum accepted `expiresAt - issuedAt` window in
     * milliseconds. Defaults to 30 days; `0` disables the cap explicitly.
     */
    maxValidityMs?: number;
    /**
     * Offline revocation list: key ids revoked source-wide. A key whose `id`
     * appears here is treated as revoked even without a per-key `revoked` flag,
     * so a distributor can revoke keys without editing every entry. Ids must
     * match the key-id pattern; unknown ids are ignored.
     */
    revokedKeyIds?: string[];
    /**
     * Raw Ed25519 only: require at least this many distinct active keys to verify
     * (M-of-N). Defaults to 1. Above 1 the signature payload is a JSON
     * `{ signatures: [{ keyId?, signature }] }` bundle. Manifest and GPG
     * signatures stay single-signer and reject a threshold above 1.
     */
    threshold?: number;
    /**
     * GPG only: path to a trusted keyring file used as the trust root. The system
     * `gpg` verifies the detached signature against this keyring; verification
     * fails closed when `gpg` or the keyring is unavailable.
     */
    gpgKeyring?: string;
    /** GPG only: optional GNUPGHOME directory; a temporary home is used otherwise. */
    gpgHome?: string;
}
/** One version index. */
export interface SourceSpec {
    id: string;
    kind: SourceKind;
    url: string;
    format: SourceFormat;
    /** Higher values are tried first during install; defaults to 0. */
    priority?: number;
    /**
     * Override the service-wide `checksumPolicy` for this source. `require`
     * refuses an artifact that carries neither SHA-256 nor SHA-512; `off` skips
     * the comparison even when the index supplies a digest.
     */
    checksumPolicy?: SourceChecksumPolicy;
    /** Optional detached signature; when present every archive must verify. */
    signature?: SourceSignatureSpec;
    /**
     * Optional detached signature over the raw index body. When present every
     * changed index response must verify before its rows are parsed or cached.
     */
    indexSignature?: SourceSignatureSpec;
}
/** Last accepted signed index manifest for one source cache key. */
export interface SourceIndexSequence {
    sequence: number;
    /** Lower-case SHA-256 of the accepted index body. */
    digest: string;
    issuedAt: string;
    expiresAt: string;
    /** Label of the keyring key that verified the manifest, when it has one. */
    keyId?: string;
}
/** Last observed state of one source index. */
export interface SourceHealth {
    ok: boolean;
    /** Epoch milliseconds of the last attempt. */
    at: number;
    /** Response ETag, when the server supplied one. */
    etag?: string;
    /** The attempt failed and cached rows are being served. */
    stale?: boolean;
    error?: string;
    /**
     * Exponential moving average of successful index fetches, 0..1. Absent on
     * legacy records or before the first attempt; higher values rank a source
     * above an untested one once it has a track record.
     */
    confidence?: number;
    /**
     * Exponential moving average of explicit `source_test` index round-trips in
     * milliseconds. Absent until a probe runs; a successful probe makes the
     * source eligible for the bounded latency bonus in the source score.
     */
    latencyMs?: number;
}
/** Effective source row; built-in rows are read-only. */
export interface SourceView extends SourceSpec {
    builtin: boolean;
    health?: SourceHealth;
    /**
     * Ordering score used before a download. Health dominates priority: a source
     * that just failed ranks below an untested source even when its configured
     * priority is higher. Higher values are tried first.
     */
    score: number;
}
/** One auxiliary environment variable written by runtime activation. */
