// R43: OS write guard, PATH transition safety and segment classification.
import { homedir } from "node:os";
import { EnvError, ErrorCode, isPathKey, keyId, normalizeSegment, splitPath } from "dsh-env-core";
import {
  DEFAULT_SAFETY_LIMITS,
  POSIX_CRITICAL_SEGMENTS,
  STAGING_SEGMENTS,
  WINDOWS_CRITICAL_SEGMENTS,
  assertSafeKey,
  byteLength,
  hasControlChars,
  isExpandableWindowsKey,
  isProtectedKey,
  lookup,
  windowsOf,
  type SafetyLimits,
} from "./safety-base.js";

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

export function emptySegmentCount(value: string, windows: boolean): number {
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
export function stripQuotes(segment: string): string {
  const quoted =
    segment.length > 1 &&
    ((segment.startsWith('"') && segment.endsWith('"')) ||
      (segment.startsWith("'") && segment.endsWith("'")));
  return quoted ? segment.slice(1, -1) : segment;
}

export function guardPathTransition(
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

export function isStaging(segment: string, windows: boolean): boolean {
  const id = normalizeSegment(segment, windows);
  return STAGING_SEGMENTS.some((item) => normalizeSegment(item, windows) === id);
}

/** True when `candidate` is `root` itself or lives underneath it. */
export function isWithinDirectory(candidate: string, root: string, windows: boolean): boolean {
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

export function hasExpansion(segment: string, windows: boolean): boolean {
  return windows ? segment.includes("%") : segment.includes("$");
}

export function relativeKind(segment: string, windows: boolean): boolean {
  if (windows) return !isAbsoluteWindows(segment);
  return !isAbsolutePosix(segment);
}
