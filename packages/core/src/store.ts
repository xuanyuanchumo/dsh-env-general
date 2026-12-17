import {
  appendFile,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import type { KvUnit } from "@deepseek-ai/dsh-storage";
import { createState, parseScopeId, SCOPE_ORDER, scopeRank } from "./scopes.js";
import { isEnvKind, isStrategy, isValidKey, isValidValue } from "./plan.js";
import { keyId } from "./path.js";
import type {
  ChangePlan,
  EnvEntry,
  EnvState,
  JournalRecord,
  JournalSegment,
  PathLedger,
  ScopeNode,
  Snapshot,
} from "./types.js";

/** Stable timestamp for repaired entries; avoids allocating a Date per entry. */
const EPOCH = new Date(0).toISOString();

/** Persistence contract used by the engine. */
export interface StateStore {
  load(): Promise<EnvState>;
  save(state: EnvState): Promise<void>;
  close?(): Promise<void>;
  /** Optional content-addressed blob backend for snapshots and journal mirrors. */
  blobs?: BlobStore;
}

/** Flat file storage for large, immutable artefacts (snapshots, journal segments). */
export interface BlobStore {
  /**
   * Write one blob. `durable` asks the backend to flush the file and its
   * directory before resolving; backends without a disk journal may ignore it.
   */
  put(name: string, data: string, options?: { durable?: boolean }): Promise<void>;
  /**
   * Append one record without rewriting earlier bytes. Used by the independent
   * audit archive, whose contract is append-only and survives journal pruning.
   * Backends that cannot append may omit this method; callers degrade safely.
   */
  append?(name: string, data: string, options?: { durable?: boolean }): Promise<void>;
  get(name: string): Promise<string | undefined>;
  delete(name: string): Promise<void>;
  /** One-level listing under a prefix such as `snapshots` or `journal`. */
  list(prefix: string): Promise<string[]>;
}

/**
 * Flush one file with `fsync`. Directory handles are not syncable on Windows,
 * so callers skip that half there and keep the file flush.
 */
async function syncFile(path: string): Promise<void> {
  // Windows rejects FlushFileBuffers on a read-only handle, so open the
  // temporary file for update before flushing it.
  const handle = await open(path, "r+");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Flush a directory entry after rename. Windows cannot flush a directory
 * handle and returns `EPERM`; that is treated as an unsupported platform
 * capability rather than a failed write.
 */
async function syncDirectory(path: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, "r");
    await handle.sync();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!code || !["EACCES", "EBADF", "EINVAL", "EISDIR", "ENOTSUP", "EPERM"].includes(code)) {
      throw error;
    }
  } finally {
    await handle?.close();
  }
}

/** Write one string through an exclusive temporary file and an atomic rename. */
async function writeDurableFile(file: string, data: string, durable: boolean): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${randomUUID().slice(0, 8)}`;
  try {
    await writeFile(tmp, data, { mode: 0o600 });
    if (durable) await syncFile(tmp);
    await rename(tmp, file);
    if (durable) await syncDirectory(dirname(file));
  } catch (error) {
    try {
      await rm(tmp, { force: true });
    } catch {
      // Best-effort cleanup; preserve the original write failure.
    }
    throw error;
  }
}

/** In-memory blobs for tests and previews. */
export class MemoryBlobStore implements BlobStore {
  private readonly entries = new Map<string, string>();

  async put(name: string, data: string): Promise<void> {
    this.entries.set(name, data);
  }

  async append(name: string, data: string): Promise<void> {
    this.entries.set(name, `${this.entries.get(name) ?? ""}${data}`);
  }

  async get(name: string): Promise<string | undefined> {
    return this.entries.get(name);
  }

  async delete(name: string): Promise<void> {
    this.entries.delete(name);
  }

  async list(prefix: string): Promise<string[]> {
    const head = `${prefix}/`;
    return [...this.entries.keys()].filter((name) => name.startsWith(head));
  }
}

/** Atomic files under `<data>/snapshots` and `<data>/journal`. */
export class FileBlobStore implements BlobStore {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  private pathFor(name: string): string {
    const parts = name.split("/");
    if (parts.some((part) => !part || part.includes("..") || part.includes("\\"))) {
      throw new Error(`unsafe blob name: ${name}`);
    }
    return join(this.root, ...parts);
  }

  async put(name: string, data: string, options: { durable?: boolean } = {}): Promise<void> {
    await writeDurableFile(this.pathFor(name), data, options.durable === true);
  }

  async append(name: string, data: string, options: { durable?: boolean } = {}): Promise<void> {
    const path = this.pathFor(name);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await appendFile(path, data, { mode: 0o600 });
    if (options.durable === true) await syncFile(path);
  }

  async get(name: string): Promise<string | undefined> {
    try {
      return await readFile(this.pathFor(name), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async delete(name: string): Promise<void> {
    await rm(this.pathFor(name), { force: true });
  }

  async list(prefix: string): Promise<string[]> {
    try {
      const names = await readdir(join(this.root, prefix));
      return names
        .filter((name) => !name.endsWith(".tmp") && !name.includes(".tmp-"))
        .map((name) => `${prefix}/${name}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Lenient counterpart of `createEntry` for documents written by older versions
 * or edited by hand. Unknown enum values are coerced instead of rejected so a
 * single bad field cannot make every read of the scope throw; the write path
 * stays strict.
 */
