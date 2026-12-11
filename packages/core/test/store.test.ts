import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createState } from "../src/scopes.js";
import {
  FileBlobStore,
  FileStateStore,
  KvStateStore,
  MemoryBlobStore,
  MemoryStateStore,
  normalizeState,
  openKvStore,
} from "../src/store.js";
import type { EnvState } from "../src/types.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("FileStateStore", () => {
  it("returns a fresh state when no document exists and persists atomically", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-store-"));
    temporary.push(dir);
    const store = new FileStateStore(dir);
    expect(store.path).toBe(join(dir, "state.json"));
    const state = createState();
    state.seq = 42;
    expect((await store.load()).seq).toBe(0);
    await store.save(state);
    expect((await store.load()).seq).toBe(42);
    expect(JSON.parse(await readFile(store.path, "utf8"))).toMatchObject({ seq: 42 });
  });

  it("rejects corrupt JSON instead of silently resetting", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-store-"));
    temporary.push(dir);
    await writeFile(join(dir, "state.json"), "{not-json");
    await expect(new FileStateStore(dir).load()).rejects.toBeInstanceOf(SyntaxError);
  });

  it("serializes concurrent saves and can flush the document", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-store-"));
    temporary.push(dir);
    const store = new FileStateStore(dir, { fsync: true });
    const states = Array.from({ length: 8 }, (_, index) => {
      const state = createState();
      state.seq = index + 1;
      return state;
    });
    await Promise.all(states.map((state) => store.save(state)));
    expect((await store.load()).seq).toBe(8);
  });

  it("keeps the write queue usable after a failed replace", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-store-"));
    temporary.push(dir);
    await mkdir(join(dir, "state.json"));
    const store = new FileStateStore(dir);
    const state = createState();
    state.seq = 3;
    await expect(store.save(state)).rejects.toBeTruthy();
    await rm(join(dir, "state.json"), { recursive: true, force: true });
    await store.save(state);
    expect((await store.load()).seq).toBe(3);
  });

  it("normalizes older documents including the sys guard and defaults", () => {
    const state = normalizeState({
      version: 1,
      scopes: { sys: { id: "sys", kind: "sys" }, custom: { id: "custom" } },
      entries: { project: { FOO: { key: "FOO", value: "1" } } },
      revisions: { project: 3 },
      seq: 2,
    });
    expect(state.scopes.sys?.readOnly).toBe(true);
    expect(state.entries.project?.FOO?.value).toBe("1");
    expect(state.revisions.project).toBe(3);
    expect(state.seq).toBe(2);
    expect(normalizeState(null)).toMatchObject({ version: 1, seq: 0 });
  });

  it("keeps MemoryStateStore snapshots isolated from callers", async () => {
    const store = new MemoryStateStore();
    const state = await store.load();
    state.seq = 9;
    expect((await store.load()).seq).toBe(0);
    await store.save(state);
    state.seq = 10;
    expect((await store.load()).seq).toBe(9);
  });
});

describe("KV-backed store", () => {
  it("loads and saves through the storage unit and closes it", async () => {
    const state: EnvState = createState();
    state.seq = 7;
    const unit = {
      loadAll: vi.fn(async () => ({ tables: { state: { main: state } } })),
      putRecord: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
    };
    const store = new KvStateStore(unit as never);
    expect((await store.load()).seq).toBe(7);
    await store.save(state);
    expect(unit.putRecord).toHaveBeenCalledWith("state", "main", state);
    await store.close();
    expect(unit.close).toHaveBeenCalled();
    expect(
      (await new KvStateStore({ ...unit, loadAll: async () => ({ tables: {} }) } as never).load())
        .seq,
    ).toBe(0);
  });

  it("opens the json backend and degrades when unavailable", async () => {
    const unit = { loadAll: async () => ({ tables: {} }), putRecord: async () => undefined };
    const open = vi.fn(async () => unit);
    const storage = { backend: { get: vi.fn(() => ({ kv: { open } })) } };
    const store = await openKvStore(storage as never);
    expect(store).toBeInstanceOf(KvStateStore);
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ name: "env_state", tables: ["state"], layout: "single" }),
    );
    expect(await openKvStore({ backend: { get: () => ({}) } } as never)).toBeUndefined();
    expect(
      await openKvStore({
        backend: {
          get: () => ({
            kv: {
              open: async () => {
                throw new Error("no backend");
              },
            },
          }),
        },
      } as never),
    ).toBeUndefined();
  });
});

describe("blob stores", () => {
  it("stores, lists and deletes memory blobs by prefix", async () => {
    const store = new MemoryBlobStore();
    await store.put("snapshots/a.json", "{}");
    await store.put("journal/1.ndjson", "x");
    expect(await store.get("snapshots/a.json")).toBe("{}");
    expect(await store.list("snapshots")).toEqual(["snapshots/a.json"]);
    await store.delete("snapshots/a.json");
    expect(await store.get("snapshots/a.json")).toBeUndefined();
  });

  it("round-trips files, hides missing names and rejects traversal", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-blob-"));
    temporary.push(dir);
    const store = new FileBlobStore(dir);
    await store.put("snapshots/abc.json", "payload", { durable: true });
    expect(await store.get("snapshots/abc.json")).toBe("payload");
    expect(await store.list("snapshots")).toEqual(["snapshots/abc.json"]);
    expect(await store.get("snapshots/missing.json")).toBeUndefined();
    expect(await store.list("missing")).toEqual([]);
    await store.delete("snapshots/abc.json");
    expect(await store.get("snapshots/abc.json")).toBeUndefined();
    await expect(store.put("../escape.json", "x")).rejects.toThrow("unsafe blob name");
  });

  it("surfaces non-missing read and list failures", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-blob-"));
    temporary.push(dir);
    await mkdir(join(dir, "snapshots", "blocked.json"), { recursive: true });
    await writeFile(join(dir, "journal"), "not a directory");
    const store = new FileBlobStore(dir);
    await expect(store.get("snapshots/blocked.json")).rejects.toBeTruthy();
    await expect(store.list("journal")).rejects.toBeTruthy();
  });
});
