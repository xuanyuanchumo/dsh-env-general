/** Runtime manager types. */
import type { ApplyResult } from "dsh-env-core";
import type { RuntimeJobView } from "./jobs.js";
/** Where a version list comes from. */
export type SourceKind = "official" | "custom" | "mirror";
/** Version managers that can own an installed runtime. */
export declare const ADAPTER_IDS: readonly ["native", "nvm", "fnm", "volta", "sdkman", "pyenv", "pyenv-win", "gvm", "rustup"];
export type AdapterId = (typeof ADAPTER_IDS)[number];
/** Configured adapter, including the auto-detect selector. */
export declare const ADAPTER_KINDS: readonly ["auto", "native", "nvm", "fnm", "volta", "sdkman", "pyenv", "pyenv-win", "gvm", "rustup"];
export type AdapterKind = (typeof ADAPTER_KINDS)[number];
/** Index formats understood by the resolver. */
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
export interface RuntimeEnvVar {
    key: string;
    value: string;
}
/** One command shim created after a package-manager archive is extracted. */
export interface RuntimeLauncher {
    /** Command name exposed on PATH, for example `npm` or `pnpx`. */
    name: string;
    /** Script path relative to the version root. */
    script: string;
}
/** One managed runtime family. */
export interface RuntimeSpec {
    id: string;
    displayName: string;
    /** Version manager that owns installs; auto prefers nvm, pyenv or rustup. */
    adapter?: AdapterKind;
    /** Variable that points at the version root, for example NODE_HOME. */
    envKey: string;
    /** Primary directory that receives `<version>` subdirectories. */
    root: string;
    /**
     * Additional directories that already hold version directories. The panel
     * scans them read-only, so versions installed by an IDE or a vendor stay
     * visible and can be activated without moving them into the primary root.
     */
    installRoots?: string[];
    /** Subdirectory that contains executables, empty when the root does. */
    binSubdir: string;
    /** Executable used for version detection. */
    exe: string;
    /** Arguments that print a version. */
    versionArgs: string[];
    sources: SourceSpec[];
    /**
     * Extra variables written on activation in addition to the home variable, for
     * example GOROOT for Go or M2_HOME for Maven. Values support `{home}` and
     * `{version}`; adapter-owned variables override entries with the same key.
     */
    env?: RuntimeEnvVar[];
    /**
     * PATH segment template written by `runtime_use`. Defaults to the variable
     * reference `<envKey>` plus the executable subdirectory, for example
     * `%JAVA_HOME%\bin` on Windows and `$JAVA_HOME/bin` elsewhere.
     * Tokens: `{env}` (variable reference), `{home}` (same reference), `{bin}`.
     */
    pathTemplate?: string;
    /**
     * Additional or replacement PATH segments for runtimes with more than one
     * executable directory (Rust toolchain `bin` plus `CARGO_HOME/bin`, Python
     * root plus `Scripts`). Templates accept `{env}`, `{home}`, `{bin}` and
     * `{env:NAME}` for another variable. The first entry is the primary segment
     * that version verification expects at the head of PATH; empty entries are
     * ignored and non-existent secondary directories are skipped with a warning.
     */
    pathSegments?: string[];
    /**
     * Ordering weight for managed PATH segments. Higher values stay ahead of
     * lower values, so package-manager shims can sit before the Node segment
     * even when Node is activated later. Defaults to 0.
     */
    pathPriority?: number;
    /**
     * Command shims created after extracting a package-manager archive. npm and
     * pnpm tarballs carry JavaScript entry points rather than ready-to-run
     * binaries; the installer writes the platform launchers.
     */
    launchers?: RuntimeLauncher[];
    /** Hide the console window while running the version command; default true. */
    probeHidden?: boolean;
    /**
     * Probe the executable when a directory name is not full semver, then fall
     * back to the family-aware name parser. Defaults to false so large custom
     * roots never spawn one process per unknown folder.
     */
    probeUnknown?: boolean;
}
/** One runtime family with live adapter and install state. */
export interface RuntimeView extends RuntimeSpec {
    adapter: AdapterId;
    /** Effective install root, which may belong to nvm, pyenv or rustup. */
    root: string;
    /**
     * Root used by the plugin's built-in installer and download fallback. It is
     * always the native spec root (including any built-in root override) and can
     * differ from `root` when an external version manager owns the active root.
     */
    nativeRoot?: string;
    /** Root owned by the resolved external adapter; absent for the native adapter. */
    adapterRoot?: string;
    /**
     * Versions located under `nativeRoot`. When an external adapter is active
     * these are built-in fallback copies and may differ from `installed`, which
     * also merges versions owned by the external manager.
     */
    nativeInstalled?: string[];
    /** Configured adapter setting before auto-detection (for example `auto` or `native`). */
    adapterSetting?: AdapterKind;
    /** Built-in default adapter setting, used to explain resets in the panel. */
    defaultAdapter?: AdapterKind;
    /** Persisted adapter override, when one is set. */
    adapterOverride?: AdapterKind;
    /** Built-in default install root before overrides. */
    defaultRoot?: string;
    /** Persisted built-in override, when one is set. */
    rootOverride?: string;
    /** Built-in default home environment variable before overrides. */
    defaultEnvKey?: string;
    /** Persisted home environment variable override, when one is set. */
    envKeyOverride?: string;
    /** User-added additional roots, eligible for removal from the panel. */
    extraRoots?: string[];
    installed: string[];
    active?: string;
    /** Version that a scope may not switch away from without force. */
    locked?: string;
    /** Whether this family is part of the user-selected environment. */
    selected: boolean;
    /** True when the family was registered through runtime_add rather than Config. */
    custom?: boolean;
    /** Built-in plus user-added version indexes, in probe order. */
    sources: SourceView[];
}
/** One version row. */
export interface VersionInfo {
    version: string;
    display: string;
    url?: string;
    sha256?: string;
    /** npm registry SRI digest in hexadecimal form. */
    sha512?: string;
    size?: number;
    /** Index that provided this remote row. */
    sourceId?: string;
    /** Node-style LTS codename, or a boolean when the index only exposes a flag. */
    lts?: string | boolean;
    /** Optional release channel exposed by the source. */
    channel?: string;
    installed: boolean;
    /** Directory of the installed copy. */
    path?: string;
    /** True when the copy lives outside the primary install root. */
    external?: boolean;
    /** True when this version is active in at least one known scope. */
    active: boolean;
}
/**
 * Result of listing versions for one runtime family. The root metadata lets
 * the UI explain where an install will be written before it starts, including
 * the built-in fallback root used when an external manager fails.
 */
