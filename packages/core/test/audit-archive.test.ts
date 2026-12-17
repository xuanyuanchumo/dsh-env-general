import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  EnvService,
  FileStateStore,
  MemoryStateStore,
  type BlobStore,
  type Config,
} from "../src/index.js";

const config: Config = {
  storageBackend: "json",
  defaultProjectFile: ".dshenv.toml",
  planTtlMs: 600_000,
  maxSnapshots: 5,
  journalLimit: 2,
};

async function temp(): Promise<string> {
  return mkdtemp(join(tmpdir(), "dsh-env-audit-"));
}

async function seed(core: EnvService, key = "API_TOKEN", value = "s3cret-value"): Promise<void> {
  await core.apply((await core.planSet("user", key, value, { kind: "secret" })).id);
}

/** Poll a condition driven by the archive retry timer (always resolves quickly). */
async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("independent audit archive", () => {
  it("appends every committed record to a monthly file that outlives journal pruning", async () => {
    const dataDir = await temp();
    const core = new EnvService(
      new Context(),
      { ...config, auditArchive: true },
      {
        store: new FileStateStore(dataDir),
      },
    );
    try {
      await seed(core);
      await core.recordReveal("user", ["API_TOKEN"], "tool:env_get");
      await seed(core, "SECOND", "two");

      // journalLimit is 2: the live window no longer contains the first apply.
      const live = await core.journal({ limit: 2 });
      expect(live.total).toBe(3);
      expect(live.records).toHaveLength(2);

      const month = new Date().toISOString().slice(0, 7);
      const text = await readFile(join(dataDir, "audit", `${month}.ndjson`), "utf8");
      const rows = text
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { op: string; seq: number; keys?: string[] });
      expect(rows.map((row) => row.op)).toEqual(["apply", "reveal", "apply"]);
      expect(rows.map((row) => row.seq)).toEqual([1, 2, 3]);
      expect(text).not.toContain("s3cret-value");
      expect(rows[1]?.keys).toEqual(["API_TOKEN"]);
    } finally {
      await core.dispose();
    }
  });

  it("backfills the existing live window once when the archive is first enabled", async () => {
    const dataDir = await temp();
    const off = new EnvService(
      new Context(),
      { ...config, auditArchive: false },
      {
        store: new FileStateStore(dataDir),
      },
    );
    await seed(off);
    await seed(off, "SECOND", "two");
    await off.dispose();

    const on = new EnvService(
      new Context(),
      { ...config, auditArchive: true },
      {
        store: new FileStateStore(dataDir),
      },
    );
    try {
      await on.apply((await on.planSet("user", "THIRD", "three")).id);
      const month = new Date().toISOString().slice(0, 7);
      const text = await readFile(join(dataDir, "audit", `${month}.ndjson`), "utf8");
      const rows = text
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { seq: number });
      expect(rows.map((row) => row.seq)).toEqual([1, 2, 3]);
    } finally {
      await on.dispose();
    }
  });

  it("does not archive when the setting is off", async () => {
    const dataDir = await temp();
    const core = new EnvService(
      new Context(),
      { ...config, auditArchive: false },
      {
        store: new FileStateStore(dataDir),
      },
    );
    try {
      await seed(core);
      const month = new Date().toISOString().slice(0, 7);
      await expect(
        readFile(join(dataDir, "audit", `${month}.ndjson`), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await core.dispose();
    }
  });

  it("keeps the commit successful and exposes a bounded diagnostic when append fails", async () => {
    const store = new MemoryStateStore();
    const blobs: BlobStore = {
      put: async () => {},
      append: async () => {
        throw new Error("EPERM: archive locked");
      },
      get: async () => undefined,
      delete: async () => {},
      list: async () => [],
    };
    store.blobs = blobs;
    const core = new EnvService(new Context(), { ...config, auditArchive: true }, { store });
    try {
      await seed(core);
      expect(core.auditArchiveErrors()).toHaveLength(1);
      expect(core.auditArchiveErrors()[0]).toContain("EPERM: archive locked");
      const live = await core.journal({ limit: 10 });
      expect(live.total).toBe(1);
      expect(live.archive).toMatchObject({
        enabled: true,
        errors: [expect.stringContaining("EPERM: archive locked")],
      });
    } finally {
      await core.dispose();
    }
  });

  it("retries a failed append automatically and confirms the pending record", async () => {
    const store = new MemoryStateStore();
    const appended: string[] = [];
    let failures = 1;
    store.blobs = {
      put: async () => {},
      append: async (_name, data) => {
        if (failures > 0) {
          failures -= 1;
          throw new Error("EIO: transient archive failure");
        }
        appended.push(data);
      },
      get: async () => undefined,
      delete: async () => {},
      list: async () => [],
    };
    const core = new EnvService(
      new Context(),
      { ...config, auditArchive: true },
      { store, auditRetryMs: 10 },
    );
    try {
      await seed(core);
      await waitFor(() => appended.length > 0);
      const rows = appended
        .flatMap((chunk) => chunk.trim().split("\n"))
        .map((line) => JSON.parse(line) as { seq: number });
      expect(rows.map((row) => row.seq)).toEqual([1]);
      expect(core.auditArchiveErrors()).toHaveLength(1);
    } finally {
      await core.dispose();
    }
  });

  it("stops at the first failed month so later records never overtake", async () => {
    const store = new MemoryStateStore();
    const calls: Array<{ name: string; status: "fail" | "ok" }> = [];
    let failNext = true;
    store.blobs = {
      put: async () => {},
      append: async (name) => {
        if (failNext) {
          failNext = false;
          calls.push({ name, status: "fail" });
          throw new Error("EIO: first month locked");
        }
        calls.push({ name, status: "ok" });
      },
      get: async () => undefined,
      delete: async () => {},
      list: async () => [],
    };
    let clock = new Date("2026-11-30T23:59:30.000Z");
    const core = new EnvService(
      new Context(),
      { ...config, auditArchive: true },
      { store, now: () => clock, auditRetryMs: 60_000 },
    );
    try {
      await seed(core, "FIRST", "one");
      expect(calls).toEqual([{ name: "audit/2026-11.ndjson", status: "fail" }]);
      clock = new Date("2026-12-01T00:00:30.000Z");
      // The next persist flushes the retained pending record first; the first
      // month succeeds now, so the later month may be written afterwards.
      await seed(core, "SECOND", "two");
      expect(calls).toEqual([
        { name: "audit/2026-11.ndjson", status: "fail" },
        { name: "audit/2026-11.ndjson", status: "ok" },
        { name: "audit/2026-12.ndjson", status: "ok" },
      ]);
    } finally {
      await core.dispose();
    }
  });

  it("waits for the startup watermark scan to recover before archiving", async () => {
    const store = new MemoryStateStore();
    const appended: string[] = [];
    let listFailures = 1;
    store.blobs = {
      put: async () => {},
      append: async (_name, data) => {
        appended.push(data);
      },
      get: async () => undefined,
      delete: async () => {},
      list: async () => {
        if (listFailures > 0) {
          listFailures -= 1;
          throw new Error("EIO: archive list failed");
        }
        return [];
      },
    };
    const core = new EnvService(
      new Context(),
      { ...config, auditArchive: true },
      { store, auditRetryMs: 10 },
    );
    try {
      await seed(core);
      // The commit succeeds even while the watermark is unverified; nothing is
      // appended against the stale cursor.
      expect(appended).toHaveLength(0);
      await waitFor(() => appended.length > 0);
      const rows = appended
        .flatMap((chunk) => chunk.trim().split("\n"))
        .map((line) => JSON.parse(line) as { seq: number });
      expect(rows.map((row) => row.seq)).toEqual([1]);
      expect(core.auditArchiveErrors()[0]).toContain("archive list failed");
    } finally {
      await core.dispose();
    }
  });

  it("does not archive a record whose state save failed and retries it on success", async () => {
    const store = new MemoryStateStore();
    const appended: string[] = [];
    store.blobs = {
      put: async () => {},
      append: async (_name, data) => {
        appended.push(data);
      },
      get: async () => undefined,
      delete: async () => {},
      list: async () => [],
    };
    const save = store.save.bind(store);
    let fail = true;
    store.save = async (state) => {
      if (fail) throw new Error("disk full");
      return save(state);
    };
    const core = new EnvService(new Context(), { ...config, auditArchive: true }, { store });
    try {
      await expect(seed(core)).rejects.toThrow("disk full");
      expect(appended).toHaveLength(0);
      fail = false;
      await seed(core);
      expect(appended.length).toBeGreaterThanOrEqual(1);
      const rows = appended.flatMap((chunk) =>
        chunk
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { op: string; seq: number }),
      );
      expect(rows.at(-1)).toMatchObject({ op: "apply", seq: 1 });
    } finally {
      await core.dispose();
    }
  });
});
