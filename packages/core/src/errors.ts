import { HarnessError } from "@deepseek-ai/dsh-llm";

/** Stable failure codes of dsh-env-general. */
export const ErrorCode = {
  scopeNotFound: "E_SCOPE_NOT_FOUND",
  scopeNotWritable: "E_SCOPE_NOT_WRITABLE",
  conflictRevision: "E_CONFLICT_REVISION",
  strategyInvalid: "E_STRATEGY_INVALID",
  valueInvalid: "E_VALUE_INVALID",
  unsafeWrite: "E_UNSAFE_WRITE",
  planExpired: "E_PLAN_EXPIRED",
  secretUnavailable: "E_SECRET_UNAVAILABLE",
  referenceCycle: "E_REFERENCE_CYCLE",
  elevationRequired: "E_ELEVATION_REQUIRED",
  providerFailed: "E_PROVIDER_FAILED",
  verifyFailed: "E_VERIFY_FAILED",
  checksumMismatch: "E_CHECKSUM_MISMATCH",
  checksumRequired: "E_CHECKSUM_REQUIRED",
  signatureInvalid: "E_SIGNATURE_INVALID",
  archiveUnsafe: "E_ARCHIVE_UNSAFE",
  network: "E_NETWORK",
  versionNotFound: "E_VERSION_NOT_FOUND",
  versionLocked: "E_VERSION_LOCKED",
  diskFull: "E_DISK_FULL",
  journalGap: "E_JOURNAL_GAP",
  stateInconsistent: "E_STATE_INCONSISTENT",
  stateLocked: "E_STATE_LOCKED",
  snapshotMissing: "E_SNAPSHOT_MISSING",
  fsRemoveFailed: "E_FS_REMOVE_FAILED",
  fsWrite: "E_FS_WRITE_FAILED",
  hostIncompatible: "E_HOST_INCOMPATIBLE",
  aborted: "E_ABORTED",
} as const;

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Optional machine-readable details carried by {@link EnvError}. */
export interface EnvErrorOptions extends ErrorOptions {
  details?: unknown;
}

/** Error type shared by every dsh-env-general package. */
export class EnvError extends HarnessError {
  /** Structured, non-secret context for UI or callers that must decide. */
  readonly details?: unknown;

  constructor(code: ErrorCodeValue | string, message: string, options?: EnvErrorOptions) {
    super(message, code, options);
    this.name = "EnvError";
    if (options?.details !== undefined) this.details = options.details;
  }
}

/** True when the value is an EnvError carrying a stable code. */
export function isEnvError(value: unknown): value is EnvError {
  return value instanceof EnvError;
}
