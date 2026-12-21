import { isPathKey, joinPath, keyId, normalizeSegment, splitPath } from "dsh-env-core";
import type { SettingsWriteResult } from "dsh-env-core";
import type {
  SafetyReportOptions,
  SystemRestoreOptions,
  SystemRestoreReport,
  SystemWrite,
  SystemWriteReport,
  TerminalReportView,
  TerminalSampleSummary,
} from "./service.js";
import type { SystemSafetyReport } from "./safety.js";
import type { OsSnapshotMeta } from "./snapshot.js";
import type { LivePathSyncReport } from "./host-env.js";

/** Structural view of one OS environment domain. */
export interface SystemDomainRead {
  id: string;
  available: boolean;
  reason?: string;
  writable: boolean;
  values: Record<string, string>;
  source?: string;
  unresolved?: string[];
}

/** Structural view of the system provider used by consumers. */
export interface SystemTarget {
  read(scope: "user" | "sys"): Promise<Record<string, string>>;
  write(scope: "user" | "sys", changes: SystemWrite): Promise<void>;
  /** Optional richer write result: snapshot revision and guard warnings. */
  writeReport?(scope: "user" | "sys", changes: SystemWrite): Promise<SystemWriteReport>;
  capabilities?(): { platform?: NodeJS.Platform; reads?: string[]; writes: string[] };
  /** Optional read-only inventory of the surrounding environment domains. */
  domains?(ids?: readonly string[]): Promise<SystemDomainRead[]>;
  /** Optional inventory with a values-free status projection. */
  inventory?(
    ids?: readonly string[],
    options?: { force?: boolean; trigger?: string },
  ): Promise<{ domains: SystemDomainRead[]; scan?: unknown }>;
  /** Drop cached OS values before a forced read. */
  invalidate?(): void;
  /** Values-free inventory status for tool and panel consumers. */
  scanStatus?(ids?: readonly string[]): Promise<unknown>;
  /** Optional read-only terminal inventory for the host terminal page. */
  terminalInfo?(): Promise<TerminalReportView>;
  /** Optional explicit shell sample; returns metadata only. */
  sampleTerminal?(): Promise<TerminalSampleSummary>;
  /** Optional persistence of the plugin's own sampling toggles. */
  configureSampling?(patch: {
    enabled?: boolean;
    mode?: "clean" | "login";
  }): Promise<SettingsWriteResult>;
  /** Optional read-only safety posture (protected keys, PATH risk). */
  safetyReport?(options?: SafetyReportOptions): Promise<SystemSafetyReport>;
  /** Optional values-free metadata of retained OS snapshots (R9). */
  osSnapshots?(scope?: "user" | "sys"): Promise<OsSnapshotMeta[]>;
  /** Optional guarded restore of one retained OS snapshot (R9). */
  restoreOsSnapshot?(
    scope: "user" | "sys",
    revision?: number,
    options?: SystemRestoreOptions,
  ): Promise<SystemRestoreReport>;
  /**
   * R36: reconcile the running host process PATH with the current OS value
   * without writing the OS (used when a requested PATH already matches disk).
   */
  reconcileHostPath?(scope: "user" | "sys"): Promise<LivePathSyncReport | undefined>;
}

/** Strategy attached to a PATH change when it is mirrored to the OS. */
export type ScopePathStrategy = "replace" | "prepend" | "append" | "mask";

/**
 * One value that a scope wants the OS to carry. A missing value means remove.
 *
 * `strategy` lets the OS layer merge `prepend`/`append` PATH entries instead of
 * treating their raw value as the complete PATH. `allowPathShrink` is reserved
 * for explicit user-confirmed replace/restore flows; runtime activation and
 * merged syncs must leave it unset so the guard stays armed.
 */
export interface ScopeChange {
  key: string;
  value?: string;
  strategy?: ScopePathStrategy;
  allowPathShrink?: boolean;
}

/** Scope kinds the OS can carry. */
export type SystemScope = "user" | "sys";

/** Outcome of pushing one scope to the OS. */
export interface ScopeSyncResult {
  scope: SystemScope;
  written: boolean;
  set: string[];
  unset: string[];
  reason?: string;
  warnings?: string[];
  /** R36: PATH update applied to the running DSH process (when available). */
  livePath?: LivePathSyncReport;
}

/** Input for {@link mergeScopePath}. */
export interface PathMergeInput {
  /** Current OS PATH value, if any. */
  current?: string;
  /** Incoming plugin value (one or more segments). */
  value: string;
  strategy: Exclude<ScopePathStrategy, "mask"> | ScopePathStrategy;
  windows: boolean;
}

/** Result of merging one PATH change against the current OS value. */
export interface PathMergeResult {
  value?: string;
  warning?: string;
}

function scopeKind(scope: string): SystemScope | undefined {
  const kind = scope.split(":", 1)[0];
  return kind === "user" || kind === "sys" ? kind : undefined;
}

/**
 * Compute the complete OS PATH value for a scoped change (R23).
 *
 * - `replace` returns the value verbatim; an explicit whole-value write.
 * - `prepend`/`append` keep every current OS segment and add the incoming
 *   segments in the requested position, moving a segment instead of duplicating
 *   it. This removes the historical failure mode where a raw one-segment
 *   `PATH` entry overwrote the entire HKCU/HKLM PATH.
 * - `mask` never writes PATH; the caller receives a warning instead.
 */
