import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";

import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  listOsSnapshots,
  loadOrCreateSnapshotKey,
  migrateLegacySnapshots,
  parseOsSnapshot,
  pruneOsSnapshots,
  readLatestOsSnapshot,
  readOsSnapshot,
  snapshotDir,
  snapshotFileName,
  snapshotKeyPath,
  writeOsSnapshot,
  type OsSnapshotRecord,
} from "../src/index.js";
import { cleanupRedundancy, tempDir } from "./redundancy-support.js";

afterEach(cleanupRedundancy);
describe("R1 durable OS snapshots", () => {
  it("writes a private, versioned snapshot and increments revisions", async () => {
    const dataDir = await tempDir("dsh-env-snap-");
    const first = await writeOsSnapshot(dataDir, {
      scope: "user",
      platform: "win32",
      before: { Path: "C:\\Windows\\system32", OLD: "1" },
      changes: { set: ["Path"], unset: ["OLD"] },
    });
    expect(first).toMatchObject({
      version: 2,
      scope: "user",
      platform: "win32",
      revision: 1,
      pid: process.pid,
      reason: "write",
      changes: { set: ["Path"], unset: ["OLD"] },
    });
    expect(first.before).toEqual({ OLD: "1", Path: "C:\\Windows\\system32" });
    expect(first.redacted).toEqual([]);

    const file = join(snapshotDir(dataDir), snapshotFileName("user", 1));
    expect(existsSync(file)).toBe(true);
    if (process.platform !== "win32") {
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect((await stat(snapshotDir(dataDir))).mode & 0o777).toBe(0o700);
    }

    const second = await writeOsSnapshot(dataDir, {
      scope: "user",
      platform: "win32",
      before: { Path: "C:\\Windows" },
      changes: { set: ["Path"], unset: [] },
      reason: "sync",
    });
    expect(second.revision).toBe(2);
    expect(second.reason).toBe("sync");
  });

  it("redacts credential-like values to stable sha256 digests", async () => {
    const dataDir = await tempDir("dsh-env-snap-secret-");
    const record = await writeOsSnapshot(dataDir, {
      scope: "user",
      platform: "linux",
      before: { PATH: "/usr/bin", API_TOKEN: "tok-123", DB_PASSWORD: "hunter2", HOME: "/home" },
      changes: { set: ["PATH"], unset: [] },
    });
    expect(record.before.API_TOKEN).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(record.before.API_TOKEN).not.toContain("tok-123");
    expect(record.before.DB_PASSWORD).not.toContain("hunter2");
    expect(record.before.API_TOKEN).toBe(record.before.API_TOKEN);
    expect(record.before.HOME).toBe("/home");
    expect(record.redacted).toEqual(["API_TOKEN", "DB_PASSWORD"]);
    const text = await readFile(join(snapshotDir(dataDir), snapshotFileName("user", 1)), "utf8");
    expect(text).not.toContain("tok-123");
    expect(text).not.toContain("hunter2");
  });

  it("prunes old revisions to the keep limit and clamps keep to at least one", async () => {
    const dataDir = await tempDir("dsh-env-snap-keep-");
    const input = {
      scope: "user" as const,
      platform: "linux" as const,
      before: { PATH: "/usr/bin" },
      changes: { set: ["PATH"], unset: [] },
    };
    for (let index = 0; index < 3; index += 1) {
      await writeOsSnapshot(dataDir, input, { keep: 2 });
    }
    expect((await listOsSnapshots(dataDir, "user")).map((row) => row.revision)).toEqual([3, 2]);
    expect(await readOsSnapshot(dataDir, "user", 1)).toBeUndefined();
    expect(await pruneOsSnapshots(dataDir, "user", 0)).toBe(1);
    expect((await listOsSnapshots(dataDir, "user")).map((row) => row.revision)).toEqual([3]);
  });

  it("lists values-free metadata per scope, newest first, and ignores malformed files", async () => {
    const dataDir = await tempDir("dsh-env-snap-list-");
    await writeOsSnapshot(dataDir, {
      scope: "user",
      platform: "win32",
      before: { Path: "C:\\Secret\\bin" },
      changes: { set: ["Path"], unset: [] },
    });
    await writeOsSnapshot(dataDir, {
      scope: "sys",
      platform: "win32",
      before: { Path: "C:\\Windows" },
      changes: { set: ["Path"], unset: [] },
    });
    await writeFile(join(snapshotDir(dataDir), snapshotFileName("user", 9)), "{not json", "utf8");

    const all = await listOsSnapshots(dataDir);
    expect(all.map((row) => `${row.scope}:${row.revision}`)).toEqual(["user:1", "sys:1"]);
    expect(all[0]).toMatchObject({ keys: 1, redacted: 0, reason: "write" });
    expect(JSON.stringify(all)).not.toContain("Secret");
    expect(await readOsSnapshot(dataDir, "user", 9)).toBeUndefined();
    expect(await readLatestOsSnapshot(dataDir, "user")).toMatchObject({ revision: 1 });
    expect(parseOsSnapshot("{}")).toBeUndefined();
    expect(parseOsSnapshot("[]")).toBeUndefined();
  });

  it("returns undefined when no snapshot exists and rejects an unknown scope", async () => {
    const dataDir = await tempDir("dsh-env-snap-empty-");
    expect(await readLatestOsSnapshot(dataDir, "user")).toBeUndefined();
    expect(await listOsSnapshots(dataDir)).toEqual([]);
    expect(await readOsSnapshot(dataDir, "user", 0)).toBeUndefined();
    await expect(
      writeOsSnapshot(dataDir, {
        scope: "bogus" as never,
        platform: "linux",
        before: {},
        changes: { set: [], unset: [] },
      }),
    ).rejects.toThrow(/unsupported snapshot scope/);
  });

  it("propagates a non-ENOENT snapshot directory read error", async () => {
    const dataDir = await tempDir("dsh-env-snap-file-");
    await writeFile(join(dataDir, "os-snapshots"), "not a directory");
    await expect(listOsSnapshots(dataDir, "user")).rejects.toThrow();
  });
});
describe("R8 encrypted, authenticated and atomic snapshots", () => {
  it("seals values with AES-256-GCM + AAD and keeps legacy plaintext records readable", async () => {
    const dataDir = await tempDir("dsh-env-snap-enc-");
    const record = await writeOsSnapshot(dataDir, {
      scope: "user",
      platform: "win32",
      before: { Path: "C:\\Secret\\bin", SECRET_TOKEN: "tok-1" },
      changes: { set: ["Path"], unset: [] },
    });
    const dir = snapshotDir(dataDir);
    const file = join(dir, snapshotFileName("user", 1));
    const text = await readFile(file, "utf8");
    expect(text).not.toContain("Secret");
    expect(text).not.toContain("tok-1");
    const envelope = JSON.parse(text) as {
      version: number;
      cipher: { alg: string; iv: string; tag: string; data: string };
    };
    expect(envelope.version).toBe(2);
    expect(envelope.cipher.alg).toBe("aes-256-gcm");
    expect(existsSync(snapshotKeyPath(dataDir))).toBe(true);
    if (process.platform !== "win32") {
      expect((await stat(snapshotKeyPath(dataDir))).mode & 0o777).toBe(0o600);
    }
    const key = await loadOrCreateSnapshotKey(dataDir);
    expect(key.length).toBe(32);
    expect(await loadOrCreateSnapshotKey(dataDir)).toEqual(key);
    expect(parseOsSnapshot(text)).toBeUndefined();
    expect(parseOsSnapshot(text, key)).toMatchObject({
      version: 2,
      revision: 1,
      before: record.before,
    });

    // AAD binds metadata: editing the revision must fail authentication.
    const tamperedMeta = JSON.parse(text) as Record<string, unknown>;
    tamperedMeta.revision = 2;
    expect(parseOsSnapshot(JSON.stringify(tamperedMeta), key)).toBeUndefined();

    // A flipped ciphertext byte must fail authentication in read and list.
    const tamperedData = JSON.parse(text) as typeof envelope;
    const bytes = Buffer.from(tamperedData.cipher.data, "base64");
    bytes[0] = bytes[0]! ^ 0xff;
    tamperedData.cipher.data = bytes.toString("base64");
    await writeFile(file, JSON.stringify(tamperedData));
    expect(await readOsSnapshot(dataDir, "user", 1)).toBeUndefined();
    expect(await listOsSnapshots(dataDir, "user")).toEqual([]);
    expect(await readLatestOsSnapshot(dataDir, "user")).toBeUndefined();
  });

  it("keeps legacy plaintext v1 snapshots readable without a key", async () => {
    const dataDir = await tempDir("dsh-env-snap-legacy-");
    const dir = snapshotDir(dataDir);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const legacy = {
      version: 1,
      scope: "user",
      platform: "linux",
      revision: 1,
      createdAt: new Date().toISOString(),
      pid: 1,
      reason: "write",
      before: { PATH: "/usr/bin" },
      redacted: [],
      changes: { set: ["PATH"], unset: [] },
    };
    await writeFile(join(dir, snapshotFileName("user", 1)), JSON.stringify(legacy));
    expect(await readOsSnapshot(dataDir, "user", 1)).toMatchObject({
      version: 1,
      before: { PATH: "/usr/bin" },
    });
    expect((await listOsSnapshots(dataDir, "user"))[0]).toMatchObject({ revision: 1, keys: 1 });
    expect(parseOsSnapshot(JSON.stringify(legacy))).toMatchObject({ version: 1 });
    // Invalid legacy shapes are still rejected.
    expect(
      parseOsSnapshot(JSON.stringify({ ...legacy, version: 1, changes: null })),
    ).toBeUndefined();
    expect(parseOsSnapshot(JSON.stringify({ ...legacy, version: 1, before: [] }))).toBeUndefined();
    expect(
      parseOsSnapshot(JSON.stringify({ ...legacy, version: 1, before: { PATH: 1 } })),
    ).toBeUndefined();
  });

  it("refuses to mint a new key while encrypted snapshots exist", async () => {
    const dataDir = await tempDir("dsh-env-snap-keyless-");
    await writeOsSnapshot(dataDir, {
      scope: "user",
      platform: "linux",
      before: { PATH: "/usr/bin" },
      changes: { set: ["PATH"], unset: [] },
    });
    const keyFile = snapshotKeyPath(dataDir);
    const kept = await readFile(keyFile, "utf8");
    await rm(keyFile);
    expect(await readOsSnapshot(dataDir, "user", 1)).toBeUndefined();
    expect(await listOsSnapshots(dataDir)).toEqual([]);
    await expect(
      writeOsSnapshot(dataDir, {
        scope: "user",
        platform: "linux",
        before: { PATH: "/usr/bin" },
        changes: { set: ["PATH"], unset: [] },
      }),
    ).rejects.toThrow(/refusing to create a new key/);
    await writeFile(keyFile, kept);
    expect((await readOsSnapshot(dataDir, "user", 1))?.revision).toBe(1);
    await rm(join(snapshotDir(dataDir), snapshotFileName("user", 1)));
    const next = await writeOsSnapshot(dataDir, {
      scope: "user",
      platform: "linux",
      before: { PATH: "/usr/bin" },
      changes: { set: [], unset: [] },
    });
    expect(next.revision).toBe(1);
  });

  it("fails loudly on a corrupt key and cleans up publish temp files", async () => {
    const dataDir = await tempDir("dsh-env-snap-corrupt-");
    await loadOrCreateSnapshotKey(dataDir);
    await writeFile(snapshotKeyPath(dataDir), "not-json");
    await expect(
      writeOsSnapshot(dataDir, {
        scope: "user",
        platform: "linux",
        before: { PATH: "/usr/bin" },
        changes: { set: [], unset: [] },
      }),
    ).rejects.toThrow(/snapshot key file is corrupt/);
    expect(await readOsSnapshot(dataDir, "user", 1)).toBeUndefined();
    await writeFile(snapshotKeyPath(dataDir), JSON.stringify({ version: 1, key: "AAAA" }));
    await expect(loadOrCreateSnapshotKey(dataDir)).rejects.toThrow(/snapshot key file is corrupt/);
    await writeFile(snapshotKeyPath(dataDir), JSON.stringify({ version: 9, key: "AAAA" }));
    await expect(loadOrCreateSnapshotKey(dataDir)).rejects.toThrow(/snapshot key file is corrupt/);

    const clean = await tempDir("dsh-env-snap-atomic-");
    const input = {
      scope: "user" as const,
      platform: "linux" as const,
      before: { PATH: "/usr/bin" },
      changes: { set: ["PATH"], unset: [] },
    };
    await writeOsSnapshot(clean, input);
    await writeOsSnapshot(clean, input);
    const names = await (await import("node:fs/promises")).readdir(snapshotDir(clean));
    expect(names.filter((name) => name.includes(".tmp"))).toEqual([]);
    expect(names.sort()).toEqual(["snapshot.key", "user-000001.json", "user-000002.json"]);
  });

  it("ignores unrecognized or structurally invalid v2 envelopes", async () => {
    const dataDir = await tempDir("dsh-env-snap-bad-");
    const dir = snapshotDir(dataDir);
    await mkdir(dir, { recursive: true });
    const base = {
      version: 2,
      scope: "user",
      platform: "linux",
      revision: 1,
      createdAt: new Date().toISOString(),
      pid: 1,
      reason: "write",
      redacted: [],
      cipher: { alg: "aes-256-gcm", iv: "AAAA", tag: "AAAA", data: "AAAA" },
    };
    await writeFile(join(dir, snapshotFileName("user", 1)), JSON.stringify(base));
    expect(parseOsSnapshot(JSON.stringify(base), Buffer.alloc(32))).toBeUndefined();
    expect(parseOsSnapshot(JSON.stringify({ version: 3 }))).toBeUndefined();
    expect(
      parseOsSnapshot(
        JSON.stringify({ ...base, cipher: { ...base.cipher, alg: "rot13" } }),
        Buffer.alloc(32),
      ),
    ).toBeUndefined();
    expect(await listOsSnapshots(dataDir)).toEqual([]);
  });
});
describe("R14 snapshot key hardening and legacy plaintext migration", () => {
  function legacyRecord(revision: number): OsSnapshotRecord {
    return {
      version: 1,
      scope: "user",
      platform: "win32",
      revision,
      createdAt: new Date().toISOString(),
      pid: process.pid,
      reason: "write",
      before: { FOO: "legacy-value", Path: "C:\\Windows\\system32" },
      redacted: [],
      changes: { set: ["FOO"], unset: [] },
    };
  }

  it("migrates legacy plaintext snapshots explicitly and before the next write", async () => {
    const dataDir = await tempDir("dsh-env-r14-migrate-");
    const dir = snapshotDir(dataDir);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, snapshotFileName("user", 1)), JSON.stringify(legacyRecord(1)));
    const plaintext = await readFile(join(dir, snapshotFileName("user", 1)), "utf8");
    expect(plaintext).toContain("legacy-value");

    await expect(migrateLegacySnapshots(dataDir, "user")).resolves.toBe(1);
    const migrated = await readFile(join(dir, snapshotFileName("user", 1)), "utf8");
    expect(migrated).not.toContain("legacy-value");
    expect(JSON.parse(migrated).version).toBe(2);
    const key = await loadOrCreateSnapshotKey(dataDir);
    expect(parseOsSnapshot(migrated)).toBeUndefined();
    expect(parseOsSnapshot(migrated, key)).toMatchObject({
      version: 2,
      revision: 1,
      before: { FOO: "legacy-value", Path: "C:\\Windows\\system32" },
    });

    await writeFile(join(dir, snapshotFileName("user", 2)), JSON.stringify(legacyRecord(2)));
    const fresh = await writeOsSnapshot(dataDir, {
      scope: "user",
      platform: "win32",
      before: { FOO: "new" },
      changes: { set: ["FOO"], unset: [] },
    });
    expect(fresh.revision).toBe(3);
    const second = await readFile(join(dir, snapshotFileName("user", 2)), "utf8");
    expect(second).not.toContain("legacy-value");
    expect(JSON.parse(second).version).toBe(2);
    for (const revision of [1, 2, 3]) {
      expect((await readOsSnapshot(dataDir, "user", revision))?.version).toBe(2);
    }
  });

  it.skipIf(process.platform === "win32")(
    "rejects a symlinked snapshot key and tightens permissive key modes",
    async () => {
      const dataDir = await tempDir("dsh-env-r14-key-");
      const dir = snapshotDir(dataDir);
      await mkdir(dir, { recursive: true });
      const target = join(dataDir, "elsewhere.key");
      await writeFile(target, '{"version":1,"key":"AAAA"}');
      await symlink(target, snapshotKeyPath(dataDir));
      await expect(loadOrCreateSnapshotKey(dataDir)).rejects.toThrow(/must not be a symlink/);
      await expect(
        writeOsSnapshot(dataDir, {
          scope: "user",
          platform: "linux",
          before: { PATH: "/usr/bin" },
          changes: { set: ["PATH"], unset: [] },
        }),
      ).rejects.toThrow(/must not be a symlink/);
      expect(await readFile(target, "utf8")).toBe('{"version":1,"key":"AAAA"}');

      await rm(snapshotKeyPath(dataDir));
      const key = await loadOrCreateSnapshotKey(dataDir);
      await chmod(snapshotKeyPath(dataDir), 0o644);
      const again = await loadOrCreateSnapshotKey(dataDir);
      expect(again.equals(key)).toBe(true);
      expect((await stat(snapshotKeyPath(dataDir))).mode & 0o777).toBe(0o600);
    },
  );

  it.skipIf(process.platform === "win32")("rejects a symlinked snapshot directory", async () => {
    const dataDir = await tempDir("dsh-env-r14-dir-");
    const real = join(dataDir, "real-snapshots");
    await mkdir(real, { recursive: true });
    await symlink(real, snapshotDir(dataDir));
    await expect(loadOrCreateSnapshotKey(dataDir)).rejects.toThrow(
      /snapshot directory must not be a symlink/,
    );
  });
});
