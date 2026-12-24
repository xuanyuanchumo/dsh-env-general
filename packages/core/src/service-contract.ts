import Schema from "@deepseek-ai/schemastery";
import type { DiagnosticsSummary } from "./diagnostics.js";
import { keyId } from "./path.js";
import type { ProjectFileInfo } from "./project-file.js";
import type { ProjectWatchHandle } from "./project-watch.js";
import type { StateStore } from "./store.js";
import type { EnvEntry, EnvKind, LayerValue, ScopeId } from "./types.js";

/** True for the session layer and every `session:<name>` node. */
export function isSessionScope(id: string): boolean {
  return id === "session" || id.startsWith("session:");
}

/** Build the per-layer view used by the provenance panel. */
export function buildLayerChain(
  layers: { scope: ScopeId; entries: Record<string, EnvEntry> }[],
  key: string,
  reveal: boolean,
): LayerValue[] {
  const wanted = keyId(key);
  const rows = layers.map(({ scope, entries }) => {
    let best: EnvEntry | undefined;
    for (const entry of Object.values(entries)) {
      if (keyId(entry.key) !== wanted) continue;
      if (
        !best ||
        entry.priority > best.priority ||
        (entry.priority === best.priority && entry.updatedAt > best.updatedAt)
      ) {
        best = entry;
      }
    }
    return { scope, entry: best };
  });
  let lastMask = -1;
  let lastPathReplace = -1;
  for (let index = 0; index < rows.length; index += 1) {
    const entry = rows[index]?.entry;
    if (entry?.strategy === "mask") lastMask = index;
    if (wanted === "PATH" && entry?.strategy === "replace") lastPathReplace = index;
  }
  const isPath = wanted === "PATH";
  const lastReset = Math.max(lastMask, lastPathReplace);
  let winner = -1;
  if (!isPath) {
    for (let index = lastMask + 1; index < rows.length; index += 1) {
      const entry = rows[index]?.entry;
      if (entry && entry.strategy !== "mask") winner = index;
    }
  }
  return rows.map(({ scope, entry }, index) => {
    if (!entry) {
      return { scope, present: false, masked: false, state: "absent" };
    }
    const masked = entry.kind === "secret" && !reveal;
    const state: LayerValue["state"] =
      entry.strategy === "mask"
        ? "masked"
        : index < lastReset
          ? "shadowed"
          : isPath
            ? entry.strategy === "replace"
              ? "winner"
              : "composed"
            : index === winner
              ? "winner"
              : "shadowed";
    return {
      scope,
      present: true,
      kind: entry.kind,
      masked,
      value: masked ? "****" : entry.value,
      strategy: entry.strategy,
      priority: entry.priority,
      updatedAt: entry.updatedAt,
      updatedBy: entry.updatedBy,
      state,
    };
  });
}

/** Plugin configuration for the engine. */
export interface Config {
  /** Root that keeps `state.json`, snapshots and the journal. */
  dataDir?: string;
  /** Storage backend name resolved through `ctx.storage`. */
  storageBackend: string;
  /** File that marks a project scope. */
  defaultProjectFile: string;
  /** Plans expire after this many milliseconds. */
  planTtlMs: number;
  /** Snapshot files kept per scope. */
  maxSnapshots: number;
  /** Journal records kept in memory. */
  journalLimit: number;
  /** Archived journal segments kept on disk (oldest are pruned first). */
  journalMaxSegments: number;
  /** Drop archived journal segments older than this many days; 0 disables the age check. */
  journalRetentionDays: number;
  /** Flush journal files and the state pointer to disk before resolving. */
  journalFsync?: boolean;
  /**
   * Mirror every journal record into a month-partitioned, append-only
   * `audit/YYYY-MM.ndjson` file. The archive is independent of
   * `journalLimit`/`journalRetentionDays`, so compliance evidence survives
   * live-window pruning. Defaults to on; failures are advisory and never block
   * the state commit.
   */
  auditArchive?: boolean;
  /**
   * Deprecated compatibility key. Machine writes are now enabled only from
   * the panel for the current session; this value is accepted but ignored.
   */
  allowSystemWrite?: boolean;
  /** Named profile (for example `desktop`) inserted into session/project chains. */
  activeProfile?: string;
  /** Named session inserted into project chains. */
  activeSession?: string;
  /** Follow the host session working directory and bind/clear the active project automatically. */
  autoProjectActivation?: boolean;
  /**
   * Refuse operations when another process owns the same data directory. The
   * host stays alive, while core tools/panel fail closed with `E_STATE_LOCKED`.
   */
  singleWriter?: boolean;
}

