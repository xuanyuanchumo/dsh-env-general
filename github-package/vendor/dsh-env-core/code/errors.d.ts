import { HarnessError } from "@deepseek-ai/dsh-llm";
/** Stable failure codes of dsh-env-general. */
export declare const ErrorCode: {
    readonly scopeNotFound: "E_SCOPE_NOT_FOUND";
    readonly scopeNotWritable: "E_SCOPE_NOT_WRITABLE";
    readonly conflictRevision: "E_CONFLICT_REVISION";
    readonly strategyInvalid: "E_STRATEGY_INVALID";
    readonly valueInvalid: "E_VALUE_INVALID";
    readonly unsafeWrite: "E_UNSAFE_WRITE";
    readonly planExpired: "E_PLAN_EXPIRED";
    readonly secretUnavailable: "E_SECRET_UNAVAILABLE";
    readonly referenceCycle: "E_REFERENCE_CYCLE";
    readonly elevationRequired: "E_ELEVATION_REQUIRED";
    readonly providerFailed: "E_PROVIDER_FAILED";
    readonly verifyFailed: "E_VERIFY_FAILED";
    readonly checksumMismatch: "E_CHECKSUM_MISMATCH";
    readonly checksumRequired: "E_CHECKSUM_REQUIRED";
    readonly signatureInvalid: "E_SIGNATURE_INVALID";
    readonly archiveUnsafe: "E_ARCHIVE_UNSAFE";
    readonly network: "E_NETWORK";
    readonly versionNotFound: "E_VERSION_NOT_FOUND";
    readonly versionLocked: "E_VERSION_LOCKED";
    readonly diskFull: "E_DISK_FULL";
    readonly journalGap: "E_JOURNAL_GAP";
    readonly stateInconsistent: "E_STATE_INCONSISTENT";
    readonly stateLocked: "E_STATE_LOCKED";
    readonly snapshotMissing: "E_SNAPSHOT_MISSING";
    readonly fsRemoveFailed: "E_FS_REMOVE_FAILED";
    readonly fsWrite: "E_FS_WRITE_FAILED";
    readonly hostIncompatible: "E_HOST_INCOMPATIBLE";
    readonly aborted: "E_ABORTED";
};
export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];
/** Optional machine-readable details carried by {@link EnvError}. */
export interface EnvErrorOptions extends ErrorOptions {
    details?: unknown;
}
/** Error type shared by every dsh-env-general package. */
export declare class EnvError extends HarnessError {
    /** Structured, non-secret context for UI or callers that must decide. */
    readonly details?: unknown;
    constructor(code: ErrorCodeValue | string, message: string, options?: EnvErrorOptions);
}
/** True when the value is an EnvError carrying a stable code. */
export declare function isEnvError(value: unknown): value is EnvError;
