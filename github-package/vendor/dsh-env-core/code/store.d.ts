import type { KvUnit } from "@deepseek-ai/dsh-storage";
import type { EnvState } from "./types.js";
/** Persistence contract used by the engine. */
export interface StateStore {
    load(): Promise<EnvState>;
    save(state: EnvState): Promise<void>;
    close?(): Promise<void>;
}
/** Normalize a parsed state so older documents keep loading. */
export declare function normalizeState(raw: unknown): EnvState;
/** Default data directory. */
export declare function defaultDataDir(): string;
/** In-memory store used by tests and previews. */
export declare class MemoryStateStore implements StateStore {
    private state;
    constructor(initial?: EnvState);
    load(): Promise<EnvState>;
    save(state: EnvState): Promise<void>;
}
/** Single-document JSON store with atomic replace. */
export declare class FileStateStore implements StateStore {
    private readonly file;
    constructor(dataDir?: string);
    get path(): string;
    load(): Promise<EnvState>;
    save(state: EnvState): Promise<void>;
}
/** KV-backed store used when the host registers a storage backend. */
export declare class KvStateStore implements StateStore {
    private readonly unit;
    constructor(unit: KvUnit);
    load(): Promise<EnvState>;
    save(state: EnvState): Promise<void>;
    close(): Promise<void>;
}
/** Open the JSON storage unit when the host exposes `ctx.storage`. */
export declare function openKvStore(storage: {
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
}, backendName?: string): Promise<KvStateStore | undefined>;