/**
 * Shared change marker written after every durable commit. Hosts that keep the
 * state in a KV unit leave no `state.json` on disk; the panel still needs one
 * backend-agnostic file whose metadata says "re-read your models".
 */
export const CHANGE_MARKER = ".dsh-env-change.json";

/** Public health status for the panel health endpoint and diagnostics tools. */
export type CoreHealthStatus = "ok" | "degraded" | "locked";

/** Public, values-free health snapshot of the engine. */
export interface CoreHealthView {
  status: CoreHealthStatus;
  state: "starting" | "ready" | "locked" | "failed";
  ready: boolean;
  warnings: string[];
  error?: { code: string; message: string };
  auditArchive: {
    enabled: boolean;
    restored: boolean;
    pending: number;
    errors: string[];
  };
  diagnostics: DiagnosticsSummary;
}

/** Schemastery schema of {@link Config}. */
export const Config: Schema<Config> = Schema.object({
  dataDir: Schema.string(),
  storageBackend: Schema.string().default("json"),
  defaultProjectFile: Schema.string().default(".dshenv.toml"),
  planTtlMs: Schema.natural()
    .default(600_000)
    .volatile()
    .description("Plan lifetime in milliseconds"),
  maxSnapshots: Schema.natural().default(5).volatile().description("Snapshot files kept per scope"),
  journalLimit: Schema.natural()
    .default(1000)
    .volatile()
    .description("Journal records kept in memory"),
  journalMaxSegments: Schema.natural()
    .default(50)
    .volatile()
    .description("Archived journal segments kept on disk"),
  journalRetentionDays: Schema.natural()
    .default(30)
    .volatile()
    .description("Journal archive retention in days (0 disables the age check)"),
  journalFsync: Schema.boolean().default(false),
  auditArchive: Schema.boolean()
    .default(true)
    .volatile()
    .description("Append journal records to an independent monthly audit archive"),
  allowSystemWrite: Schema.boolean().default(false),
  activeProfile: Schema.string().volatile().description("Named profile inserted into scope chains"),
  activeSession: Schema.string()
    .volatile()
    .description("Named session inserted into project chains"),
  autoProjectActivation: Schema.boolean().default(true),
  singleWriter: Schema.boolean().default(true),
}) as unknown as Schema<Config>;

/** Where the engine keeps state. */
export interface EnvServiceDeps {
  store?: StateStore;
  now?: () => Date;
  /** Base delay before retrying a failed audit archive append (default 5000 ms). */
  auditRetryMs?: number;
  /**
   * Persist diagnostics/failure audit files in `dataDir`. Defaults to true
   * for the normal file-backed service and false for injected stores so unit
   * tests and custom backends never get unexpected filesystem side effects.
   */
  persistDiagnostics?: boolean;
}

/** Resolved view of one scope. */
export interface ResolveView {
  scope: ScopeId;
  revision: number;
  values: Record<string, { value: string; kind: EnvKind; secret: boolean; sources: ScopeId[] }>;
}

/** Result of registering a project marker watcher. */
export interface ProjectWatchView {
  cwd: string;
  file?: ProjectFileInfo;
  root?: string;
  watching: true;
  directories: string[];
  reused: boolean;
}

/** One filesystem watcher plus the sessions that opted into it. */
export interface ProjectWatch {
  readonly handle: ProjectWatchHandle;
  /**
   * Host sessions that opted into this root. Weak references keep a session
   * object collectable after the host closes it; dead entries are pruned on
   * every owner lookup.
   */
  readonly owners: WeakRef<object>[];
  /** One panel/no-session interest, shared by every stateless request. */
  panel: boolean;
}
