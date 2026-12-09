import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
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

  constructor(dataDir: string = defaultDataDir()) {
    this.file = join(dataDir, "state.json");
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

  constructor(unit: KvUnit) {
    this.unit = unit;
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
    return new KvStateStore(unit);
  } catch {
    return undefined;
  }
}