function sanitizeEntry(raw: unknown, fallbackKey: string): EnvEntry | undefined {
  if (!isRecord(raw)) return undefined;
  const key = isValidKey(raw.key) ? raw.key : isValidKey(fallbackKey) ? fallbackKey : undefined;
  if (!key) return undefined;
  let value: string;
  if (typeof raw.value === "string") value = raw.value;
  else if (raw.value === undefined || raw.value === null) value = "";
  else value = String(raw.value);
  if (!isValidValue(value)) return undefined;
  const kind = isEnvKind(raw.kind) ? raw.kind : "string";
  let strategy = isStrategy(raw.strategy) ? raw.strategy : "replace";
  if ((strategy === "prepend" || strategy === "append") && keyId(key) !== "PATH") {
    strategy = "replace";
  }
  const priority =
    typeof raw.priority === "number" && Number.isSafeInteger(raw.priority) ? raw.priority : 0;
  // Fast path for documents written by this plugin: every field already has
  // the canonical shape, so keep the object instead of allocating a copy for
  // every entry. Large states (thousands of variables) load on the first
  // screen; cloning all entries there costs tens of milliseconds.
  if (
    raw.key === key &&
    raw.value === value &&
    raw.kind === kind &&
    raw.strategy === strategy &&
    raw.priority === priority &&
    typeof raw.updatedAt === "string" &&
    (raw.updatedBy === undefined || typeof raw.updatedBy === "string")
  ) {
    return raw as unknown as EnvEntry;
  }
  const updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt : EPOCH;
  const updatedBy = typeof raw.updatedBy === "string" ? raw.updatedBy : undefined;
  return {
    key,
    value,
    kind,
    strategy,
    priority,
    updatedAt,
    ...(updatedBy === undefined ? {} : { updatedBy }),
  };
}

