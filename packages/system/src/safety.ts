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
import { EnvError, ErrorCode, isPathKey, keyId, normalizeSegment, splitPath } from "dsh-env-core";

/** Windows keys that may legitimately store a REG_EXPAND_SZ reference. */
export const WINDOWS_EXPANDABLE_KEYS = ["PATH", "PSModulePath"] as const;

/** True when a Windows variable is allowed to expand `%NAME%` references. */
export function isExpandableWindowsKey(key: string): boolean {
  const upper = key.toUpperCase();
  return WINDOWS_EXPANDABLE_KEYS.some((name) => name.toUpperCase() === upper);
}

/** Largest single environment value the Windows environment block accepts. */
export const MAX_OS_VALUE_BYTES = 32_767;

/** PATH shares the environment-block limit; the warning line protects legacy tools. */
export const MAX_PATH_BYTES = 32_767;

/** Legacy tooling truncates PATH near 8 KiB; crossing it is worth a warning. */
export const WARN_PATH_BYTES = 8_191;

/** Limits a caller may lower for tests; production uses the defaults. */
export interface SafetyLimits {
  maxValueBytes: number;
  maxPathBytes: number;
  warnPathBytes: number;
}

/** Default limits shared by the guard and the report. */
export const DEFAULT_SAFETY_LIMITS: SafetyLimits = {
  maxValueBytes: MAX_OS_VALUE_BYTES,
  maxPathBytes: MAX_PATH_BYTES,
  warnPathBytes: WARN_PATH_BYTES,
};

/** Variable names this plugin must never modify or remove. */
const WINDOWS_PROTECTED = [
  "SystemRoot",
  "windir",
  "SystemDrive",
  "ComSpec",
  "PATHEXT",
  "OS",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "ProgramData",
  "ALLUSERSPROFILE",
] as const;

const POSIX_PROTECTED = ["HOME", "USER", "LOGNAME", "SHELL", "PWD", "OLDPWD"] as const;

/** Directory segments that must survive any PATH rewrite when already present. */
const WINDOWS_CRITICAL_SEGMENTS = [
  "%SystemRoot%",
  "%SystemRoot%\\system32",
  "%SystemRoot%\\System32\\Wbem",
  "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0",
  "C:\\Windows\\System32",
  "C:\\Windows",
] as const;

const POSIX_CRITICAL_SEGMENTS = [
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
  "/usr/local/bin",
] as const;

/** Directories that accept files from other users; putting them on PATH is risky. */
const STAGING_SEGMENTS = [
  "%TEMP%",
  "%TMP%",
  "C:\\Windows\\Temp",
  "C:\\Temp",
  "/tmp",
  "/var/tmp",
  "/dev/shm",
] as const;

const WINDOWS = "win32";

function windowsOf(platform: NodeJS.Platform): boolean {
  return platform === WINDOWS;
}

/** Keys protected on this platform, in declaration order. */
export function protectedKeys(platform: NodeJS.Platform): readonly string[] {
  return windowsOf(platform) ? WINDOWS_PROTECTED : POSIX_PROTECTED;
}

/** True when this plugin refuses to change `key`. */
export function isProtectedKey(platform: NodeJS.Platform, key: string): boolean {
  const id = keyId(key, windowsOf(platform));
  return protectedKeys(platform).some((name) => keyId(name, windowsOf(platform)) === id);
}

/** Portable name pattern accepted by the environment model. */
const SAFE_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

function assertSafeKey(key: string): void {
  if (!SAFE_KEY.test(key)) {
    throw new EnvError(
      ErrorCode.valueInvalid,
      `refusing to write ${JSON.stringify(key)}: names must match [A-Za-z_][A-Za-z0-9_]*`,
      { details: { key, reason: "invalid-name" } },
    );
  }
}

function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** Byte length in the encoding the OS stores. */
function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

/** One write request; structurally identical to the system service contract. */
export interface GuardedWrite {
  set: Record<string, string>;
  unset: readonly string[];
  /**
   * Explicit opt-in for an intentional large PATH shrink (snapshot restore or
   * user-confirmed replace). Runtime activation and merged syncs leave it
   * unset so a broken merge can never truncate the OS PATH silently.
   */
  allowPathShrink?: boolean;
}

/** Options accepted by {@link guardSystemWrite}. */
export interface GuardOptions {
  limits?: SafetyLimits;
  protectCriticalKeys?: boolean;
  /** See {@link GuardedWrite.allowPathShrink}. */
  allowPathShrink?: boolean;
}

