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
/** Attempts per removal; five covers a scanner's first pass without stalling. */
export declare const REMOVE_RETRIES = 5;
/** Delay between attempts; Node applies this linearly per retry. */
export declare const REMOVE_RETRY_DELAY_MS = 100;
/** Injected remover, so tests can assert the policy without touching disk. */
export type Remover = typeof rm;
/** Remove one path, retrying transient share violations. */
export declare function removeTree(target: string, remover?: Remover): Promise<void>;
/** Remove one file with the same transient-failure policy. */
export declare function removeFile(target: string, remover?: Remover): Promise<void>;
