// R43: EnvSystemService safety domain operations.
import { isPathKey } from "dsh-env-core";
import {
  DEFAULT_SAFETY_LIMITS,
  inspectPathValue,
  protectedKeys,
  type HardeningLayers,
  type PathRisk,
  type ScopePathReport,
  type SnapshotSummary,
  type SystemSafetyReport,
} from "./safety.js";
import { listOsSnapshots } from "./snapshot.js";
import type { SafetyReportOptions } from "./service-contract.js";
import type { SystemServiceHost } from "./system-service-host.js";
import { normalizeExtraUserDirs } from "./system-service-helpers.js";

/**
 * Read-only safety posture: which keys the guard protects, the limits it
 * enforces, and a values-free risk inspection of every writable PATH.
 *
 * The report never returns a full PATH value; findings name the segment that
 * triggered them, which is enough to act on in the panel.
 */
export async function safetyReport(
  host: SystemServiceHost,
  options: SafetyReportOptions = {},
): Promise<SystemSafetyReport> {
  const platform = host.deps.platform;
  const windows = platform === "win32";
  const extraUserDirs = normalizeExtraUserDirs(host.config.pathUserDirs, options.extraUserDirs);
  const scopes: readonly ("user" | "sys")[] = windows ? ["user", "sys"] : ["user"];
  const paths: ScopePathReport[] = [];
  for (const scope of scopes) {
    try {
      const values = await host.read(scope);
      const key = Object.keys(values).find((name) => isPathKey(name, windows));
      if (key === undefined) {
        paths.push({
          scope,
          present: false,
          segments: 0,
          bytes: 0,
          risk: "ok",
          findings: [],
        });
        continue;
      }
      const inspection = await inspectPathValue(platform, values[key]!, {
        limits: DEFAULT_SAFETY_LIMITS,
        ...(host.statPath ? { statPath: host.statPath } : {}),
        ...(extraUserDirs.length > 0 ? { extraUserDirs } : {}),
      });
      paths.push({ scope, present: true, ...inspection });
    } catch {
      paths.push({ scope, present: false, segments: 0, bytes: 0, risk: "ok", findings: [] });
    }
  }
  let elevated = false;
  try {
    elevated = await host.isElevated();
  } catch {
    elevated = false;
  }
  const order: Record<PathRisk, number> = { ok: 0, warn: 1, high: 2 };
  const risk = paths.reduce<PathRisk>(
    (worst, item) => (order[item.risk] > order[worst] ? item.risk : worst),
    "ok",
  );
  const dataDir = host.dataDir();
  const snapshots: SnapshotSummary[] = [];
  if (dataDir !== undefined) {
    for (const scope of scopes) {
      try {
        const metas = await listOsSnapshots(dataDir, scope);
        const latest = metas[0];
        snapshots.push({
          scope,
          count: metas.length,
          ...(latest !== undefined
            ? { latestAt: latest.createdAt, latestRevision: latest.revision }
            : {}),
        });
      } catch {
        snapshots.push({ scope, count: 0 });
      }
    }
  }
  const hardening: HardeningLayers = {
    snapshots: dataDir !== undefined,
    snapshotEncryption: dataDir !== undefined,
    snapshotRestore: dataDir !== undefined,
    scopeLock: dataDir !== undefined,
    linkDetection: true,
    valueTypeWhitelist: true,
    hijackOrder: true,
  };
  return {
    platform,
    guard: "strict",
    protectedKeys: protectedKeys(platform),
    limits: DEFAULT_SAFETY_LIMITS,
    machineWritable: host.machineAllowed(),
    elevated,
    risk,
    paths,
    hardening,
    snapshots,
  };
}