/**
 * Validate one OS write against the safety policy.
 *
 * Returns human-readable warnings for conditions that should be surfaced but
 * must not block a legitimate write. Throws `E_UNSAFE_WRITE` for conditions
 * that can break the machine or inject code.
 */
export function guardSystemWrite(
  platform: NodeJS.Platform,
  changes: GuardedWrite,
  before: Readonly<Record<string, string>> = {},
  options: GuardOptions = {},
): string[] {
  const limits = options.limits ?? DEFAULT_SAFETY_LIMITS;
  const protect = options.protectCriticalKeys !== false;
  const windows = windowsOf(platform);
  const warnings: string[] = [];

  // R16: one logical key may appear only once per write. On Windows the map is
  // case-insensitive, so `PATH` and `Path` in the same write are rejected.
  const setIds = new Map<string, string>();
  for (const key of Object.keys(changes.set)) {
    const id = keyId(key, windows);
    const previous = setIds.get(id);
    if (previous !== undefined) {
      throw new EnvError(
        ErrorCode.unsafeWrite,
        `refusing to write duplicate key ${previous} and ${key} in the same write`,
        { details: { reason: "duplicate-key", keys: [previous, key] } },
      );
    }
    setIds.set(id, key);
  }
  const unsetIds = new Map<string, string>();
  for (const key of changes.unset) {
    const id = keyId(key, windows);
    const previous = unsetIds.get(id);
    if (previous !== undefined) {
      throw new EnvError(
        ErrorCode.unsafeWrite,
        `refusing to unset duplicate key ${previous} and ${key} in the same write`,
        { details: { reason: "duplicate-key", keys: [previous, key] } },
      );
    }
    const setKey = setIds.get(id);
    if (setKey !== undefined) {
      throw new EnvError(
        ErrorCode.unsafeWrite,
        `refusing to set and unset ${setKey} in the same write`,
        { details: { reason: "conflicting-key", key: setKey } },
      );
    }
    unsetIds.set(id, key);
  }

  for (const key of Object.keys(changes.set)) {
    assertSafeKey(key);
    const value = changes.set[key]!;
    if (hasControlChars(value)) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `refusing to write ${key}: OS values must be single-line`,
        { details: { key, reason: "control-character" } },
      );
    }
    const size = byteLength(value);
    // PATH gets a dedicated limit and reason from guardPathTransition.
    if (!isPathKey(key, windows) && size > limits.maxValueBytes) {
      throw new EnvError(
        ErrorCode.valueInvalid,
        `refusing to write ${key}: ${size} bytes exceeds ${limits.maxValueBytes}`,
        { details: { key, reason: "too-long", bytes: size } },
      );
    }
    if (protect && isProtectedKey(platform, key)) {
      const previous = lookup(before, key, windows);
      if (previous !== value) {
        throw new EnvError(ErrorCode.unsafeWrite, `refusing to change protected variable ${key}`, {
          details: { key, reason: "protected-key" },
        });
      }
    }
    // R2: only PATH and PSModulePath are stored as REG_EXPAND_SZ; every other
    // key keeps a literal value even when it contains percent signs.
    if (
      windows &&
      !isPathKey(key, windows) &&
      !isExpandableWindowsKey(key) &&
      /%[^%]+%/.test(value)
    ) {
      warnings.push(
        `${key} contains %...% text but is stored as a literal REG_SZ value; it will not expand`,
      );
    }
  }

  for (const key of changes.unset) {
    assertSafeKey(key);
    if (isPathKey(key, windows)) {
      throw new EnvError(
        ErrorCode.unsafeWrite,
        "refusing to remove PATH; write an explicit value instead",
        { details: { key, reason: "path-removal" } },
      );
    }
    if (protect && isProtectedKey(platform, key)) {
      throw new EnvError(ErrorCode.unsafeWrite, `refusing to remove protected variable ${key}`, {
        details: { key, reason: "protected-key" },
      });
    }
  }

  const pathKey = Object.keys(changes.set).find((key) => isPathKey(key, windows));
  if (pathKey !== undefined) {
    warnings.push(
      ...guardPathTransition(platform, before, changes.set[pathKey]!, limits, {
        allowPathShrink: options.allowPathShrink === true || changes.allowPathShrink === true,
      }),
    );
  }

  return warnings;
}

function lookup(
  values: Readonly<Record<string, string>>,
  key: string,
  windows: boolean,
): string | undefined {
  if (key in values) return values[key];
  if (!windows) return undefined;
  const id = keyId(key, true);
  const found = Object.keys(values).find((name) => keyId(name, true) === id);
  return found === undefined ? undefined : values[found];
}

function findPathValue(
  values: Readonly<Record<string, string>>,
  windows: boolean,
): string | undefined {
  const key = Object.keys(values).find((name) => isPathKey(name, windows));
  return key === undefined ? undefined : values[key];
}