export function mergeScopePath(input: PathMergeInput): PathMergeResult {
  const { windows, value } = input;
  if (input.strategy === "mask") {
    return { warning: "PATH mask is not mirrored to the OS; the existing PATH is kept" };
  }
  if (input.strategy === "replace") {
    return value.trim().length > 0
      ? { value }
      : { warning: "empty PATH replacement was skipped; the existing PATH is kept" };
  }

  const incoming = splitPath(value, windows);
  if (incoming.length === 0) {
    return { warning: "empty PATH addition was skipped; the existing PATH is kept" };
  }
  const base = splitPath(input.current ?? "", windows);
  const incomingIds = new Set(incoming.map((segment) => normalizeSegment(segment, windows)));
  const merged =
    input.strategy === "prepend"
      ? [
          ...incoming.filter(
            (segment, index) =>
              incoming.findIndex(
                (item) => normalizeSegment(item, windows) === normalizeSegment(segment, windows),
              ) === index,
          ),
          ...base.filter((segment) => !incomingIds.has(normalizeSegment(segment, windows))),
        ]
      : [
          ...base,
          ...incoming.filter((segment) => {
            const id = normalizeSegment(segment, windows);
            if (base.some((item) => normalizeSegment(item, windows) === id)) return false;
            if (
              incoming.findIndex((item) => normalizeSegment(item, windows) === id) !==
              incoming.indexOf(segment)
            )
              return false;
            return true;
          }),
        ];
  if (merged.length === 0) {
    return { warning: "PATH merge produced no segments; the existing PATH is kept" };
  }
  return { value: joinPath(merged, windows) };
}

/**
 * Push changed keys of a user or system scope into the OS environment.
 * Project, session and profile scopes stay inside the plugin state.
 *
 * R23: PATH changes are reconciled against the live OS value, never written
 * from a raw one-segment append/prepend entry. Removing a plugin PATH entry
 * only detaches it from the plugin; the OS PATH is left intact because the
 * guard forbids deleting PATH.
 */
export async function syncSystemScope(
  system: SystemTarget,
  scope: string,
  changes: readonly ScopeChange[],
): Promise<ScopeSyncResult | undefined> {
  const kind = scopeKind(scope);
  if (!kind) return undefined;
  const capabilities = system.capabilities?.();
  const windows = (capabilities?.platform ?? process.platform) === "win32";
  if (capabilities && !capabilities.writes.includes(kind)) {
    return {
      scope: kind,
      written: false,
      set: [],
      unset: [],
      reason:
        kind === "sys"
          ? "sys writes disabled or need elevation; use user scope for current-user env without admin"
          : "user writes disabled",
    };
  }

  const current = await system.read(kind);
  const actual = new Map<string, string>();
  for (const key of Object.keys(current)) actual.set(keyId(key, windows), key);

  const set: Record<string, string> = {};
  const unset = new Set<string>();
  const warnings: string[] = [];
  let allowPathShrink = false;
  let requestedPath = false;
  for (const change of changes) {
    const existing = actual.get(keyId(change.key, windows));
    const pathChange = isPathKey(change.key, windows);
    if (change.value === undefined) {
      if (pathChange) {
        warnings.push(`PATH 条目已从插件作用域移除，但未清空操作系统 ${kind} PATH（保留现有项）`);
        continue;
      }
      if (existing) unset.add(existing);
      delete set[existing ?? change.key];
      continue;
    }
    unset.delete(existing ?? change.key);
    const target = existing ?? change.key;
    let nextValue = change.value;
    if (pathChange) {
      const merged = mergeScopePath({
        current: existing ? current[existing] : undefined,
        value: change.value,
        strategy: change.strategy ?? "replace",
        windows,
      });
      if (merged.warning) warnings.push(merged.warning);
      if (merged.value === undefined) continue;
      nextValue = merged.value;
      requestedPath = true;
      if (
        merged.value === change.value &&
        change.strategy === "replace" &&
        change.allowPathShrink === true
      ) {
        allowPathShrink = true;
      }
    }
    if (current[target] !== nextValue) set[target] = nextValue;
  }

  const keys = Object.keys(set);
  if (keys.length === 0 && unset.size === 0) {
    let livePath: LivePathSyncReport | undefined;
    if (requestedPath && system.reconcileHostPath) {
      try {
        livePath = await system.reconcileHostPath(kind);
      } catch (error) {
        livePath = {
          updated: false,
          added: 0,
          removed: 0,
          reason: "apply-failed",
          warnings: [
            `当前 DSH 进程 PATH 同步失败：${error instanceof Error ? error.message : String(error)}`,
          ],
        };
      }
      if (livePath?.warnings) warnings.push(...livePath.warnings);
    }
    return {
      scope: kind,
      written: false,
      set: [],
      unset: [],
      ...(warnings.length > 0 ? { warnings } : {}),
      ...(livePath !== undefined ? { livePath } : {}),
    };
  }
  let livePath: LivePathSyncReport | undefined;
  if (system.writeReport) {
    const report = await system.writeReport(kind, {
      set,
      unset: [...unset],
      ...(allowPathShrink ? { allowPathShrink: true } : {}),
    });
    warnings.push(...report.warnings);
    livePath = report.livePath;
    if (livePath?.warnings && livePath.warnings.length > 0) {
      warnings.push(...livePath.warnings);
    }
  } else {
    await system.write(kind, {
      set,
      unset: [...unset],
      ...(allowPathShrink ? { allowPathShrink: true } : {}),
    });
  }
  return {
    scope: kind,
    written: true,
    set: keys,
    unset: [...unset],
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(livePath !== undefined ? { livePath } : {}),
  };
}

/** Push changed keys of a user scope into the OS user environment. */
export async function syncUserScope(
  system: SystemTarget,
  scope: string,
  changes: readonly ScopeChange[],
): Promise<ScopeSyncResult | undefined> {
  if (scope.split(":", 1)[0] !== "user") return undefined;
  return syncSystemScope(system, scope, changes);
}
