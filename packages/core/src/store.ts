import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import type { KvUnit } from "@deepseek-ai/dsh-storage";
import { createState } from "./scopes.js";
import type { EnvState } from "./types.js";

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
  put(name: string, data: string): Promise<void>;
  get(name: string): Promise<string | undefined>;
  delete(name: string): Promise<void>;
  /** One-level listing under a prefix such as `snapshots` or `journal`. */
  list(prefix: string): Promise<string[]>;
}

/** In-memory blobs for tests and previews. */
export class MemoryBlobStore implements BlobStore {
  private readonly entries = new Map<string, string>();

  async put(name: string, data: string): Promise<void> {
    this.entries.set(name, data);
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

  async put(name: string, data: string): Promise<void> {
    const file = this.pathFor(name);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp-${randomUUID().slice(0, 8)}`;
    await writeFile(tmp, data, { mode: 0o600 });
    await rename(tmp, file);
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

/** Normalize a parsed state so older documents keep loading. */
export function normalizeState(raw: unknown): EnvState {
  const base = createState();
  if (!raw || typeof raw !== "object") return base;
  const input = raw as Partial<EnvState>;
  const scopes = { ...base.scopes };
  if (input.scopes && typeof input.scopes === "object") {
    for (const [id, node] of Object.entries(input.scopes)) {
      const fallback = base.scopes[id];
      scopes[id] = fallback
        ? { ...fallback, ...node, parent: node.parent ?? fallback.parent }
        : node;
    }
  }
  if (scopes.sys) scopes.sys = { ...scopes.sys, readOnly: true };
  return {
    version: 1,
    scopes,
    entries:
      input.entries && typeof input.entries === "object"
        ? { ...base.entries, ...input.entries }
        : base.entries,
    revisions:
      input.revisions && typeof input.revisions === "object"
        ? { ...base.revisions, ...input.revisions }
        : base.revisions,
    ledgers:
      input.ledgers && typeof input.ledgers === "object"
        ? { ...base.ledgers, ...input.ledgers }
        : base.ledgers,
    snapshots: input.snapshots ?? {},
    plans: input.plans ?? {},
    journal: Array.isArray(input.journal) ? input.journal : [],
    journalSegments:
      input.journalSegments && typeof input.journalSegments === "object"
        ? input.journalSegments
        : {},
    seq: typeof input.seq === "number" ? input.seq : 0,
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
  readonly blobs: FileBlobStore;

  constructor(dataDir: string = defaultDataDir()) {
    this.file = join(dataDir, "state.json");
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
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp-${randomUUID().slice(0, 8)}`;
    await writeFile(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    await rename(tmp, this.file);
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
