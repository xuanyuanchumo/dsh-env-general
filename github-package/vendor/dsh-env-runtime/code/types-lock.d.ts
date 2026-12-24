import type { RuntimeJobView } from "./jobs.js";
import type { SourceIndexSequence, SourceSpec } from "./types-source.js";
import type { AdapterKind, RuntimeInstallRecord, RuntimeSpec } from "./types.js";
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
