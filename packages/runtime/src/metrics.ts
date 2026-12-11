/**
 * Process-wide observability counters for the runtime trust and index paths.
 *
 * The counters are aggregate only: they never record URLs, key material,
 * signatures or any plaintext payload (research/07 §6 P2 acceptance). A single
 * module-level registry keeps the hot path cheap — one integer increment per
 * event — and the panel/tools read an immutable snapshot on demand.
 *
 * @module dsh-env-runtime/metrics
 */

/** Aggregate counters exposed to diagnostics and the audit export. */
export interface RuntimeMetrics {
  /** Detached signature verifications attempted (archive + index). */
  signatureAttempts: number;
  /** Verifications that accepted the payload. */
  signatureAccepted: number;
  /** Verifications rejected for a bad/missing signature. */
  signatureRejected: number;
  /** Rejections because every key was revoked or expired. */
  signatureNoActiveKey: number;
  /** Rejections because a threshold quorum was not met. */
  signatureThresholdFailed: number;
  /** Keys excluded by an explicit revocation or a source revocation list. */
  keysRevoked: number;
  /** Keys excluded by a key-level `notAfter` expiry. */
  keysExpired: number;
  /** GPG backend verifications attempted. */
  gpgAttempts: number;
  /** GPG verifications that failed closed (missing tool/keyring or bad sig). */
  gpgFailed: number;
  /** Index cache hits served without a network fetch. */
  indexCacheHits: number;
  /** Index cache misses that fetched the source. */
  indexCacheMisses: number;
  /** Monotonic-sequence replays rejected. */
  indexReplayRejected: number;
}

const counters: RuntimeMetrics = {
  signatureAttempts: 0,
  signatureAccepted: 0,
  signatureRejected: 0,
  signatureNoActiveKey: 0,
  signatureThresholdFailed: 0,
  keysRevoked: 0,
  keysExpired: 0,
  gpgAttempts: 0,
  gpgFailed: 0,
  indexCacheHits: 0,
  indexCacheMisses: 0,
  indexReplayRejected: 0,
};

/** Names of the counters, for stable iteration in exports. */
export const METRIC_NAMES = Object.keys(counters) as Array<keyof RuntimeMetrics>;

/**
 * Increment one counter by a positive integer `delta` (default 1). Unknown
 * names and non-positive or fractional deltas are ignored so the hot path never
 * throws and the counters stay integral.
 */
export function recordMetric(name: keyof RuntimeMetrics, delta = 1): void {
  if (!Number.isInteger(delta) || delta <= 0) return;
  if (!Object.hasOwn(counters, name)) return;
  counters[name] += delta;
}

/** Immutable snapshot of every counter. */
export function metricsSnapshot(): RuntimeMetrics {
  return { ...counters };
}

/** Reset every counter; used by tests and an explicit operator action. */
export function resetMetrics(): void {
  for (const name of METRIC_NAMES) counters[name] = 0;
}

/** One row of the audit export: a counter name and its current value. */
export interface MetricAuditRow {
  metric: keyof RuntimeMetrics;
  value: number;
}

/**
 * Canonical audit export rows, sorted by metric name. The export carries only
 * aggregate counters and a generation timestamp — never request payloads.
 */
export function metricsAuditRows(now = Date.now()): {
  generatedAt: string;
  rows: MetricAuditRow[];
} {
  const rows = METRIC_NAMES.map((metric) => ({ metric, value: counters[metric] })).sort((a, b) =>
    a.metric < b.metric ? -1 : a.metric > b.metric ? 1 : 0,
  );
  return { generatedAt: new Date(now).toISOString(), rows };
}
