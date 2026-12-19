/**
 * Read-only provenance for the host launcher's layered environment snapshot.
 *
 * The host publishes `ctx.launchEnvironment` with `get()` and
 * `getFrom(name, sources)` lookups. The snapshot knows which layer supplied a
 * variable (`process`, `project-env`, or `user-env`), but it does not expose an
 * enumeration API. This module queries only caller-supplied variable names and
 * returns source metadata without ever returning variable values.
 *
 * Older hosts may not publish the slot. The probe is structural and optional:
 * callers receive `{ available: false, reason }` and continue without failing.
 *
 * @module dsh-env-core/launch-env
 */

/** Layer ordering used by the host launcher (first match wins). */
export type LaunchEnvironmentSource = "process" | "project-env" | "user-env";

export type LaunchEnvironmentUnavailableReason =
  | "host_unavailable"
  | "invalid_snapshot"
  | "lookup_failed";

/** One queried variable. Values are deliberately never included. */
export interface LaunchEnvironmentKeyView {
  /** Variable name exactly as requested. */
  key: string;
  /** True when the snapshot resolves the variable to a string value. */
  found: boolean;
  /** Layer that supplied the value, when found. */
  source?: LaunchEnvironmentSource;
  /** File path for project/user `.env` layers, when supplied. */
  path?: string;
  /** Set only when this individual lookup threw. */
  reason?: "lookup_failed";
}

/** Result of querying a host launch-environment snapshot. */
export interface LaunchEnvironmentView {
  /** True when the host exposed a usable snapshot. */
  available: boolean;
  /** Present when `available` is false. */
  reason?: LaunchEnvironmentUnavailableReason;
  /** True when the host process was launched through SSH (process layer only). */
  ssh?: boolean;
  /** Queried keys in request order; empty when the snapshot is unavailable. */
  keys: LaunchEnvironmentKeyView[];
}

/** Structural snapshot surface used without importing host packages. */
export interface LaunchEnvironmentSnapshotLike {
  get?(name: string): unknown;
  getFrom?(name: string, sources: readonly LaunchEnvironmentSource[]): unknown;
}

/** Options for deterministic tests. */
export interface DescribeLaunchEnvironmentOptions {
  /** Platform used for case-insensitive key deduplication (default: `process.platform`). */
  platform?: NodeJS.Platform;
}

const LAUNCH_SOURCES: readonly LaunchEnvironmentSource[] = ["process", "project-env", "user-env"];

const MAX_QUERY_KEYS = 32;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function snapshotOf(ctx: unknown): unknown {
  if (!isRecord(ctx)) return undefined;
  const getter = (ctx as { get?: unknown }).get;
  if (typeof getter === "function") {
    try {
      const value = (getter as (name: string, strict?: boolean) => unknown).call(
        ctx,
        "launchEnvironment",
        false,
      );
      if (value !== undefined && value !== null) return value;
    } catch {
      // Fall through to the direct property probe below.
    }
  }
  try {
    return (ctx as { launchEnvironment?: unknown }).launchEnvironment;
  } catch {
    return undefined;
  }
}

function isUsableSnapshot(value: unknown): value is LaunchEnvironmentSnapshotLike {
  if (!isRecord(value)) return false;
  const face = value as LaunchEnvironmentSnapshotLike;
  return typeof face.get === "function" || typeof face.getFrom === "function";
}

function normalizeKeys(keys: readonly string[], platform: NodeJS.Platform): string[] {
  const seen = new Set<string>();
  const output: string[] = [];
  for (const raw of keys) {
    if (typeof raw !== "string") continue;
    const key = raw.trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key)) continue;
    const id = platform === "win32" ? key.toUpperCase() : key;
    if (seen.has(id)) continue;
    seen.add(id);
    output.push(key);
    if (output.length >= MAX_QUERY_KEYS) break;
  }
  return output;
}

function isLaunchSource(value: unknown): value is LaunchEnvironmentSource {
  return typeof value === "string" && (LAUNCH_SOURCES as readonly string[]).includes(value);
}

function entryView(key: string, raw: unknown): LaunchEnvironmentKeyView {
  if (!isRecord(raw) || typeof raw.value !== "string" || !isLaunchSource(raw.source)) {
    return { key, found: false };
  }
  const path =
    raw.source !== "process" && typeof raw.path === "string" && raw.path.length > 0
      ? raw.path
      : undefined;
  return { key, found: true, source: raw.source, ...(path === undefined ? {} : { path }) };
}

function readKey(snapshot: LaunchEnvironmentSnapshotLike, key: string): LaunchEnvironmentKeyView {
  try {
    const raw =
      typeof snapshot.getFrom === "function"
        ? snapshot.getFrom(key, LAUNCH_SOURCES)
        : snapshot.get?.(key);
    return entryView(key, raw);
  } catch {
    return { key, found: false, reason: "lookup_failed" };
  }
}

function processFlag(snapshot: LaunchEnvironmentSnapshotLike, key: string): boolean | undefined {
  if (typeof snapshot.getFrom !== "function") return undefined;
  try {
    const raw = snapshot.getFrom(key, ["process"]);
    if (!isRecord(raw) || typeof raw.value !== "string") return false;
    return raw.value.length > 0;
  } catch {
    return undefined;
  }
}

function readSsh(snapshot: LaunchEnvironmentSnapshotLike): boolean | undefined {
  const connection = processFlag(snapshot, "SSH_CONNECTION");
  const tty = processFlag(snapshot, "SSH_TTY");
  if (connection === undefined && tty === undefined) return undefined;
  return connection === true || tty === true;
}

/**
 * Query the optional host launch-environment snapshot for variable provenance.
 *
 * The function never returns values and never throws. Missing host slots,
 * malformed snapshots, and per-key lookup failures are represented in the
 * returned plain data so callers can display a truthful degraded state.
 */
export function describeLaunchEnvironment(
  ctx: unknown,
  keys: readonly string[],
  options: DescribeLaunchEnvironmentOptions = {},
): LaunchEnvironmentView {
  const raw = snapshotOf(ctx);
  const snapshot = isUsableSnapshot(raw) ? raw : undefined;
  if (!snapshot) {
    return {
      available: false,
      reason: raw === undefined || raw === null ? "host_unavailable" : "invalid_snapshot",
      keys: [],
    };
  }
  try {
    const normalized = normalizeKeys(keys, options.platform ?? process.platform);
    const ssh = readSsh(snapshot);
    return {
      available: true,
      ...(ssh === undefined ? {} : { ssh }),
      keys: normalized.map((key) => readKey(snapshot, key)),
    };
  } catch {
    return { available: false, reason: "lookup_failed", keys: [] };
  }
}
