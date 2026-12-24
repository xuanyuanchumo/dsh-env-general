// R43: EnvService journal, audit archive and reveal records.
import { EnvError, ErrorCode } from "./errors.js";
import { sanitizeDiagnosticText } from "./diagnostics.js";
import type { JournalRecord } from "./types.js";
import { isSessionScope } from "./service-contract.js";
import type { CoreServiceHost } from "./core-service-host.js";

/** Combine archived segments with the live journal window, sorted by seq. */
export function allJournal(host: CoreServiceHost): JournalRecord[] {
  const segments = Object.values(host.state.journalSegments ?? {}).flatMap(
    (segment) => segment.records ?? [],
  );
  return [...segments, ...host.state.journal].sort((left, right) => left.seq - right.seq);
}

/** Fail fast when persisted records skip a sequence number. */
export function validateJournal(host: CoreServiceHost): void {
  if (host.journalChecked) return;
  let previous: number | undefined;
  for (const record of host.allJournal()) {
    if (previous !== undefined && record.seq !== previous + 1) {
      throw new EnvError(
        ErrorCode.journalGap,
        `journal gap: expected seq ${previous + 1}, found ${record.seq}`,
      );
    }
    previous = record.seq;
  }
  host.journalChecked = true;
}

/** Append one record and move the oldest window into an immutable segment. */
export function appendJournal(host: CoreServiceHost, record: JournalRecord): void {
  const last = host.allJournal().at(-1);
  if (last && record.seq !== last.seq + 1) {
    throw new EnvError(
      ErrorCode.journalGap,
      `journal gap: expected seq ${last.seq + 1}, got ${record.seq}`,
    );
  }
  host.state.journal.push(record);
  host.segmentJournal();
}

/**
 * Append newly committed records to the independent monthly audit archive.
 *
 * Called only after `store.save` resolves, so a failed or rolled-back commit
 * never leaves a false "ok" line in the compliance archive. `auditArchivedSeq`
 * advances only for records handed to the append chain; `restoreAuditArchive`
 * seeds the watermark from the archive and backfills only the missing tail.
 */
export function queueAuditArchive(host: CoreServiceHost): void {
  if (host.config.auditArchive === false || host.auditDisposed) return;
  if (!host.auditRestored) {
    // Never archive against an unverified watermark: a failed startup scan
    // left the cursor at 0 and appending now would duplicate the archive.
    host.scheduleAuditRetry();
    return;
  }
  // Fast path for the many persists that do not add a journal record.
  if ((host.state.journal.at(-1)?.seq ?? 0) <= host.auditArchivedSeq) return;
  host.collectAuditPending();
  if (host.auditPending.length === 0) return;
  const blobs = host.blobs;
  if (!blobs?.append) {
    host.acknowledgeAuditPending();
    return;
  }
  host.auditWrites = host.auditWrites.then(() => host.flushAuditArchive());
}

/** Add every unarchived state record to the pending queue (idempotent). */
export function collectAuditPending(host: CoreServiceHost): void {
  const queued = new Set(host.auditPending.map((record) => record.seq));
  for (const record of host.allJournal()) {
    if (record.seq <= host.auditArchivedSeq || queued.has(record.seq)) continue;
    host.auditPending.push(record);
    queued.add(record.seq);
  }
  host.auditPending.sort((left, right) => left.seq - right.seq);
}

/** Drop pending records without writing (backend has no append capability). */
export function acknowledgeAuditPending(host: CoreServiceHost): void {
  const last = host.auditPending.at(-1)?.seq;
  if (last !== undefined) host.auditArchivedSeq = Math.max(host.auditArchivedSeq, last);
  host.auditPending = [];
}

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
export async function flushAuditArchive(host: CoreServiceHost): Promise<void> {
  if (host.config.auditArchive === false || host.auditDisposed || !host.auditRestored) return;
  host.collectAuditPending();
  if (host.auditPending.length === 0) return;
  const blobs = host.blobs;
  if (!blobs?.append) {
    host.acknowledgeAuditPending();
    return;
  }
  // Group consecutive months so a first-enable backfill of a 1000-record
  // window costs one append per month, not one syscall per record.
  const groups: Array<{ month: string; records: JournalRecord[]; data: string }> = [];
  for (const record of host.auditPending) {
    const month = /^\d{4}-\d{2}/.test(record.ts)
      ? record.ts.slice(0, 7)
      : host.now().toISOString().slice(0, 7);
    const tail = groups.at(-1);
    const line = `${JSON.stringify(record)}\n`;
    if (tail && tail.month === month) {
      tail.records.push(record);
      tail.data += line;
    } else {
      groups.push({ month, records: [record], data: line });
    }
  }
  let archivedCount = 0;
  let lastSeq = host.auditArchivedSeq;
  for (const group of groups) {
    try {
      await blobs.append(`audit/${group.month}.ndjson`, group.data, {
        durable: host.config.journalFsync === true,
      });
    } catch (error) {
      host.recordAuditError(`${group.month}: ${(error as Error).message}`);
      host.scheduleAuditRetry();
      break;
    }
    archivedCount += group.records.length;
    lastSeq = Math.max(lastSeq, group.records.at(-1)?.seq ?? lastSeq);
  }
  if (archivedCount > 0) {
    host.auditPending = host.auditPending.slice(archivedCount);
    host.auditArchivedSeq = lastSeq;
  }
  if (host.auditPending.length === 0) {
    host.auditRetryAttempt = 0;
    host.clearAuditRetry();
  }
}

