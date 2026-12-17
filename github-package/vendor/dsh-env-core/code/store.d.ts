import type { KvUnit } from "@deepseek-ai/dsh-storage";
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
    /**
     * Write one blob. `durable` asks the backend to flush the file and its
     * directory before resolving; backends without a disk journal may ignore it.
     */
    put(name: string, data: string, options?: {
        durable?: boolean;
    }): Promise<void>;
    /**
     * Append one record without rewriting earlier bytes. Used by the independent
     * audit archive, whose contract is append-only and survives journal pruning.
     * Backends that cannot append may omit this method; callers degrade safely.
     */
    append?(name: string, data: string, options?: {
        durable?: boolean;
    }): Promise<void>;
    get(name: string): Promise<string | undefined>;
    delete(name: string): Promise<void>;
    /** One-level listing under a prefix such as `snapshots` or `journal`. */
    list(prefix: string): Promise<string[]>;
}
/** In-memory blobs for tests and previews. */
export declare class MemoryBlobStore implements BlobStore {
    private readonly entries;
    put(name: string, data: string): Promise<void>;
    append(name: string, data: string): Promise<void>;
    get(name: string): Promise<string | undefined>;
    delete(name: string): Promise<void>;
    list(prefix: string): Promise<string[]>;
}
/** Atomic files under `<data>/snapshots` and `<data>/journal`. */
export declare class FileBlobStore implements BlobStore {
    private readonly root;
    constructor(root: string);
    private pathFor;
    put(name: string, data: string, options?: {
        durable?: boolean;
    }): Promise<void>;
    append(name: string, data: string, options?: {
        durable?: boolean;
    }): Promise<void>;
    get(name: string): Promise<string | undefined>;
    delete(name: string): Promise<void>;
    list(prefix: string): Promise<string[]>;
}
/** Normalize a parsed state so older documents keep loading. */
export declare function normalizeState(raw: unknown): EnvState;
/** Default data directory. */
export declare function defaultDataDir(): string;
/** In-memory store used by tests and previews. */
export declare class MemoryStateStore implements StateStore {
    private state;
    readonly blobs: MemoryBlobStore;
    constructor(initial?: EnvState);
    load(): Promise<EnvState>;
    save(state: EnvState): Promise<void>;
}
/** Single-document JSON store with atomic replace. */
export declare class FileStateStore implements StateStore {
    private readonly file;
    private readonly fsync;
    private writes;
    readonly blobs: FileBlobStore;
    constructor(dataDir?: string, options?: {
        fsync?: boolean;
    });
    get path(): string;
    load(): Promise<EnvState>;
    save(state: EnvState): Promise<void>;
}
/** KV-backed store used when the host registers a storage backend. */
export declare class KvStateStore implements StateStore {
    private readonly unit;
    readonly blobs: BlobStore;
    constructor(unit: KvUnit, dataDir?: string);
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
}, backendName?: string, dataDir?: string): Promise<KvStateStore | undefined>;
