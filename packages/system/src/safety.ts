/**
 * Safety guards for operating-system environment writes.
 *
 * Every OS write passes two independent layers:
 *
 * 1. Pre-write guard: rejects writes that would damage the machine or turn an
 *    environment value into an injection vector. It never inspects the whole
 *    scope; it only judges the keys this write touches, plus the invariants a
 *    PATH transition must keep.
 * 2. Read-back verification: the caller re-reads the scope and compares every
 *    written key, so a provider that silently truncates or rewrites a value is
 *    detected and rolled back.
 *
 * The guard is deliberately conservative: it can only block, never repair.
 * Repairs belong to the reconciliation layer, which is auditable and planned.
 */
import { lstat, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { normalizeSegment, splitPath } from "dsh-env-core";
import {
  DEFAULT_SAFETY_LIMITS,
  POSIX_CRITICAL_SEGMENTS,
  WINDOWS_CRITICAL_SEGMENTS,
  byteLength,
  windowsOf,
  type SafetyLimits,
} from "./safety-base.js";
import {
  emptySegmentCount,
  hasExpansion,
  isStaging,
  isWithinDirectory,
  relativeKind,
  stripQuotes,
} from "./safety-guard.js";

export {
  DEFAULT_SAFETY_LIMITS,
  MAX_OS_VALUE_BYTES,
  MAX_PATH_BYTES,
  WARN_PATH_BYTES,
  WINDOWS_EXPANDABLE_KEYS,
  isExpandableWindowsKey,
  isProtectedKey,
  protectedKeys,
  type SafetyLimits,
} from "./safety-base.js";
export { guardSystemWrite, type GuardOptions, type GuardedWrite } from "./safety-guard.js";

/** Severity of one PATH finding. */
export type PathRisk = "ok" | "warn" | "high";

/** One reason a PATH value is not fully safe. */
export type PathFindingCode =
  | "relative-segment"
  | "quoted-segment"
  | "expandable-segment"
  | "staging-directory"
  | "duplicate-segment"
  | "empty-segment"
  | "missing-directory"
  | "world-writable-directory"
  | "linked-directory"
  | "user-directory"
  | "hijack-order"
  | "too-long";

/** One reason a PATH value is not fully safe. */
export interface PathFinding {
  code: PathFindingCode;
  detail: string;
}

/** Values-free PATH inspection used by the safety report. */
export interface PathInspection {
  segments: number;
  bytes: number;
  risk: PathRisk;
  findings: PathFinding[];
}

/**
 * Injectable `lstat`/`stat` probe for hermetic tests. `isSymbolicLink` is
 * optional so older probes keep working; the default probe reports it.
 */
export type StatPath = (path: string) => Promise<{
  isDirectory(): boolean;
  mode: number;
  isSymbolicLink?(): boolean;
}>;

/** Default probe: detects links with lstat, then follows them with stat. */
async function defaultStatPath(path: string): Promise<{
  isDirectory(): boolean;
  mode: number;
  isSymbolicLink(): boolean;
}> {
  const link = await lstat(path);
  if (link.isSymbolicLink()) {
    const target = await stat(path);
    return {
      isDirectory: () => target.isDirectory(),
      mode: target.mode,
      isSymbolicLink: () => true,
    };
  }
  return { isDirectory: () => link.isDirectory(), mode: link.mode, isSymbolicLink: () => false };
}

function criticalSegmentIds(windows: boolean): Set<string> {
  const list = windows ? WINDOWS_CRITICAL_SEGMENTS : POSIX_CRITICAL_SEGMENTS;
  return new Set(list.map((segment) => normalizeSegment(segment, windows)));
}

function readEnvValue(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  windows: boolean,
): string | undefined {
  if (Object.prototype.hasOwnProperty.call(env, name)) return env[name];
  if (!windows) return undefined;
  const lower = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === lower) return env[key];
  }
  return undefined;
}

/**
 * Expand `%VAR%` (Windows) or `$VAR`/`${VAR}` (POSIX) references for analysis
 * only. Returns `undefined` when any reference is unresolved, so callers never
 * classify a partially expanded path.
 */
function expandForInspection(
  segment: string,
  windows: boolean,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  if (windows) {
    if (!segment.includes("%")) return segment;
    let unresolved = false;
    const expanded = segment.replace(/%([^%]+)%/g, (match, name: string) => {
      const value = readEnvValue(env, name, true);
      if (value === undefined) {
        unresolved = true;
        return match;
      }
      return value;
    });
    return unresolved ? undefined : expanded;
  }
  if (!segment.includes("$")) return segment;
  let unresolved = false;
  const expanded = segment.replace(
    /\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g,
    (match, braced: string | undefined, bare: string | undefined) => {
      const value = env[String(braced ?? bare)];
      if (value === undefined) {
        unresolved = true;
        return match;
      }
      return value;
    },
  );
  return unresolved ? undefined : expanded;
}