export function recordAuditError(host: CoreServiceHost, message: string): void {
  const safe = sanitizeDiagnosticText(message, 240);
  host.auditErrors.push(safe);
  if (host.auditErrors.length > 20) host.auditErrors.shift();
  host.diagnostics.record({
    level: "warn",
    event: "audit.archive_failed",
    source: "core",
    message: safe,
  });
}

export function clearAuditRetry(host: CoreServiceHost): void {
  if (host.auditRetryTimer !== undefined) {
    clearTimeout(host.auditRetryTimer);
    host.auditRetryTimer = undefined;
  }
}

/** Retry a failed restore/flush with exponential backoff, capped at 60s. */
export function scheduleAuditRetry(host: CoreServiceHost): void {
  if (host.auditDisposed || host.auditRetryTimer !== undefined) return;
  if (host.config.auditArchive === false) return;
  const delay = Math.min(60_000, host.auditRetryMs * 2 ** Math.min(host.auditRetryAttempt, 5));
  host.auditRetryAttempt += 1;
  host.auditRetryTimer = setTimeout(() => {
    host.auditRetryTimer = undefined;
    if (host.auditDisposed || host.config.auditArchive === false) return;
    host.auditWrites = host.auditWrites.then(() =>
      host.auditRestored ? host.flushAuditArchive() : host.restoreAuditArchive(),
    );
  }, delay);
  host.auditRetryTimer.unref?.();
}

/**
 * Find the newest archived sequence and append any state records the
 * archive missed. Monthly files sort chronologically; only the newest file
 * can contain the largest sequence, so startup reads one small tail file
 * rather than the whole archive history. A failed scan leaves the cursor
 * unverified and retries before any append may run.
 */
export async function restoreAuditArchive(host: CoreServiceHost): Promise<void> {
  const blobs = host.blobs;
  if (!blobs?.append) {
    host.auditRestored = true;
    return;
  }
  try {
    const files = (await blobs.list("audit"))
      .filter((name) => /^audit\/\d{4}-\d{2}\.ndjson$/.test(name))
      .sort();
    const newest = files.at(-1);
    host.auditArchivedSeq = 0;
    if (newest) {
      const text = await blobs.get(newest);
      const lines = text?.trimEnd().split("\n") ?? [];
      // A crash can leave a partial trailing line. Walk back to the newest
      // complete JSON record so a partial tail does not re-archive the
      // whole live window.
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        try {
          const seq = (JSON.parse(lines[index] ?? "") as { seq?: unknown }).seq;
          if (typeof seq === "number" && Number.isSafeInteger(seq) && seq > 0) {
            host.auditArchivedSeq = seq;
            break;
          }
        } catch {
          // Try the previous complete line.
        }
      }
    }
    host.auditRestored = true;
    host.auditRetryAttempt = 0;
    host.clearAuditRetry();
    // Read the archive watermark even when the setting is currently off, so
    // turning it on later does not re-append an existing archive.
    if (host.config.auditArchive === false) return;
    await host.flushAuditArchive();
  } catch (error) {
    host.auditRestored = false;
    host.recordAuditError(`restore: ${(error as Error).message}`);
    host.scheduleAuditRetry();
  }
}

/** Recent append-only audit failures, newest last (bounded to 20). */
export function auditArchiveErrors(host: CoreServiceHost): readonly string[] {
  return host.auditErrors.slice();
}

export function segmentJournal(host: CoreServiceHost): void {
  const limit = Math.max(1, host.config.journalLimit);
  while (host.state.journal.length > limit) {
    const moved = host.state.journal.splice(0, host.state.journal.length - limit);
    const first = moved[0];
    const last = moved.at(-1);
    if (!first || !last) return;
    const segments = (host.state.journalSegments ??= {});
    const id = `${first.seq}-${last.seq}`;
    const existing = segments[id];
    if (existing) {
      existing.records?.push(...moved);
      existing.count = (existing.count ?? 0) + moved.length;
      existing.to = last.seq;
      // The mirror must be rewritten when a segment grows.
      delete existing.file;
    } else {
      segments[id] = {
        id,
        from: first.seq,
        to: last.seq,
        count: moved.length,
        records: moved,
      };
    }
  }
  host.pruneJournalSegments();
}

