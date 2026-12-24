import type { JournalRecord } from "./types.js";
import type { CoreServiceHost } from "./core-service-host.js";
/** Combine archived segments with the live journal window, sorted by seq. */
export declare function allJournal(host: CoreServiceHost): JournalRecord[];
/** Fail fast when persisted records skip a sequence number. */
export declare function validateJournal(host: CoreServiceHost): void;
/** Append one record and move the oldest window into an immutable segment. */
export declare function appendJournal(host: CoreServiceHost, record: JournalRecord): void;
/**
 * Append newly committed records to the independent monthly audit archive.
 *
 * Called only after `store.save` resolves, so a failed or rolled-back commit
 * never leaves a false "ok" line in the compliance archive. `auditArchivedSeq`
 * advances only for records handed to the append chain; `restoreAuditArchive`
 * seeds the watermark from the archive and backfills only the missing tail.
 */
export declare function queueAuditArchive(host: CoreServiceHost): void;
/** Add every unarchived state record to the pending queue (idempotent). */
export declare function collectAuditPending(host: CoreServiceHost): void;
/** Drop pending records without writing (backend has no append capability). */
export declare function acknowledgeAuditPending(host: CoreServiceHost): void;
/**
 * Append pending records month by month.
 *
 * Sequence order is preserved and the loop stops at the first failed month:
 * a later record must never overtake an earlier unarchived one, otherwise a
 * restart reading only the newest file would treat the gap as archived. On
 * failure the unarchived tail stays queued and a bounded backoff retry runs;
 * an append that already reached the file before failing can therefore be
 * retried (at-least-once), which is safer than silently dropping records.
 */
export declare function flushAuditArchive(host: CoreServiceHost): Promise<void>;
export declare function recordAuditError(host: CoreServiceHost, message: string): void;
export declare function clearAuditRetry(host: CoreServiceHost): void;
/** Retry a failed restore/flush with exponential backoff, capped at 60s. */
export declare function scheduleAuditRetry(host: CoreServiceHost): void;
/**
 * Find the newest archived sequence and append any state records the
 * archive missed. Monthly files sort chronologically; only the newest file
 * can contain the largest sequence, so startup reads one small tail file
 * rather than the whole archive history. A failed scan leaves the cursor
 * unverified and retries before any append may run.
 */
export declare function restoreAuditArchive(host: CoreServiceHost): Promise<void>;
/** Recent append-only audit failures, newest last (bounded to 20). */
export declare function auditArchiveErrors(host: CoreServiceHost): readonly string[];
export declare function segmentJournal(host: CoreServiceHost): void;
/** Drop archived segments beyond the count/age window; queue their files. */
export declare function pruneJournalSegments(host: CoreServiceHost): void;
/** Mirror archived segments to `<data>/journal/<id>.ndjson`; failures only warn. */
export declare function flushJournal(host: CoreServiceHost): Promise<void>;
export declare function deleteJournalFiles(host: CoreServiceHost): Promise<void>;
/**
 * Recent audit records, newest first.
 *
 * `offset` skips that many newest records so a caller can page through the
 * archived trail without loading everything at once. `all` returns the whole
 * filtered trail in one call; it is intended for file export, not for the
 * interactive panel.
 */
export declare function journal(host: CoreServiceHost, options?: {
    scope?: string;
    op?: string;
    limit?: number;
    offset?: number;
    all?: boolean;
}): Promise<{
    records: JournalRecord[];
    total: number;
    offset: number;
    limit: number;
    summary: {
        byOp: Record<string, number>;
        byScope: Record<string, number>;
        lastAt?: string;
    };
    archive: {
        enabled: boolean;
        errors: string[];
    };
}>;
/**
 * Record that clear-text secret values left the plugin.
 *
 * Reveals are reads, so this never advances a scope revision; it only appends
 * an audit row carrying the scope, actor and key names. Values are never
 * stored. Session scopes stay in memory by design, matching apply/rollback,
 * which skip session audits for the same reason.
 *
 * @param scope scope whose resolved view was revealed
 * @param keys keys whose clear-text value was disclosed
 * @param actor stable caller id such as `tool:env_get`
 * @returns whether the row was persisted, the normalized keys and, when it
 *   was not, a machine-readable reason
 */
export declare function recordReveal(host: CoreServiceHost, scope: string, keys: readonly string[], actor?: string): Promise<{
    recorded: boolean;
    keys: string[];
    seq?: number;
    reason?: string;
}>;
