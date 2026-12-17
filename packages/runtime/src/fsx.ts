/**
 * File-system removals with Windows-friendly retry semantics.
 *
 * `fs.rm` exposes `maxRetries`/`retryDelay` for exactly the transient Windows
 * failures that writers hit in practice: EBUSY, EPERM, ENOTEMPTY, EMFILE and
 * ENFILE, produced by antivirus scanners, the search indexer, or a child
 * process whose handle is released a few milliseconds after exit. Product
 * removals used a single attempt, so an uninstall or a staging cleanup could
 * fail while the operating system still held a handle that was about to clear.
 *
 * POSIX ignores the retry budget unless one of those codes appears, so the
 * same helper is safe on every platform.
 *
 * A permanent lock (an ACL, a scanner quarantine, or a process that never
 * exits) still fails after the budget. Those failures are wrapped in
 * `E_FS_REMOVE_FAILED` with the target, retry budget and a concrete
 * remediation, so a caller can show an actionable message instead of a raw
 * `EPERM`.
 *
 * @module dsh-env-runtime/fsx
 */
import { rm } from "node:fs/promises";
import { EnvError, ErrorCode } from "dsh-env-core";

/** Attempts per removal; five covers a scanner's first pass without stalling. */
export const REMOVE_RETRIES = 5;
/** Delay between attempts; Node applies this linearly per retry. */
export const REMOVE_RETRY_DELAY_MS = 100;

/** Injected remover, so tests can assert the policy without touching disk. */
export type Remover = typeof rm;

/** Codes that usually mean a transient share violation on Windows. */
const TRANSIENT_CODES = new Set(["EBUSY", "EPERM", "EACCES", "ENOTEMPTY", "EMFILE", "ENFILE"]);

function removalError(target: string, error: unknown): EnvError {
  const code = (error as NodeJS.ErrnoException).code;
  const transient = code !== undefined && TRANSIENT_CODES.has(code);
  return new EnvError(
    ErrorCode.fsRemoveFailed,
    `cannot remove ${target} after ${REMOVE_RETRIES} attempts` +
      (code ? ` (${code})` : "") +
      (transient ? "; a process, antivirus scanner or ACL still holds it" : ""),
    {
      cause: error instanceof Error ? error : undefined,
      details: {
        target,
        code,
        retries: REMOVE_RETRIES,
        retryDelayMs: REMOVE_RETRY_DELAY_MS,
        transient,
        remediation: transient
          ? "Close programs using the target, exclude the data directory from antivirus real-time scanning, then retry. A reboot clears a leaked handle."
          : "Check the path, permissions and free space, then retry.",
      },
    },
  );
}

/** Remove one path, retrying transient share violations. */
export async function removeTree(target: string, remover: Remover = rm): Promise<void> {
  try {
    await remover(target, {
      recursive: true,
      force: true,
      maxRetries: REMOVE_RETRIES,
      retryDelay: REMOVE_RETRY_DELAY_MS,
    });
  } catch (error) {
    if (error instanceof EnvError) throw error;
    throw removalError(target, error);
  }
}

/** Remove one file with the same transient-failure policy. */
export async function removeFile(target: string, remover: Remover = rm): Promise<void> {
  try {
    await remover(target, {
      force: true,
      maxRetries: REMOVE_RETRIES,
      retryDelay: REMOVE_RETRY_DELAY_MS,
    });
  } catch (error) {
    if (error instanceof EnvError) throw error;
    throw removalError(target, error);
  }
}