export interface RuntimeVersionsResult {
    versions: VersionInfo[];
    warning?: string;
    adapter?: AdapterId;
    /** Effective root of the resolved adapter. */
    root?: string;
    /** Built-in installer/download-fallback root. */
    nativeRoot?: string;
    /** External adapter root; absent for the native adapter. */
    adapterRoot?: string;
    /** Versions currently located under `nativeRoot`. */
    nativeInstalled?: string[];
}
/** Update check state of one runtime family. */
export type UpdateStatus = "update" | "current" | "available" | "unavailable";
/** One row of a batch update check. */
export interface UpdateCheck {
    runtimeId: string;
    displayName: string;
    /** `update` means a newer version exists, `available` means none is installed yet. */
    status: UpdateStatus;
    /** Active version in a known scope, or the newest installed version. */
    current?: string;
    currentSource: "active" | "installed" | "none";
    /** Newest version visible in the configured indexes. */
    latest?: string;
    /** Newest version in the same major as `current`; equals current when none is newer. */
    latestSameMajor?: string;
    /** Newest version in a later major, when one exists. */
    nextMajor?: string;
    /** True when the newest version is already on disk. */
    latestInstalled?: boolean;
    warning?: string;
}
/** Result of checking every runtime for newer versions. */
export interface UpdateReport {
    checkedAt: string;
    runtimes: UpdateCheck[];
    warnings: string[];
}
/** Activation result after switching to a version. */
export interface UseResult extends ApplyResult {
    verified: boolean;
    reported?: string;
    warnings: string[];
    planId?: string;
    dryRun?: boolean;
}
/** Result of a same-major update preview or application. */
export interface UpdateResult {
    runtimeId: string;
    scope: string;
    status: "current" | "major-available" | "preview" | "updated" | "unavailable";
    current?: string;
    /** Newest version in the current major, including the current version. */
    latest?: string;
    /** Newest version in a later major, when one exists. */
    nextMajor?: string;
    /** Chosen same-major target; omitted for current, major-available and unavailable. */
    target?: string;
    /** True when the target is already installed. */
    installed?: boolean;
    activation?: UseResult;
    warning?: string;
}
/** Result of an install. */
export interface InstallResult {
    runtimeId: string;
    version: string;
    path: string;
    bytes: number;
    source: string;
}
/** Result of a source probe. */
export interface SourceProbe {
    id: string;
    ok: boolean;
    count: number;
    /** Index round-trip latency measured by this probe, in milliseconds. */
    latencyMs?: number;
    error?: string;
    /** Failed refresh, cached rows still available. */
    stale?: boolean;
}
/** PATH scopes a probe may read. `process` is the inherited environment. */
export type PathScope = "process" | "user" | "sys";
/** Where a discovered version came from. */
export type ScanOrigin = "root" | "manual" | "path";
/** Manual selection kept in `runtime.json`. */
export interface PathScanSettings {
    /** PATH scopes the user chose to inspect. */
    sources: PathScope[];
    /** Extra directories the user added by hand. */
    roots: string[];
    /** Run each binary to read its real version. */
    verify: boolean;
}
/** One version row found by a scan. */
export interface RuntimeScanRow {
    version: string;
    display: string;
    /** Directory of the installation, or the directory holding the binary. */
    path: string;
    origins: ScanOrigin[];
    /** True when the version came from the binary itself. */
    verified: boolean;
    /** Version reported by the executable. */
    reported?: string;
    /** False when the reported version disagrees with the folder name. */
    matches?: boolean;
    /** Index of the PATH segment this row was found in. */
    pathIndex?: number;
    active: boolean;
    error?: string;
}
/** Merged result of root, manual and PATH scans. */
export interface RuntimeScan {
    runtimeId: string;
    /** Directory that currently wins on PATH. */
    activePath?: string;
    activeVersion?: string;
    /** Registered install root. */
    root: string;
    rows: RuntimeScanRow[];
    conflicts: Array<{
        runtimeId: string;
        segments: number[];
        versions: string[];
        message: string;
        autoFixable: boolean;
    }>;
    warnings: string[];
}
/** Which directory an id resolves to on PATH. */
export interface PathResolution {
    runtimeId: string;
    dir?: string;
    exePath?: string;
    version?: string;
    /** True when the version came from running the binary. */
    verified: boolean;
    source?: "path" | "env";
    segmentIndex?: number;
    warnings: string[];
}
/** One runtime version recorded as installed by this service. */
export interface RuntimeInstallRecord {
    /** Source that supplied the archive. */
    sourceId: string;
    /** Adapter used for the install. */
    adapter: AdapterId;
    /** Archive URL used for the install. */
    url: string;
    sha256?: string;
    sha512?: string;
    installedAt: string;
}
/** One runtime pinned in a portable lock file. */
export interface RuntimeLockEntry {
    id: string;
    /** Adapter observed when the entry was exported. */
    adapter: string;
    version: string;
    /** Source used for the original install, when known. */
    sourceId?: string;
    /** Archive URL, when known. */
    url?: string;
    sha256?: string;
    sha512?: string;
    /** ISO timestamp of the original install, when known. */
    installedAt?: string;
}
/** Portable `dsh-env.runtime.lock.json` document. */
export interface RuntimeLockFile {
    schema: "dsh-env-runtime-lock";
    version: 1;
    generatedAt: string;
    runtimes: RuntimeLockEntry[];
}
/** Checksum state of one lock row against the local install record. */
export type RuntimeLockChecksum = "match" | "missing" | "mismatch" | "unknown";
/** What applying one lock row would do. */
export type RuntimeLockAction = "ok" | "switch" | "install" | "missing-runtime" | "checksum-mismatch";
/** One lock row resolved against the local machine. */
export interface RuntimeLockRow extends RuntimeLockEntry {
    installed: boolean;
    current?: string;
    checksum: RuntimeLockChecksum;
    action: RuntimeLockAction;
    note?: string;
}
/** Result of exporting a lock file. */
export interface RuntimeLockExportResult {
    file: string;
    lock: RuntimeLockFile;
    /** False when this was a preview or the file already had identical content. */
    written: boolean;
    warnings: string[];
}
/** Result of reading and verifying one lock file. */
export interface RuntimeLockVerifyResult {
    file: string;
    found: boolean;
    lock?: RuntimeLockFile;
    runtimes: RuntimeLockRow[];
    warnings: string[];
}
/** Result of applying a lock file. */
export interface RuntimeLockApplyResult extends RuntimeLockVerifyResult {
    applied: Array<{
        runtimeId: string;
        version: string;
        scope: string;
        installed: boolean;
    }>;
    skipped: Array<{
        runtimeId: string;
        version: string;
        reason: string;
    }>;
}
/** Patch accepted when configuring a built-in runtime family. */
export interface RuntimeConfigurePatch {
    /** Empty or null restores the configured root. */
    root?: string | null;
    /** Empty or null restores the built-in home variable. */
    envKey?: string | null;
    /** Empty or null restores the built-in adapter setting. */
    adapter?: AdapterKind | null;
}
/** Persisted runtime document. */
export interface RuntimeDoc {
    version: 1;
    sources: Record<string, SourceSpec[]>;
    /** runtimeId -> pinned version. */
    locks?: Record<string, string>;
    /** runtimeId -> installed version -> install provenance. */
    installs?: Record<string, Record<string, RuntimeInstallRecord>>;
    /** User-selected runtime families; undefined means every configured family. */
    selected?: string[];
    /** User-added runtime families that need no code change. */
    custom?: RuntimeSpec[];
    /**
     * Per-runtime install-root overrides for built-in families. The configured
     * `root` stays untouched, so clearing the entry restores it. Only a family
     * whose resolved adapter is `native` uses the override.
     */
    rootOverrides?: Record<string, string>;
    /**
     * Per-runtime home environment variable overrides for built-in families.
     * Existing activated variables under the old name are not rewritten; the
     * next `runtime_use` writes the new variable.
     */
    envKeyOverrides?: Record<string, string>;
    /**
     * Per-runtime adapter overrides for built-in families. For example Node can
     * be switched from `auto` (nvm detection) to `native` to use a custom root.
     */
    adapterOverrides?: Record<string, AdapterKind>;
    /**
     * User-added read-only install roots for built-in families. The configured
     * `installRoots` stay untouched, so removing an entry here never hides a
     * vendor-managed root.
     */
    extraRoots?: Record<string, string[]>;
    /** Manual PATH probe selection: scopes plus extra directories. */
    pathScan?: {
        sources?: string[];
        roots?: string[];
        verify?: boolean;
    };
    /**
     * Accepted signed-index sequence per cache key. Keys include the index
     * signature fingerprint, so a key change starts a new sequence history.
     */
    indexSequences?: Record<string, SourceIndexSequence>;
    /**
     * Last known background jobs. Running entries are corrected to `interrupted`
     * on the next load, so the panel never shows a job that no process owns.
     */
    jobs?: RuntimeJobView[];
}