function segmentSet(value: string, windows: boolean): Set<string> {
  return new Set(splitPath(value, windows).map((segment) => normalizeSegment(segment, windows)));
}

function duplicateCount(value: string, windows: boolean): number {
  const seen = new Set<string>();
  let duplicates = 0;
  for (const segment of splitPath(value, windows)) {
    const id = normalizeSegment(segment, windows);
    if (seen.has(id)) duplicates += 1;
    else seen.add(id);
  }
  return duplicates;
}

function emptySegmentCount(value: string, windows: boolean): number {
  const separator = windows ? ";" : ":";
  const parts = value.split(separator);
  if (parts.length <= 1) return 0;
  return parts.filter((part) => part.trim().length === 0).length;
}

/** True when a new Windows segment is an absolute drive or UNC path. */
function isAbsoluteWindows(segment: string): boolean {
  if (/^[A-Za-z]:[\\/]/.test(segment)) return true;
  // `%SystemRoot%\system32` and `%TEMP%` are absolute once expanded.
  if (/^%[^%]+%(?:[\\/]|$)/.test(segment)) return true;
  // A bare drive (`C:`) is current-directory relative, not absolute.
  return /^\\\\[^\\]+\\[^\\]+/.test(segment);
}

/** POSIX segment is absolute, or starts with a home/managed expansion. */
function isAbsolutePosix(segment: string): boolean {
  if (segment.startsWith("/")) return true;
  return /^\$(?:\{HOME\}|HOME|DSH_[A-Z0-9_]+)[/\\]/.test(segment);
}

/** Remove one matching pair of surrounding quotes from a PATH segment. */
function stripQuotes(segment: string): string {
  const quoted =
    segment.length > 1 &&
    ((segment.startsWith('"') && segment.endsWith('"')) ||
      (segment.startsWith("'") && segment.endsWith("'")));
  return quoted ? segment.slice(1, -1) : segment;
}