/**
 * User-writable roots used by the PATH report. Explicit `userDirs` extend the
 * home directory without consulting the ambient environment; otherwise common
 * OS temp/profile variables are added so TEMP outside HOME is still recognized.
 */
function collectUserRoots(
  options: {
    homeDir?: string;
    userDirs?: readonly string[];
    /** R22: roots appended in addition to the default or explicit roots. */
    extraUserDirs?: readonly string[];
    env?: Readonly<Record<string, string | undefined>>;
  },
  windows: boolean,
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  const raw: (string | undefined)[] = [options.homeDir ?? homedir()];
  if (options.userDirs !== undefined) {
    raw.push(...options.userDirs);
  } else if (windows) {
    raw.push(
      readEnvValue(env, "USERPROFILE", true),
      readEnvValue(env, "LOCALAPPDATA", true),
      readEnvValue(env, "APPDATA", true),
      readEnvValue(env, "TEMP", true),
      readEnvValue(env, "TMP", true),
    );
    const drive = readEnvValue(env, "HOMEDRIVE", true);
    const homePath = readEnvValue(env, "HOMEPATH", true);
    if (drive && homePath) raw.push(`${drive}${homePath}`);
  } else {
    raw.push(
      readEnvValue(env, "HOME", false),
      readEnvValue(env, "TMPDIR", false),
      readEnvValue(env, "XDG_DATA_HOME", false),
      readEnvValue(env, "XDG_CONFIG_HOME", false),
      readEnvValue(env, "DSH_HOME", false),
    );
  }
  if (options.extraUserDirs !== undefined) raw.push(...options.extraUserDirs);
  const seen = new Set<string>();
  const roots: string[] = [];
  for (const value of raw) {
    if (!value || !value.trim()) continue;
    const id = normalizeSegment(value, windows);
    if (!id || id === "/" || id === "\\" || /^[a-z]:[\\/]?$/.test(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    roots.push(value);
  }
  return roots;
}

/**
 * Inspect one PATH value without returning secrets or the full value.
 *
 * Findings are ordered by severity so a UI can show the first item. The
 * function reads directory metadata best effort; an unreadable directory is
 * reported as missing instead of failing the whole report.
 *
 * Two findings go beyond the single-segment checks:
 *
 * - `linked-directory`: the directory is a symlink/junction, so its target can
 *   be swapped outside the plugin's control;
 * - `user-directory`: a directory under the user's home or another
 *   user-writable root (including fully expanded `%VAR%`/`$VAR` segments)
 *   appears before the first system directory. It is normally an ordinary
 *   absolute directory, yet the same user (or anything running as that user)
 *   can drop a shadowing binary into it;
 * - `hijack-order`: a risky segment (relative, staging, world-writable, linked
 *   or user-owned) appears before the first system directory, so a hostile
 *   binary there would win name resolution. The report only flags it; it never
 *   reorders user segments by itself.
 */
export async function inspectPathValue(
  platform: NodeJS.Platform,
  value: string,
  options: {
    statPath?: StatPath;
    limits?: SafetyLimits;
    homeDir?: string;
    /** Additional user-writable roots; replaces environment-derived roots. */
    userDirs?: readonly string[];
    /** R22: user-writable roots added after the default or explicit roots. */
    extraUserDirs?: readonly string[];
    /** Environment used to expand variable references; defaults to process.env. */
    env?: Readonly<Record<string, string | undefined>>;
  } = {},
): Promise<PathInspection> {
  const limits = options.limits ?? DEFAULT_SAFETY_LIMITS;
  const windows = windowsOf(platform);
  const statPath = options.statPath ?? defaultStatPath;
  const segments = splitPath(value, windows);
  const findings: PathFinding[] = [];
  const risky: { index: number; detail: string; code: PathFindingCode }[] = [];
  const userOwned: { index: number; segment: string }[] = [];
  const env = options.env ?? process.env;
  const userRoots = collectUserRoots(options, windows, env);
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  const critical = criticalSegmentIds(windows);

  for (const [index, segment] of segments.entries()) {
    const id = normalizeSegment(segment, windows);
    if (seen.has(id)) duplicates.add(segment);
    else seen.add(id);
    // Quotes are part of the stored spelling, not of the path; judge the bare
    // path so a quoted absolute directory is not reported as relative.
    const quoted =
      segment.length > 1 &&
      ((segment.startsWith('"') && segment.endsWith('"')) ||
        (segment.startsWith("'") && segment.endsWith("'")));
    const bare = stripQuotes(segment);
    if (relativeKind(bare, windows)) {
      findings.push({ code: "relative-segment", detail: segment });
      risky.push({ index, detail: segment, code: "relative-segment" });
      continue;
    }
    if (quoted) {
      findings.push({ code: "quoted-segment", detail: segment });
    }
    if (hasExpansion(bare, windows)) {
      findings.push({ code: "expandable-segment", detail: segment });
    }
    if (isStaging(bare, windows)) {
      findings.push({ code: "staging-directory", detail: segment });
      risky.push({ index, detail: segment, code: "staging-directory" });
    }
    if (hasExpansion(bare, windows)) {
      // R17: never stat the literal reference, but classify it when every
      // variable expands cleanly so `%USERPROFILE%\bin` or `$HOME/bin` before
      // a system directory is still reported as user-controlled.
      const expanded = expandForInspection(bare, windows, env);
      if (expanded !== undefined) {
        if (!isStaging(bare, windows) && isStaging(expanded, windows)) {
          findings.push({ code: "staging-directory", detail: segment });
          risky.push({ index, detail: segment, code: "staging-directory" });
        }
        if (userRoots.some((root) => isWithinDirectory(expanded, root, windows))) {
          userOwned.push({ index, segment });
        }
      }
      continue;
    }
    try {
      const info = await statPath(bare);
      if (!info.isDirectory()) {
        findings.push({ code: "missing-directory", detail: segment });
      } else {
        if (!windows && (info.mode & 0o002) !== 0) {
          findings.push({ code: "world-writable-directory", detail: segment });
          risky.push({ index, detail: segment, code: "world-writable-directory" });
        }
        if (info.isSymbolicLink?.() === true) {
          findings.push({ code: "linked-directory", detail: segment });
          risky.push({ index, detail: segment, code: "linked-directory" });
        }
        if (userRoots.some((root) => isWithinDirectory(bare, root, windows))) {
          userOwned.push({ index, segment });
        }
      }
    } catch {
      findings.push({ code: "missing-directory", detail: segment });
    }
  }

  // R7/R12: a risky segment ahead of the first system directory can shadow
  // system tools. Only flag when a system directory is actually present.
  const systemIndex = segments.findIndex((segment) =>
    critical.has(normalizeSegment(segment, windows)),
  );
  if (systemIndex >= 0) {
    const systemSegment = segments[systemIndex]!;
    const flagged = new Set<number>();
    for (const item of risky) {
      if (item.index >= systemIndex || flagged.has(item.index)) continue;
      flagged.add(item.index);
      findings.push({
        code: "hijack-order",
        detail: `${item.detail} precedes ${systemSegment}`,
      });
    }
    for (const item of userOwned) {
      if (item.index >= systemIndex || flagged.has(item.index)) continue;
      flagged.add(item.index);
      findings.push({ code: "user-directory", detail: item.segment });
      findings.push({
        code: "hijack-order",
        detail: `${item.segment} precedes ${systemSegment}`,
      });
    }
  }

  for (const segment of duplicates) {
    findings.push({ code: "duplicate-segment", detail: segment });
  }
  if (emptySegmentCount(value, windows) > 0) {
    findings.push({ code: "empty-segment", detail: `${emptySegmentCount(value, windows)} empty` });
  }
  const bytes = byteLength(value);
  if (bytes > limits.warnPathBytes) {
    findings.push({ code: "too-long", detail: `${bytes} bytes` });
  }

  const high =
    findings.some((item) => item.code === "relative-segment" || item.code === "hijack-order") ||
    bytes > limits.maxPathBytes;
  const risk: PathRisk = high ? "high" : findings.length > 0 ? "warn" : "ok";
  return { segments: segments.length, bytes, risk, findings };
}

/** One scope's PATH inspection in the safety report. */
export interface ScopePathReport extends PathInspection {
  scope: "user" | "sys";
  present: boolean;
}

/** Which defence-in-depth layers are active for this provider. */
export interface HardeningLayers {
  /** Pre-write snapshots persisted to the data directory (R1). */
  snapshots: boolean;
  /** Snapshot payloads are encrypted and authenticated at rest (R8). */
  snapshotEncryption: boolean;
  /** Explicit snapshot restore runs through guard + lock (R9). */
  snapshotRestore: boolean;
  /** Scope-level cross-process lock around every write (R3/R10). */
  scopeLock: boolean;
  /** Symlink/junction detection in the PATH report (R6). */
  linkDetection: boolean;
  /** Registry value-type whitelist instead of `%` inference (R2). */
  valueTypeWhitelist: boolean;
  /** Risky/user-owned before-system ordering findings (R7/R12). */
  hijackOrder: boolean;
}

/** Counts of retained snapshots for one scope; values are never included. */
export interface SnapshotSummary {
  scope: "user" | "sys";
  count: number;
  latestAt?: string;
  latestRevision?: number;
}

/** Read-only safety posture returned by `env_os safety`. */
export interface SystemSafetyReport {
  platform: NodeJS.Platform;
  guard: "strict";
  protectedKeys: readonly string[];
  limits: SafetyLimits;
  machineWritable: boolean;
  elevated: boolean;
  risk: PathRisk;
  paths: ScopePathReport[];
  /** Defence-in-depth layers currently active. */
  hardening: HardeningLayers;
  /** Retained snapshot summaries per scope; empty when no data dir exists. */
  snapshots: SnapshotSummary[];
}
