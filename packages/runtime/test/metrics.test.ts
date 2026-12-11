import { beforeEach, describe, expect, it } from "vitest";
import {
  METRIC_NAMES,
  metricsAuditRows,
  metricsSnapshot,
  recordMetric,
  resetMetrics,
} from "../src/metrics.ts";

describe("runtime metrics", () => {
  beforeEach(() => resetMetrics());

  it("starts every counter at zero and snapshots a copy", () => {
    const snapshot = metricsSnapshot();
    for (const name of METRIC_NAMES) expect(snapshot[name]).toBe(0);
    snapshot.signatureAttempts = 99;
    expect(metricsSnapshot().signatureAttempts).toBe(0);
  });

  it("accumulates integer increments per counter", () => {
    recordMetric("signatureAttempts");
    recordMetric("signatureAttempts", 2);
    recordMetric("signatureRejected", 3);
    const snapshot = metricsSnapshot();
    expect(snapshot.signatureAttempts).toBe(3);
    expect(snapshot.signatureRejected).toBe(3);
    expect(snapshot.signatureAccepted).toBe(0);
  });

  it("ignores unknown names and non-positive or fractional deltas", () => {
    recordMetric("notAMetric" as never);
    recordMetric("signatureAttempts", 0);
    recordMetric("signatureAttempts", -1);
    recordMetric("signatureAttempts", 1.5);
    expect(metricsSnapshot().signatureAttempts).toBe(0);
    expect(Object.hasOwn(metricsSnapshot(), "notAMetric")).toBe(false);
  });

  it("exports canonical audit rows with a timestamp and no sensitive data", () => {
    recordMetric("indexCacheHits", 4);
    recordMetric("gpgFailed", 1);
    const audit = metricsAuditRows(1_700_000_000_000);
    expect(audit.generatedAt).toBe(new Date(1_700_000_000_000).toISOString());
    expect(audit.rows).toHaveLength(METRIC_NAMES.length);
    const hits = audit.rows.find((row) => row.metric === "indexCacheHits");
    expect(hits).toMatchObject({ metric: "indexCacheHits", value: 4 });
    for (const row of audit.rows) {
      expect(Number.isInteger(row.value)).toBe(true);
      expect(Object.keys(row).sort()).toEqual(["metric", "value"]);
    }
    const names = audit.rows.map((row) => row.metric);
    expect([...names].sort()).toEqual(names);
  });

  it("resetMetrics clears all counters", () => {
    recordMetric("signatureAccepted", 5);
    resetMetrics();
    expect(metricsSnapshot().signatureAccepted).toBe(0);
  });
});