function guardPathTransition(
  platform: NodeJS.Platform,
  before: Readonly<Record<string, string>>,
  nextValue: string,
  limits: SafetyLimits,
  options: { allowPathShrink?: boolean } = {},
): string[] {
  const windows = windowsOf(platform);
  const warnings: string[] = [];

  if (nextValue.trim().length === 0) {
    throw new EnvError(ErrorCode.unsafeWrite, "refusing to write an empty PATH", {
      details: { reason: "path-empty" },
    });
  }
  const size = byteLength(nextValue);
  if (size > limits.maxPathBytes) {
    throw new EnvError(
      ErrorCode.unsafeWrite,
      `refusing to write PATH: ${size} bytes exceeds ${limits.maxPathBytes}`,
      { details: { reason: "path-too-long", bytes: size } },
    );
  }
  if (size > limits.warnPathBytes) {
    warnings.push(`PATH is ${size} bytes; tools that truncate near 8 KiB may lose entries`);
  }

  const beforeValue = findPathValue(before, windows) ?? "";
  const beforeList = splitPath(beforeValue, windows);
  const beforeSegments = segmentSet(beforeValue, windows);
  const nextSegments = splitPath(nextValue, windows);

  if (nextSegments.length === 0) {
    throw new EnvError(ErrorCode.unsafeWrite, "refusing to write a PATH without segments", {
      details: { reason: "path-empty" },
    });
  }

  const added = nextSegments.filter(
    (segment) => !beforeSegments.has(normalizeSegment(segment, windows)),
  );
  for (const segment of added) {
    const details = { reason: "path-segment", segment };
    if (segment.includes('"') || segment.includes("'")) {
      throw new EnvError(
        ErrorCode.unsafeWrite,
        "refusing to add a PATH segment that contains quotes",
        { details },
      );
    }
    if (windows && segment.includes("%")) {
      throw new EnvError(
        ErrorCode.unsafeWrite,
        "refusing to add a PATH segment that relies on %VAR% expansion",
        { details },
      );
    }
    if (segment.startsWith("\\\\?\\") || segment.startsWith("\\\\.\\")) {
      throw new EnvError(ErrorCode.unsafeWrite, "refusing to add a device-namespace PATH segment", {
        details,
      });
    }
    if (segment.includes("..")) {
      throw new EnvError(ErrorCode.unsafeWrite, "refusing to add a PATH segment containing ..", {
        details,
      });
    }
    if (windows ? !isAbsoluteWindows(segment) : !isAbsolutePosix(segment)) {
      throw new EnvError(ErrorCode.unsafeWrite, "refusing to add a relative PATH segment", {
        details,
      });
    }
    if (!windows && (segment.includes("$(") || segment.includes("`"))) {
      throw new EnvError(
        ErrorCode.unsafeWrite,
        "refusing to add a PATH segment with command substitution",
        { details },
      );
    }
  }

  const critical = windows ? WINDOWS_CRITICAL_SEGMENTS : POSIX_CRITICAL_SEGMENTS;
  const criticalIds = new Set(critical.map((segment) => normalizeSegment(segment, windows)));
  const nextIds = new Set(nextSegments.map((segment) => normalizeSegment(segment, windows)));
  for (const segment of critical) {
    const id = normalizeSegment(segment, windows);
    if (beforeSegments.has(id) && !nextIds.has(id)) {
      throw new EnvError(ErrorCode.unsafeWrite, "refusing to remove a system directory from PATH", {
        details: { reason: "path-critical-segment", segment },
      });
    }
  }

  // R23: a PATH rewrite must not collapse most of the existing entries. This
  // catches a raw prepend/append value or a composition baseline bug before it
  // reaches the registry. Explicit replace/restore flows opt in.
  if (
    options.allowPathShrink !== true &&
    beforeList.length >= 2 &&
    nextSegments.length < beforeList.length &&
    (nextSegments.length <= 1 || nextSegments.length * 3 <= beforeList.length)
  ) {
    throw new EnvError(
      ErrorCode.unsafeWrite,
      `refusing to shrink PATH from ${beforeList.length} to ${nextSegments.length} segments; write the merged value or opt in explicitly`,
      {
        details: {
          reason: "path-shrink",
          before: beforeList.length,
          after: nextSegments.length,
        },
      },
    );
  }

  // R16: surface risky segments that stay ahead of the first system directory
  // so the caller can repair the ordering; the write itself is not blocked.
  const firstSystemIndex = nextSegments.findIndex((segment) =>
    criticalIds.has(normalizeSegment(segment, windows)),
  );
  if (firstSystemIndex > 0) {
    const systemSegment = nextSegments[firstSystemIndex]!;
    const home = homedir();
    for (const segment of nextSegments.slice(0, firstSystemIndex)) {
      const bare = stripQuotes(segment);
      if (isStaging(bare, windows)) {
        warnings.push(
          `PATH entry ${segment} is a shared staging directory ahead of ${systemSegment}`,
        );
      } else if (relativeKind(bare, windows)) {
        warnings.push(`PATH entry ${segment} is relative and precedes ${systemSegment}`);
      } else if (home && isWithinDirectory(bare, home, windows)) {
        warnings.push(`PATH entry ${segment} is user-controlled and precedes ${systemSegment}`);
      }
    }
  }

  const beforeDuplicates = duplicateCount(beforeValue, windows);
  const nextDuplicates = duplicateCount(nextValue, windows);
  if (nextDuplicates > beforeDuplicates) {
    throw new EnvError(ErrorCode.unsafeWrite, "refusing to write a PATH with new duplicates", {
      details: { reason: "path-duplicate" },
    });
  }
  if (nextDuplicates > 0) {
    warnings.push(`PATH still holds ${nextDuplicates} duplicate segment(s)`);
  }

  const beforeEmpty = emptySegmentCount(beforeValue, windows);
  const nextEmpty = emptySegmentCount(nextValue, windows);
  if (nextEmpty > beforeEmpty) {
    throw new EnvError(ErrorCode.unsafeWrite, "refusing to add empty PATH segments", {
      details: { reason: "path-empty-segment" },
    });
  }
  return warnings;
}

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

function isStaging(segment: string, windows: boolean): boolean {
  const id = normalizeSegment(segment, windows);
  return STAGING_SEGMENTS.some((item) => normalizeSegment(item, windows) === id);
}

/** True when `candidate` is `root` itself or lives underneath it. */
function isWithinDirectory(candidate: string, root: string, windows: boolean): boolean {
  let path = normalizeSegment(candidate, windows);
  let base = normalizeSegment(root, windows);
  if (windows) {
    path = path.replace(/\//g, "\\");
    base = base.replace(/\//g, "\\");
  }
  if (!base) return false;
  if (path === base) return true;
  const separator = windows ? "\\" : "/";
  const prefix = base.endsWith(separator) ? base : `${base}${separator}`;
  return path.startsWith(prefix);
}

function hasExpansion(segment: string, windows: boolean): boolean {
  return windows ? segment.includes("%") : segment.includes("$");
}

function relativeKind(segment: string, windows: boolean): boolean {
  if (windows) return !isAbsoluteWindows(segment);
  return !isAbsolutePosix(segment);
}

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