function sanitizeEntries(raw: unknown, fallback: EnvState["entries"]): EnvState["entries"] {
  const result: EnvState["entries"] = { ...fallback };
  if (!isRecord(raw)) return result;
  for (const [scopeId, bucket] of Object.entries(raw)) {
    if (!isRecord(bucket)) continue;
    const entries: Record<string, EnvEntry> = {};
    for (const [mapKey, value] of Object.entries(bucket)) {
      const entry = sanitizeEntry(value, mapKey);
      if (entry) entries[entry.key] = entry;
    }
    result[scopeId] = entries;
  }
  return result;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/** Nearest existing weaker root of one scope kind. */
function nearestParent(
  kind: ScopeNode["kind"],
  id: string,
  nodes: Record<string, ScopeNode>,
): string | undefined {
  for (let index = scopeRank(kind) - 1; index >= 0; index -= 1) {
    const candidate = SCOPE_ORDER[index];
    if (candidate && candidate !== id && nodes[candidate]) return candidate;
  }
  return undefined;
}

/** Build a scope node from its id when the document omitted the node. */
function defaultNode(id: string, nodes: Record<string, ScopeNode>): ScopeNode | undefined {
  let parsed: { kind: ScopeNode["kind"]; name?: string };
  try {
    parsed = parseScopeId(id);
  } catch {
    return undefined;
  }
  const parent = nearestParent(parsed.kind, id, nodes);
  return {
    id,
    kind: parsed.kind,
    label: parsed.name ?? parsed.kind,
    ...(parent === undefined ? {} : { parent }),
    readOnly: parsed.kind === "sys",
  };
}

function sanitizeNode(
  id: string,
  raw: unknown,
  fallback: ScopeNode | undefined,
  nodes: Record<string, ScopeNode>,
): ScopeNode | undefined {
  const base = fallback ?? defaultNode(id, nodes);
  if (!base) return undefined;
  if (!isRecord(raw)) return { ...base };
  const label = typeof raw.label === "string" && raw.label.length > 0 ? raw.label : base.label;
  const parent = typeof raw.parent === "string" && raw.parent !== id ? raw.parent : base.parent;
  const origin = typeof raw.origin === "string" ? raw.origin : base.origin;
  const globs = raw.globs === undefined ? base.globs : stringArray(raw.globs);
  const managed = raw.managed === undefined ? base.managed : stringArray(raw.managed);
  return {
    id,
    kind: base.kind,
    ...(label === undefined ? {} : { label }),
    ...(parent === undefined ? {} : { parent }),
    readOnly: base.kind === "sys" ? true : raw.readOnly === true,
    ...(origin === undefined ? {} : { origin }),
    ...(globs === undefined ? {} : { globs }),
    ...(managed === undefined ? {} : { managed }),
  };
}

function sanitizeLedger(raw: unknown, fallback: PathLedger): PathLedger {
  if (!isRecord(raw)) return fallback;
  const managed: Record<string, string> = {};
  if (isRecord(raw.managed)) {
    for (const [id, segment] of Object.entries(raw.managed)) {
      if (typeof segment === "string") managed[id] = segment;
    }
  }
  return { managed, order: stringArray(raw.order) };
}

function sanitizeSnapshot(raw: unknown): Snapshot | undefined {
  if (!isRecord(raw)) return undefined;
  if (typeof raw.ref !== "string" || typeof raw.scope !== "string") return undefined;
  if (typeof raw.createdAt !== "string") return undefined;
  const revision =
    typeof raw.revision === "number" && Number.isSafeInteger(raw.revision) ? raw.revision : 0;
  let entries: Record<string, EnvEntry> | undefined;
  if (isRecord(raw.entries)) {
    entries = {};
    for (const [key, value] of Object.entries(raw.entries)) {
      const entry = sanitizeEntry(value, key);
      if (entry) entries[entry.key] = entry;
    }
  }
  const reason =
    raw.reason === "apply" || raw.reason === "rollback" || raw.reason === "external"
      ? raw.reason
      : undefined;
  return {
    ref: raw.ref,
    scope: raw.scope,
    revision,
    createdAt: raw.createdAt,
    ...(typeof raw.digest === "string" ? { digest: raw.digest } : {}),
    ...(typeof raw.keyCount === "number" && Number.isSafeInteger(raw.keyCount)
      ? { keyCount: raw.keyCount }
      : {}),
    ...(entries === undefined ? {} : { entries }),
    ...(isRecord(raw.ledger)
      ? {
          ledger: sanitizeLedger(raw.ledger, { managed: {}, order: [] }),
        }
      : {}),
    ...(reason === undefined ? {} : { reason }),
  };
}

function sanitizeSegments(raw: unknown): Record<string, JournalSegment> {
  const result: Record<string, JournalSegment> = {};
  if (!isRecord(raw)) return result;
  for (const [id, value] of Object.entries(raw)) {
    if (!isRecord(value)) continue;
    if (typeof value.from !== "number" || typeof value.to !== "number") continue;
    result[id] = {
      id: typeof value.id === "string" ? value.id : id,
      from: value.from,
      to: value.to,
      ...(typeof value.count === "number" && Number.isSafeInteger(value.count)
        ? { count: value.count }
        : {}),
      ...(typeof value.file === "string" ? { file: value.file } : {}),
      ...(Array.isArray(value.records)
        ? {
            records: value.records.filter(
              (row): row is NonNullable<JournalSegment["records"]>[number] =>
                isRecord(row) && typeof row.seq === "number" && Number.isSafeInteger(row.seq),
            ),
          }
        : {}),
    };
  }
  return result;
}

/**
 * Keep only plans that still have the fields `prunePlans` and `apply` read.
 * A hand-edited or partially written plan must not crash the first load.
 */
function sanitizePlans(raw: unknown): EnvState["plans"] {
  const result: EnvState["plans"] = {};
  if (!isRecord(raw)) return result;
  for (const [id, plan] of Object.entries(raw)) {
    if (!isRecord(plan)) continue;
    if (
      typeof plan.id !== "string" ||
      typeof plan.scope !== "string" ||
      typeof plan.createdAt !== "string" ||
      typeof plan.expiresAt !== "string" ||
      !Array.isArray(plan.ops) ||
      !Array.isArray(plan.diff)
    ) {
      continue;
    }
    result[id] = {
      ...(plan as unknown as ChangePlan),
      id: plan.id,
      scope: plan.scope,
      baseRevision:
        typeof plan.baseRevision === "number" && Number.isSafeInteger(plan.baseRevision)
          ? plan.baseRevision
          : 0,
      createdAt: plan.createdAt,
      expiresAt: plan.expiresAt,
      ops: plan.ops as ChangePlan["ops"],
      diff: plan.diff as ChangePlan["diff"],
      actor: typeof plan.actor === "string" ? plan.actor : "unknown",
    };
  }
  return result;
}

/** Normalize a parsed state so older documents keep loading. */
export function normalizeState(raw: unknown): EnvState {
  const base = createState();
  if (!raw || typeof raw !== "object") return base;
  const input = raw as Partial<EnvState>;
  const scopes: Record<string, ScopeNode> = {};
  const inputScopes = isRecord(input.scopes) ? input.scopes : {};
  for (const id of Object.keys({ ...base.scopes, ...inputScopes })) {
    const sanitized = sanitizeNode(id, inputScopes[id], base.scopes[id], scopes);
    if (sanitized) scopes[id] = sanitized;
  }
  // Keep entries for scopes whose node was omitted (older documents wrote
  // entries before `ensureScope` grew the node) instead of losing them on the
  // first `ensureScope` call.
  const inputEntries = isRecord(input.entries) ? input.entries : {};
  for (const id of Object.keys(inputEntries)) {
    if (!scopes[id]) {
      const created = defaultNode(id, scopes);
      if (created) scopes[id] = created;
    }
  }
  // Repair dangling parent pointers so `scopeChain` never has to guess. A node
  // whose declared parent is gone falls back to its nearest weaker root.
  for (const node of Object.values(scopes)) {
    if (node.parent && !scopes[node.parent]) {
      const parent = nearestParent(node.kind, node.id, scopes);
      if (parent) node.parent = parent;
      else delete node.parent;
    }
    if (node.parent === node.id) delete node.parent;
  }
  if (scopes.sys) scopes.sys = { ...scopes.sys, readOnly: true };

  const entries = sanitizeEntries(inputEntries, base.entries);
  const revisions: Record<string, number> = { ...base.revisions };
  if (isRecord(input.revisions)) {
    for (const [id, revision] of Object.entries(input.revisions)) {
      revisions[id] =
        typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0
          ? revision
          : 0;
    }
  }
  const ledgers: Record<string, PathLedger> = { ...base.ledgers };
  if (isRecord(input.ledgers)) {
    for (const [id, ledger] of Object.entries(input.ledgers)) {
      ledgers[id] = sanitizeLedger(ledger, { managed: {}, order: [] });
    }
  }
  // Every node needs the three sibling maps: `count()` and `ensureScope()`
  // assume they exist for an already-registered scope.
  for (const id of Object.keys(scopes)) {
    entries[id] ??= {};
    revisions[id] ??= 0;
    ledgers[id] ??= { managed: {}, order: [] };
  }
  for (const id of Object.keys(entries)) {
    if (!scopes[id]) {
      // A bucket whose id is not a valid scope has no chain to live in.
      delete entries[id];
      continue;
    }
    revisions[id] ??= 0;
    ledgers[id] ??= { managed: {}, order: [] };
  }

  const snapshots: Record<string, Snapshot> = {};
  if (isRecord(input.snapshots)) {
    for (const [ref, snapshot] of Object.entries(input.snapshots)) {
      const sanitized = sanitizeSnapshot(snapshot);
      if (sanitized) snapshots[sanitized.ref || ref] = sanitized;
    }
  }
  const journal = Array.isArray(input.journal)
    ? (input.journal.filter(isRecord) as JournalRecord[])
    : [];
  const highestSeq = journal.reduce(
    (max, record) =>
      isRecord(record) && typeof record.seq === "number" && Number.isSafeInteger(record.seq)
        ? Math.max(max, record.seq)
        : max,
    0,
  );
  const seq =
    typeof input.seq === "number" && Number.isSafeInteger(input.seq) && input.seq >= highestSeq
      ? input.seq
      : highestSeq;

  return {
    version: 1,
    scopes,
    entries,
    revisions,
    ledgers,
    snapshots,
    plans: sanitizePlans(input.plans),
    journal,
    journalSegments: sanitizeSegments(input.journalSegments),
    seq,
    activeProject:
      input.activeProject &&
      typeof input.activeProject === "object" &&
      typeof input.activeProject.scope === "string" &&
      typeof input.activeProject.file === "string" &&
      typeof input.activeProject.cwd === "string" &&
      typeof input.activeProject.activatedAt === "string"
        ? {
            scope: input.activeProject.scope,
            file: input.activeProject.file,
            cwd: input.activeProject.cwd,
            activatedAt: input.activeProject.activatedAt,
          }
        : undefined,
  };
}

/** Default data directory. */
export function defaultDataDir(): string {
  const home = process.env.DSH_HOME?.trim();
  return join(home && home.length > 0 ? home : join(homedir(), ".dsh"), "env");
}

/** In-memory store used by tests and previews. */
export class MemoryStateStore implements StateStore {
  private state: EnvState;
  readonly blobs = new MemoryBlobStore();

  constructor(initial?: EnvState) {
    this.state = initial ?? createState();
  }

  async load(): Promise<EnvState> {
    return structuredClone(this.state);
  }

  async save(state: EnvState): Promise<void> {
    this.state = structuredClone(state);
  }
}

/** Single-document JSON store with atomic replace. */
export class FileStateStore implements StateStore {
  private readonly file: string;
  private readonly fsync: boolean;
  private writes: Promise<void> = Promise.resolve();
  readonly blobs: FileBlobStore;

  constructor(dataDir: string = defaultDataDir(), options: { fsync?: boolean } = {}) {
    this.file = join(dataDir, "state.json");
    this.fsync = options.fsync === true;
    this.blobs = new FileBlobStore(dataDir);
  }

  get path(): string {
    return this.file;
  }

  async load(): Promise<EnvState> {
    try {
      const text = await readFile(this.file, "utf8");
      return normalizeState(JSON.parse(text));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return createState();
      throw error;
    }
  }

  async save(state: EnvState): Promise<void> {
    // Serialize document writes. Two concurrent saves used to race their
    // renames, so an older snapshot could win after a newer one.
    const text = JSON.stringify(state, null, 2);
    const write = this.writes.then(() => writeDurableFile(this.file, text, this.fsync));
    this.writes = write.catch(() => undefined);
    await write;
  }
}

/** KV-backed store used when the host registers a storage backend. */
export class KvStateStore implements StateStore {
  private readonly unit: KvUnit;
  readonly blobs: BlobStore;

  constructor(unit: KvUnit, dataDir: string = defaultDataDir()) {
    this.unit = unit;
    this.blobs = new FileBlobStore(dataDir);
  }

  async load(): Promise<EnvState> {
    const snapshot = await this.unit.loadAll();
    const record = snapshot.tables.state?.main;
    return normalizeState(record);
  }

  async save(state: EnvState): Promise<void> {
    await this.unit.putRecord("state", "main", state);
  }

  async close(): Promise<void> {
    await this.unit.close();
  }
}

/** Open the JSON storage unit when the host exposes `ctx.storage`. */
export async function openKvStore(
  storage: {
    backend: {
      get(name: string): {
        kv?: {
          open(descriptor: {
            name: string;
            version: number;
            tables: string[];
            hasGlobal: boolean;
            layout?: "single" | "per-record";
          }): Promise<KvUnit>;
        };
      };
    };
  },
  backendName = "json",
  dataDir: string = defaultDataDir(),
): Promise<KvStateStore | undefined> {
  try {
    const backend = storage.backend.get(backendName);
    if (!backend.kv) return undefined;
    const unit = await backend.kv.open({
      name: "env_state",
      version: 1,
      tables: ["state"],
      hasGlobal: false,
      layout: "single",
    });
    return new KvStateStore(unit, dataDir);
  } catch {
    return undefined;
  }
}