/** Drop archived segments beyond the count/age window; queue their files. */
export function pruneJournalSegments(host: CoreServiceHost): void {
  const segments = Object.values(host.state.journalSegments ?? {}).sort((a, b) => a.from - b.from);
  const max = Math.max(1, host.config.journalMaxSegments);
  const cutoff =
    host.config.journalRetentionDays > 0
      ? host.now().getTime() - host.config.journalRetentionDays * 86_400_000
      : undefined;
  const drop = (segment: (typeof segments)[number]): void => {
    if (segment.file) host.journalDeletes.push(segment.file);
    delete host.state.journalSegments?.[segment.id];
  };
  while (segments.length > max) {
    const oldest = segments.shift();
    if (oldest) drop(oldest);
  }
  if (cutoff !== undefined) {
    for (const segment of segments) {
      const stamp = segment.records?.[0]?.ts;
      if (!stamp) continue;
      if (new Date(stamp).getTime() < cutoff) drop(segment);
      else break;
    }
  }
}

/** Mirror archived segments to `<data>/journal/<id>.ndjson`; failures only warn. */
export async function flushJournal(host: CoreServiceHost): Promise<void> {
  host.pruneJournalSegments();
  if (host.blobs) {
    for (const segment of Object.values(host.state.journalSegments ?? {})) {
      if (segment.file || !segment.records || segment.records.length === 0) continue;
      try {
        const name = `journal/${segment.id}.ndjson`;
        await host.blobs.put(name, segment.records.map((row) => JSON.stringify(row)).join("\n"), {
          durable: host.config.journalFsync,
        });
        segment.file = name;
        segment.count = segment.records.length;
      } catch {
        // Audit mirroring is advisory; the state document remains authoritative.
      }
    }
  }
  await host.deleteJournalFiles();
}

export async function deleteJournalFiles(host: CoreServiceHost): Promise<void> {
  if (!host.blobs) {
    host.journalDeletes.length = 0;
    return;
  }
  for (const name of host.journalDeletes.splice(0)) {
    try {
      await host.blobs.delete(name);
    } catch {
      // Best-effort retention.
    }
  }
}

/**
 * Recent audit records, newest first.
 *
 * `offset` skips that many newest records so a caller can page through the
 * archived trail without loading everything at once. `all` returns the whole
 * filtered trail in one call; it is intended for file export, not for the
 * interactive panel.
 */
export async function journal(
  host: CoreServiceHost,
  options: { scope?: string; op?: string; limit?: number; offset?: number; all?: boolean } = {},
): Promise<{
  records: JournalRecord[];
  total: number;
  offset: number;
  limit: number;
  summary: { byOp: Record<string, number>; byScope: Record<string, number>; lastAt?: string };
  archive: { enabled: boolean; errors: string[] };
}> {
  await host.ready();
  const scope = options.scope ? host.scopeId(options.scope) : undefined;
  const all = host.allJournal();
  const filtered = all.filter(
    (record) =>
      (scope ? record.scope === scope || record.scope.startsWith(`${scope}:`) : true) &&
      (options.op ? record.op === options.op : true),
  );
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
  const offset = options.all ? 0 : Math.min(Math.max(options.offset ?? 0, 0), filtered.length);
  const end = filtered.length - offset;
  const start = options.all ? 0 : Math.max(0, end - limit);
  const byOp: Record<string, number> = {};
  const byScope: Record<string, number> = {};
  for (const record of all) {
    byOp[record.op] = (byOp[record.op] ?? 0) + 1;
    byScope[record.scope] = (byScope[record.scope] ?? 0) + 1;
  }
  return {
    records: filtered.slice(start, end).reverse(),
    total: filtered.length,
    offset,
    limit: options.all ? filtered.length : limit,
    summary: { byOp, byScope, lastAt: all.at(-1)?.ts },
    archive: {
      enabled: host.config.auditArchive !== false && Boolean(host.blobs?.append),
      errors: host.auditErrors.slice(-5),
    },
  };
}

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
export async function recordReveal(
  host: CoreServiceHost,
  scope: string,
  keys: readonly string[],
  actor = "tool:env_get",
): Promise<{ recorded: boolean; keys: string[]; seq?: number; reason?: string }> {
  await host.ready();
  const id = host.scopeId(scope);
  const normalized = [
    ...new Set(keys.map((key) => String(key).trim()).filter((key) => key.length > 0)),
  ].sort();
  if (normalized.length === 0) return { recorded: false, keys: [], reason: "no-keys" };
  if (isSessionScope(id)) return { recorded: false, keys: normalized, reason: "session" };
  // A failing commit restores the journal/seq snapshot it took before its
  // own write. Serialize the audit append with the same queue so a reveal
  // that lands mid-commit cannot be dropped by that rollback.
  return host.commits.run(async () => {
    host.state.seq += 1;
    const seq = host.state.seq;
    host.appendJournal({
      seq,
      ts: host.stamp(),
      op: "reveal",
      scope: id,
      actor,
      result: "ok",
      warnings: [],
      keys: normalized,
    });
    try {
      await host.persist();
    } catch (error) {
      // The in-memory row stays and rides the next successful save; the caller
      // still gets the values and a warning that durability was not confirmed.
      host.recordDiagnostic({
        level: "warn",
        event: "audit.reveal_persist_failed",
        source: "core",
        op: "reveal",
        scope: id,
        keys: normalized,
        message: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error)),
      });
      return { recorded: false, keys: normalized, seq, reason: "persist-failed" };
    }
    return { recorded: true, keys: normalized, seq };
  });
}
