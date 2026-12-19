import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { ErrorCode } from "dsh-env-core";
import {
  EnvSystemService,
  MAX_SNAPSHOT_BYTES,
  evictAbandonedFile,
  guardSystemWrite,
  inspectPathValue,
  listOsSnapshots,
  loadOrCreateSnapshotKey,
  migrateLegacySnapshots,
  parseOsSnapshot,
  planOsRestore,
  posixProfilePath,
  pruneOsSnapshots,
  readLatestOsSnapshot,
  readOsSnapshot,
  readPosix,
  releaseOwnedFile,
  scopeLockPath,
  scopeReclaimPath,
  snapshotDir,
  snapshotFileName,
  snapshotKeyPath,
  syncSystemScope,
  withScopeLock,
  writeOsSnapshot,
  writePosixProfiles,
  type EnvSystemDeps,
  type OsSnapshotRecord,
} from "../src/index.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const config = {
  allowSystemWrite: false,
  pathLedger: true,
  protectCriticalKeys: true,
  sanitizeEnv: true,
  sampleShell: false,
  shellSampleMode: "clean",
  inventoryWarmup: false,
  snapshotKeep: 5,
} as never;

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

describe("R3 scope-level write lock", () => {
  it("serializes same-process callers and removes the lock file afterwards", async () => {
    const dataDir = await tempDir("dsh-env-lock-");
    let active = 0;
    let maxActive = 0;
    const order: number[] = [];
    const run = (index: number) =>
      withScopeLock(dataDir, "user", async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        order.push(index);
        await delay(25);
        active -= 1;
        return index;
      });
    const results = await Promise.all([run(1), run(2), run(3)]);
    expect(results).toEqual([1, 2, 3]);
    expect(order).toEqual([1, 2, 3]);
    expect(maxActive).toBe(1);
    expect(existsSync(scopeLockPath(dataDir, "user"))).toBe(false);
  });

  it("releases the lock when the task throws", async () => {
    const dataDir = await tempDir("dsh-env-lock-err-");
    await expect(
      withScopeLock(dataDir, "user", async () => {
        throw new Error("task failed");
      }),
    ).rejects.toThrow("task failed");
    expect(existsSync(scopeLockPath(dataDir, "user"))).toBe(false);
    await expect(withScopeLock(dataDir, "user", async () => "ok")).resolves.toBe("ok");
  });

  it("times out with E_STATE_LOCKED while a live lock is held", async () => {
    const dataDir = await tempDir("dsh-env-lock-busy-");
    const path = scopeLockPath(dataDir, "user");
    await mkdir(join(dataDir, "os-locks"), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({ pid: process.pid, at: Date.now(), nonce: "other-holder" }),
    );
    const task = vi.fn(async () => "never");
    await expect(
      withScopeLock(dataDir, "user", task, { timeoutMs: 90, retryMs: 10, staleMs: 5_000 }),
    ).rejects.toMatchObject({ code: ErrorCode.stateLocked });
    expect(task).not.toHaveBeenCalled();
    // Another holder's lock file must survive our failed attempt.
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ nonce: "other-holder" });
  });

  it("steals a lock whose owner pid is gone or whose timestamp is stale", async () => {
    const dataDir = await tempDir("dsh-env-lock-stale-");
    const path = scopeLockPath(dataDir, "user");
    await mkdir(join(dataDir, "os-locks"), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({ pid: 2_147_483_647, at: Date.now(), nonce: "dead-owner" }),
    );
    await expect(withScopeLock(dataDir, "user", async () => "taken")).resolves.toBe("taken");

    await writeFile(
      path,
      JSON.stringify({ pid: process.pid, at: Date.now() - 60_000, nonce: "old-owner" }),
    );
    await expect(
      withScopeLock(dataDir, "user", async () => "old-taken", { staleMs: 5_000 }),
    ).resolves.toBe("old-taken");
    expect(existsSync(path)).toBe(false);
  });

  it("treats a fresh malformed lock as busy and an old malformed lock as stale", async () => {
    const dataDir = await tempDir("dsh-env-lock-invalid-");
    const path = scopeLockPath(dataDir, "user");
    await mkdir(join(dataDir, "os-locks"), { recursive: true });
    await writeFile(path, "{truncated");
    await expect(
      withScopeLock(dataDir, "user", async () => "never", { timeoutMs: 80, retryMs: 10 }),
    ).rejects.toMatchObject({ code: ErrorCode.stateLocked });

    const old = new Date(Date.now() - 60_000);
    await utimes(path, old, old);
    await expect(withScopeLock(dataDir, "user", async () => "recovered")).resolves.toBe(
      "recovered",
    );
  });

  it("times out when the lock path is unreadable and cannot be stolen", async () => {
    const dataDir = await tempDir("dsh-env-lock-dir-");
    const path = scopeLockPath(dataDir, "user");
    await mkdir(path, { recursive: true });
    await expect(
      withScopeLock(dataDir, "user", async () => "never", { timeoutMs: 80, retryMs: 10 }),
    ).rejects.toMatchObject({ code: ErrorCode.stateLocked });
  });

  it("keeps a lock another holder replaced while the task ran", async () => {
    const dataDir = await tempDir("dsh-env-lock-replaced-");
    const path = scopeLockPath(dataDir, "user");
    await withScopeLock(dataDir, "user", async () => {
      await writeFile(path, JSON.stringify({ pid: process.pid, at: Date.now(), nonce: "foreign" }));
    });
    expect(JSON.parse(await readFile(path, "utf8")).nonce).toBe("foreign");
  });
});

function writeDeps(dataDir: string, overrides: Partial<EnvSystemDeps> = {}): EnvSystemDeps {
  return {
    platform: "win32",
    dataDir,
    readWindows: vi.fn(async () => ({ Path: "C:\\Windows\\system32;C:\\Tools" })),
    writeWindows: vi.fn(async () => undefined),
    readPosix: vi.fn(async () => ({ PATH: "/usr/bin" })),
    writePosix: vi.fn(async () => undefined),
    statPath: vi.fn(async () => ({ isDirectory: () => true, mode: 0o755 })),
    isElevated: vi.fn(async () => false),
    ...overrides,
  };
}

describe("service write report with hardening", () => {
  it("snapshots before the provider write and reports the revision", async () => {
    const dataDir = await tempDir("dsh-env-write-");
    const deps = writeDeps(dataDir, {
      readWindows: vi.fn(async () => ({ Path: "C:\\Windows\\system32", API_TOKEN: "tok-123" })),
    });
    const service = new EnvSystemService(new Context(), config, deps);
    const report = await service.writeReport("user", { set: { FOO: "1" }, unset: [] });
    expect(report.scope).toBe("user");
    expect(report.warnings).toEqual([]);
    expect(report.snapshot).toMatchObject({ revision: 1 });
    expect(deps.writeWindows).toHaveBeenCalledTimes(1);
    expect(existsSync(scopeLockPath(dataDir, "user"))).toBe(false);

    const latest = await readLatestOsSnapshot(dataDir, "user");
    expect(latest?.changes.set).toEqual(["FOO"]);
    expect(latest?.before.Path).toBe("C:\\Windows\\system32");
    expect(latest?.before.API_TOKEN).toMatch(/^sha256:/);
    expect(latest?.redacted).toEqual(["API_TOKEN"]);

    const second = await service.writeReport("user", { set: { FOO: "2" }, unset: [] });
    expect(second.snapshot).toMatchObject({ revision: 2 });
  });

  it("re-reads and re-guards inside the lock before writing", async () => {
    const dataDir = await tempDir("dsh-env-reguard-");
    const readWindows = vi
      .fn()
      .mockResolvedValueOnce({ SystemRoot: "C:\\Windows", Path: "C:\\Windows\\system32" })
      .mockResolvedValue({ SystemRoot: "D:\\Windows", Path: "C:\\Windows\\system32" });
    const deps = writeDeps(dataDir, { readWindows });
    const service = new EnvSystemService(new Context(), config, deps);
    await expect(
      service.write("user", { set: { SystemRoot: "C:\\Windows" }, unset: [] }),
    ).rejects.toMatchObject({ code: ErrorCode.unsafeWrite });
    expect(deps.writeWindows).not.toHaveBeenCalled();
    expect(await readLatestOsSnapshot(dataDir, "user")).toBeUndefined();
    expect(readWindows.mock.calls.length).toBe(2);
  });

  it("serializes two concurrent writes and keeps both snapshots", async () => {
    const dataDir = await tempDir("dsh-env-concurrent-");
    let active = 0;
    let maxActive = 0;
    const writeWindows = vi.fn(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(25);
      active -= 1;
    });
    const deps = writeDeps(dataDir, { writeWindows });
    const service = new EnvSystemService(new Context(), config, deps);
    const [first, second] = await Promise.all([
      service.writeReport("user", { set: { A: "1" }, unset: [] }),
      service.writeReport("user", { set: { B: "2" }, unset: [] }),
    ]);
    expect(maxActive).toBe(1);
    expect([first.snapshot?.revision, second.snapshot?.revision].sort()).toEqual([1, 2]);
    expect((await listOsSnapshots(dataDir, "user")).map((row) => row.revision)).toEqual([2, 1]);
  });

  it("restores previous values on failure and keeps the snapshot for postmortem", async () => {
    const dataDir = await tempDir("dsh-env-rollback-");
    const writeWindows = vi
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(undefined);
    const deps = writeDeps(dataDir, { writeWindows });
    const service = new EnvSystemService(new Context(), config, deps);
    await expect(service.write("user", { set: { FOO: "new" }, unset: [] })).rejects.toThrow(
      /previous values were restored/,
    );
    expect(writeWindows).toHaveBeenCalledTimes(2);
    expect(writeWindows.mock.calls[1]?.[1]).toEqual({ set: {}, unset: ["FOO"] });
    expect((await readLatestOsSnapshot(dataDir, "user"))?.changes.set).toEqual(["FOO"]);
    expect(existsSync(scopeLockPath(dataDir, "user"))).toBe(false);
  });

  it("surfaces a snapshot failure as a warning without blocking the write", async () => {
    const dataDir = await tempDir("dsh-env-snapfail-");
    await writeFile(join(dataDir, "os-snapshots"), "not a directory");
    const deps = writeDeps(dataDir);
    const service = new EnvSystemService(new Context(), config, deps);
    const report = await service.writeReport("user", { set: { FOO: "1" }, unset: [] });
    expect(report.snapshot).toBeUndefined();
    expect(report.warnings.join(" ")).toContain("pre-write snapshot failed");
    expect(deps.writeWindows).toHaveBeenCalledTimes(1);
  });

  it("reports active hardening layers and snapshot counts in safetyReport", async () => {
    const dataDir = await tempDir("dsh-env-report-");
    const service = new EnvSystemService(new Context(), config, writeDeps(dataDir));
    await service.writeReport("user", { set: { FOO: "1" }, unset: [] });
    const report = await service.safetyReport();
    expect(report.hardening).toEqual({
      snapshots: true,
      snapshotEncryption: true,
      snapshotRestore: true,
      scopeLock: true,
      linkDetection: true,
      valueTypeWhitelist: true,
      hijackOrder: true,
    });
    expect(report.snapshots).toEqual([
      expect.objectContaining({ scope: "user", count: 1, latestRevision: 1 }),
      expect.objectContaining({ scope: "sys", count: 0 }),
    ]);

    const bare = new EnvSystemService(
      new Context(),
      config,
      writeDeps(dataDir, { dataDir: undefined }),
    );
    const bareReport = await bare.safetyReport();
    expect(bareReport.hardening.snapshots).toBe(false);
    expect(bareReport.hardening.scopeLock).toBe(false);
    expect(bareReport.snapshots).toEqual([]);
  });

  it("propagates write warnings through syncSystemScope when writeReport exists", async () => {
    const target = {
      read: async () => ({ FOO: "old" }),
      write: vi.fn(async () => undefined),
      writeReport: vi.fn(async () => ({ scope: "user", warnings: ["careful"] })),
    };
    const result = await syncSystemScope(target, "user:default", [{ key: "FOO", value: "new" }]);
    expect(result).toMatchObject({ written: true, warnings: ["careful"] });
    expect(target.write).not.toHaveBeenCalled();
  });

  it("degrades per scope when PATH is absent, a scope is unreadable, or elevation fails", async () => {
    const deps = writeDeps("", {
      dataDir: undefined,
      readWindows: vi.fn(async (scope: "user" | "sys") => {
        if (scope === "sys") throw new Error("denied");
        return { FOO: "1" };
      }),
      isElevated: vi.fn(async () => {
        throw new Error("probe failed");
      }),
    });
    const service = new EnvSystemService(new Context(), config, deps);
    const report = await service.safetyReport();
    expect(report.paths).toEqual([
      expect.objectContaining({ scope: "user", present: false, segments: 0 }),
      expect.objectContaining({ scope: "sys", present: false, segments: 0 }),
    ]);
    expect(report.elevated).toBe(false);
    expect(report.risk).toBe("ok");
  });

  it("still reports when snapshot listing fails", async () => {
    const dataDir = await tempDir("dsh-env-report-snapfail-");
    await writeFile(join(dataDir, "os-snapshots"), "not a directory");
    const service = new EnvSystemService(new Context(), config, writeDeps(dataDir));
    const report = await service.safetyReport();
    expect(report.snapshots).toEqual([
      { scope: "user", count: 0 },
      { scope: "sys", count: 0 },
    ]);
    expect(report.hardening.snapshots).toBe(true);
  });
});

describe("R6/R7 PATH inspection and R2 guard notes", () => {
  const statDirectory = async () => ({ isDirectory: () => true, mode: 0o755 });

  it("flags a staging or relative segment ahead of the system directory", async () => {
    const report = await inspectPathValue("linux", "/tmp:/usr/bin", {
      statPath: async (path) => {
        if (path === "/tmp") return { isDirectory: () => true, mode: 0o1777 };
        return { isDirectory: () => true, mode: 0o755 };
      },
    });
    expect(report.risk).toBe("high");
    expect(report.findings.map((item) => item.code)).toEqual(
      expect.arrayContaining(["staging-directory", "world-writable-directory", "hijack-order"]),
    );
    const hijack = report.findings.find((item) => item.code === "hijack-order");
    expect(hijack?.detail).toContain("/usr/bin");
  });

  it("does not flag hijack-order when the risky segment follows the system directory", async () => {
    const report = await inspectPathValue("linux", "/usr/bin:/tmp", {
      statPath: async (path) =>
        path === "/tmp"
          ? { isDirectory: () => true, mode: 0o1777 }
          : { isDirectory: () => true, mode: 0o755 },
    });
    expect(report.findings.map((item) => item.code)).not.toContain("hijack-order");
    expect(report.risk).toBe("warn");
  });

  it("flags hijack-order for an expandable staging segment before the system directory", async () => {
    const report = await inspectPathValue("win32", "%TEMP%;C:\\Windows\\system32", {
      statPath: statDirectory,
    });
    expect(report.findings.map((item) => item.code)).toEqual(
      expect.arrayContaining(["staging-directory", "expandable-segment", "hijack-order"]),
    );
    expect(report.risk).toBe("high");
  });

  it("flags linked directories and escalates them when ahead of system directories", async () => {
    const report = await inspectPathValue("linux", "/opt/link:/usr/bin", {
      statPath: async (path) =>
        path === "/opt/link"
          ? { isDirectory: () => true, mode: 0o755, isSymbolicLink: () => true }
          : { isDirectory: () => true, mode: 0o755 },
    });
    expect(report.findings.map((item) => item.code)).toEqual(
      expect.arrayContaining(["linked-directory", "hijack-order"]),
    );
    expect(report.risk).toBe("high");

    const after = await inspectPathValue("linux", "/usr/bin:/opt/link", {
      statPath: async (path) =>
        path === "/opt/link"
          ? { isDirectory: () => true, mode: 0o755, isSymbolicLink: () => true }
          : { isDirectory: () => true, mode: 0o755 },
    });
    expect(after.findings.map((item) => item.code)).toContain("linked-directory");
    expect(after.findings.map((item) => item.code)).not.toContain("hijack-order");
    expect(after.risk).toBe("warn");
  });

  it("warns when a non-expandable Windows variable contains a % reference", () => {
    const warned = guardSystemWrite("win32", {
      set: { JAVA_HOME: "%USERPROFILE%\\jdk" },
      unset: [],
    });
    expect(warned.join(" ")).toContain("REG_SZ");
    const pathWarning = guardSystemWrite("win32", {
      set: { PSModulePath: "%ProgramFiles%\\Modules" },
      unset: [],
    });
    expect(pathWarning.join(" ")).not.toContain("REG_SZ");
  });

  it("detects a real directory and a junction/symlink with the default probe", async () => {
    const dir = await tempDir("dsh-env-defaultstat-");
    const real = join(dir, "real");
    const link = join(dir, "alias");
    await mkdir(real);
    const plain = await inspectPathValue(process.platform, real);
    expect(plain.findings.map((item) => item.code)).not.toContain("linked-directory");

    await symlink(real, link, process.platform === "win32" ? "junction" : "dir");
    const linked = await inspectPathValue(process.platform, link);
    expect(linked.findings.map((item) => item.code)).toContain("linked-directory");
    expect(linked.risk).toBe("warn");
  });
});

describe("R4 transactional POSIX profile writes", () => {
  it("restores every profile when a later rename fails and leaves no temp files", async () => {
    const home = await tempDir("dsh-env-tx-fail-");
    await writeFile(join(home, ".profile"), "# original profile\n");
    await writeFile(join(home, ".bashrc"), "export KEEP=old\n");
    let calls = 0;
    const failing = async (from: string, to: string): Promise<void> => {
      calls += 1;
      if (calls === 2) throw new Error("disk full");
      await rename(from, to);
    };
    await expect(
      writePosixProfiles({ set: { FOO: "new" }, unset: [] }, home, { rename: failing }),
    ).rejects.toThrow("disk full");
    expect(await readFile(join(home, ".profile"), "utf8")).toBe("# original profile\n");
    expect(await readFile(join(home, ".bashrc"), "utf8")).toBe("export KEEP=old\n");
    const names = await (await import("node:fs/promises")).readdir(home);
    expect(names.filter((name) => name.includes(".tmp"))).toEqual([]);
  });

  it("restores every profile when read-back verification fails", async () => {
    const home = await tempDir("dsh-env-tx-verify-");
    await writeFile(join(home, ".profile"), "# original profile\n");
    await writeFile(join(home, ".bashrc"), "export KEEP=old\n");
    const corrupting = async (from: string, to: string): Promise<void> => {
      if (to.endsWith(".bashrc") && !corrupted) {
        corrupted = true;
        await writeFile(to, "corrupted");
        await rm(from, { force: true });
        return;
      }
      await rename(from, to);
    };
    let corrupted = false;
    await expect(
      writePosixProfiles({ set: { FOO: "new" }, unset: [] }, home, { rename: corrupting }),
    ).rejects.toMatchObject({ code: ErrorCode.verifyFailed });
    expect(await readFile(join(home, ".profile"), "utf8")).toBe("# original profile\n");
    expect(await readFile(join(home, ".bashrc"), "utf8")).toBe("export KEEP=old\n");
  });

  it("writes through a resolved symlink target without touching the link path", async () => {
    const home = await tempDir("dsh-env-tx-link-");
    const real = join(home, "dotfiles", "profile.real");
    await mkdir(join(home, "dotfiles"), { recursive: true });
    const link = join(home, ".profile");
    const original = "# shared dotfile\n";
    await writeFile(real, original);
    await writeFile(link, original);
    await writePosixProfiles({ set: { FOO: "linked" }, unset: [] }, home, {
      realpath: async (file) => (file === link ? real : file),
    });
    expect(await readPosix(real)).toEqual({ FOO: "linked" });
    expect(await readFile(link, "utf8")).toBe(original);
    expect(await (await import("node:fs/promises")).readdir(join(home, "dotfiles"))).toEqual([
      "profile.real",
    ]);
  });

  it("refuses a dangling symlink instead of replacing the link", async () => {
    const home = await tempDir("dsh-env-tx-dangling-");
    const link = join(home, ".profile");
    await writeFile(link, "# placeholder\n");
    await expect(
      writePosixProfiles({ set: { FOO: "x" }, unset: [] }, home, {
        realpath: async () => {
          throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.providerFailed });
    expect(await readFile(link, "utf8")).toBe("# placeholder\n");
  });

  it("keeps the profile readable after a successful multi-file commit", async () => {
    const home = await tempDir("dsh-env-tx-ok-");
    await writeFile(join(home, ".profile"), "# a\n");
    await writeFile(join(home, ".zshrc"), "# b\n");
    await chmod(join(home, ".profile"), 0o644);
    await writePosixProfiles({ set: { FOO: "ok" }, unset: [] }, home);
    expect(await readPosix(join(home, ".profile"))).toEqual({ FOO: "ok" });
    expect(await readPosix(join(home, ".zshrc"))).toEqual({ FOO: "ok" });
  });

  it("exposes the default profile path", () => {
    expect(posixProfilePath()).toBe(join(homedir(), ".profile"));
  });

  it("rethrows a non-ENOENT realpath failure", async () => {
    const home = await tempDir("dsh-env-tx-eacces-");
    await writeFile(join(home, ".profile"), "# x\n");
    await expect(
      writePosixProfiles({ set: { FOO: "x" }, unset: [] }, home, {
        realpath: async () => {
          throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
        },
      }),
    ).rejects.toThrow("EACCES");
    expect(await readFile(join(home, ".profile"), "utf8")).toBe("# x\n");
  });

  it("restores when a removed key is still visible after commit", async () => {
    const home = await tempDir("dsh-env-tx-unset-");
    const profile = join(home, ".profile");
    const original = "# >>> dsh-env-general >>>\nexport KEEP='old'\n# <<< dsh-env-general <<<\n";
    await writeFile(profile, original);
    const stale = async (from: string, to: string): Promise<void> => {
      await writeFile(to, original);
      await rm(from, { force: true });
    };
    await expect(
      writePosixProfiles({ set: {}, unset: ["KEEP"] }, home, { rename: stale }),
    ).rejects.toMatchObject({ code: ErrorCode.verifyFailed });
    expect(await readFile(profile, "utf8")).toBe(original);
  });

  it("removes a newly created profile when a later verification fails", async () => {
    const home = await tempDir("dsh-env-tx-new-");
    const bashrc = join(home, ".bashrc");
    const original = "export KEEP=old\n";
    await writeFile(bashrc, original);
    let corrupted = false;
    const corrupting = async (from: string, to: string): Promise<void> => {
      if (to.endsWith(".bashrc") && !corrupted) {
        corrupted = true;
        await writeFile(to, "corrupted");
        await rm(from, { force: true });
        return;
      }
      await rename(from, to);
    };
    await expect(
      writePosixProfiles({ set: { FOO: "1" }, unset: [] }, home, { rename: corrupting }),
    ).rejects.toMatchObject({ code: ErrorCode.verifyFailed });
    expect(existsSync(join(home, ".profile"))).toBe(false);
    expect(await readFile(bashrc, "utf8")).toBe(original);
  });

  it("reports when an automatic restore fails after a rename failure", async () => {
    const home = await tempDir("dsh-env-tx-restore1-");
    await writeFile(join(home, ".profile"), "# original profile\n");
    await writeFile(join(home, ".bashrc"), "export KEEP=old\n");
    let renames = 0;
    const failing = async (from: string, to: string): Promise<void> => {
      renames += 1;
      if (renames === 2) throw new Error("disk full");
      if (renames > 2) throw new Error("locked");
      await rename(from, to);
    };
    await expect(
      writePosixProfiles({ set: { FOO: "1" }, unset: [] }, home, { rename: failing }),
    ).rejects.toThrow(/restore also failed/);
  });

  it("reports when an automatic restore fails after a verification failure", async () => {
    const home = await tempDir("dsh-env-tx-restore2-");
    await writeFile(join(home, ".profile"), "# original profile\n");
    await writeFile(join(home, ".bashrc"), "export KEEP=old\n");
    let corrupted = false;
    const nasty = async (from: string, to: string): Promise<void> => {
      if (!corrupted && to.endsWith(".bashrc")) {
        corrupted = true;
        await writeFile(to, "corrupted");
        await rm(from, { force: true });
        return;
      }
      if (corrupted) throw new Error("locked");
      await rename(from, to);
    };
    await expect(
      writePosixProfiles({ set: { FOO: "1" }, unset: [] }, home, { rename: nasty }),
    ).rejects.toThrow(/restore also failed/);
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

describe("R9 snapshot restore", () => {
  function statefulWindows(dataDir: string, initial: Record<string, string>) {
    const state: Record<string, string> = { ...initial };
    const readWindows = vi.fn(async () => ({ ...state }));
    const writeWindows = vi.fn(
      async (
        _scope: "user" | "sys",
        changes: { set: Record<string, string>; unset: readonly string[] },
      ) => {
        for (const key of changes.unset) delete state[key];
        for (const [key, value] of Object.entries(changes.set)) state[key] = value;
      },
    );
    const deps = writeDeps(dataDir, { readWindows, writeWindows });
    return { state, deps, writeWindows };
  }

  it("plans case-insensitive Windows restore with redacted and protected skips", () => {
    const record: OsSnapshotRecord = {
      version: 2,
      scope: "user",
      platform: "win32",
      revision: 4,
      createdAt: new Date().toISOString(),
      pid: 1,
      reason: "write",
      before: {
        Path: "C:\\Windows\\system32",
        FOO: "old",
        API_TOKEN: "sha256:abc",
        SystemRoot: "C:\\Windows",
        RESTORE_ME: "back",
      },
      redacted: ["API_TOKEN"],
      changes: { set: ["Path"], unset: [] },
    };
    const plan = planOsRestore(
      record,
      {
        PATH: "C:\\bad",
        FOO: "new",
        API_TOKEN: "tok-2",
        SystemRoot: "D:\\Win",
        EXTRA: "1",
      },
      "win32",
    );
    expect(plan.set).toEqual({
      PATH: "C:\\Windows\\system32",
      FOO: "old",
      RESTORE_ME: "back",
    });
    expect(plan.unset).toEqual(["EXTRA"]);
    expect(plan.skippedRedacted).toEqual(["API_TOKEN"]);
    expect(plan.warnings.join(" | ")).toContain("protected variable SystemRoot");
    expect(plan.warnings.join(" | ")).toContain("API_TOKEN");
  });

  it("never removes PATH or protected keys absent from the snapshot", () => {
    const record: OsSnapshotRecord = {
      version: 2,
      scope: "user",
      platform: "linux",
      revision: 2,
      createdAt: new Date().toISOString(),
      pid: 1,
      reason: "write",
      before: { FOO: "old" },
      redacted: [],
      changes: { set: ["FOO"], unset: [] },
    };
    const plan = planOsRestore(record, { FOO: "old", PATH: "/usr/bin", HOME: "/home" }, "linux");
    expect(plan.set).toEqual({});
    expect(plan.unset).toEqual([]);
    expect(plan.warnings.join(" | ")).toContain("refusing to remove it");
    expect(plan.warnings.join(" | ")).toContain("protected variable HOME");
  });

  it("restores through guard, lock and a pre-restore snapshot, then treats repeats as no-ops", async () => {
    const dataDir = await tempDir("dsh-env-restore-");
    const { state, deps } = statefulWindows(dataDir, {
      Path: "C:\\Windows\\system32",
      FOO: "old",
      OLD: "keep",
    });
    const service = new EnvSystemService(new Context(), config, deps);
    const first = await service.writeReport("user", { set: { FOO: "new" }, unset: ["OLD"] });
    expect(first.snapshot?.revision).toBe(1);
    expect(state).toEqual({ Path: "C:\\Windows\\system32", FOO: "new" });

    const restored = await service.restoreOsSnapshot("user", 1);
    expect(restored).toMatchObject({
      scope: "user",
      restored: true,
      restoredFrom: 1,
      skippedRedacted: [],
    });
    expect(restored.snapshot?.revision).toBe(2);
    expect(state).toEqual({ Path: "C:\\Windows\\system32", FOO: "old", OLD: "keep" });
    expect(existsSync(scopeLockPath(dataDir, "user"))).toBe(false);
    const pre = await readOsSnapshot(dataDir, "user", 2);
    expect(pre?.reason).toBe("restore:1");
    expect(pre?.before).toEqual({ Path: "C:\\Windows\\system32", FOO: "new" });

    const again = await service.restoreOsSnapshot("user", 1);
    expect(again.restored).toBe(false);
    expect(again.warnings).toEqual([]);
    expect((await listOsSnapshots(dataDir, "user")).length).toBe(2);

    const latest = await service.restoreOsSnapshot("user");
    expect(latest).toMatchObject({ restored: true, restoredFrom: 2 });
    expect(state).toEqual({ Path: "C:\\Windows\\system32", FOO: "new" });
    const metas = await service.osSnapshots("user");
    expect(metas.map((row) => row.revision)).toEqual([3, 2, 1]);
    expect(await service.osSnapshots("sys")).toEqual([]);
  });

  it("skips redacted credentials and leaves them untouched with warnings", async () => {
    const dataDir = await tempDir("dsh-env-restore-redact-");
    const { state, deps } = statefulWindows(dataDir, { FOO: "old", API_TOKEN: "tok-1" });
    const service = new EnvSystemService(new Context(), config, deps);
    await service.writeReport("user", { set: { FOO: "new" }, unset: [] });
    state.API_TOKEN = "tok-2";
    const report = await service.restoreOsSnapshot("user", 1);
    expect(report.restored).toBe(true);
    expect(report.skippedRedacted).toEqual(["API_TOKEN"]);
    expect(report.warnings.join(" ")).toContain("API_TOKEN");
    expect(state).toEqual({ FOO: "old", API_TOKEN: "tok-2" });
  });

  it("rejects missing snapshots, bad revisions, unavailable storage and disabled sys scope", async () => {
    const dataDir = await tempDir("dsh-env-restore-err-");
    const service = new EnvSystemService(new Context(), config, writeDeps(dataDir));
    await expect(service.restoreOsSnapshot("user", 99)).rejects.toMatchObject({
      code: ErrorCode.snapshotMissing,
    });
    await expect(service.restoreOsSnapshot("user", 0)).rejects.toMatchObject({
      code: ErrorCode.valueInvalid,
    });
    await expect(service.restoreOsSnapshot("user", 1.5)).rejects.toMatchObject({
      code: ErrorCode.valueInvalid,
    });
    await expect(service.restoreOsSnapshot("user")).rejects.toMatchObject({
      code: ErrorCode.snapshotMissing,
    });
    await expect(service.restoreOsSnapshot("sys", 1)).rejects.toMatchObject({
      code: ErrorCode.scopeNotWritable,
    });
    const noData = new EnvSystemService(
      new Context(),
      config,
      writeDeps(dataDir, { dataDir: undefined }),
    );
    await expect(noData.restoreOsSnapshot("user", 1)).rejects.toMatchObject({
      code: ErrorCode.providerFailed,
    });
    expect(await noData.osSnapshots()).toEqual([]);
    await mkdir(snapshotDir(dataDir), { recursive: true });
    await writeFile(join(snapshotDir(dataDir), snapshotFileName("user", 5)), '{"version":2}');
    await expect(service.restoreOsSnapshot("user", 5)).rejects.toMatchObject({
      code: ErrorCode.snapshotMissing,
    });
  });

  it("refuses a restore whose snapshot PATH violates the guard", async () => {
    const dataDir = await tempDir("dsh-env-restore-guard-");
    await writeOsSnapshot(dataDir, {
      scope: "user",
      platform: "win32",
      before: { Path: "relative;C:\\Windows\\system32" },
      changes: { set: [], unset: [] },
    });
    const deps = writeDeps(dataDir, {
      readWindows: vi.fn(async () => ({ Path: "C:\\Windows\\system32" })),
    });
    const service = new EnvSystemService(new Context(), config, deps);
    await expect(service.restoreOsSnapshot("user", 1)).rejects.toMatchObject({
      code: ErrorCode.unsafeWrite,
    });
    expect(deps.writeWindows).not.toHaveBeenCalled();
    expect((await listOsSnapshots(dataDir, "user")).length).toBe(1);
  });

  it("restores previous values when the provider fails during restore", async () => {
    const dataDir = await tempDir("dsh-env-restore-fail-");
    const initial: Record<string, string> = { FOO: "old" };
    const state: Record<string, string> = { FOO: "new" };
    const writeWindows = vi.fn(
      async (
        _scope: "user" | "sys",
        changes: { set: Record<string, string>; unset: readonly string[] },
      ) => {
        if (writeWindows.mock.calls.length === 1) throw new Error("boom");
        for (const key of changes.unset) delete state[key];
        for (const [key, value] of Object.entries(changes.set)) state[key] = value;
      },
    );
    const deps = writeDeps(dataDir, {
      readWindows: vi.fn(async () => ({ ...state })),
      writeWindows,
    });
    const service = new EnvSystemService(new Context(), config, deps);
    await writeOsSnapshot(dataDir, {
      scope: "user",
      platform: "win32",
      before: initial,
      changes: { set: ["FOO"], unset: [] },
    });
    await expect(service.restoreOsSnapshot("user", 1)).rejects.toThrow(
      /previous values were restored/,
    );
    // Rollback restores the state immediately before the failed restore.
    expect(state).toEqual({ FOO: "new" });
  });

  it.skipIf(process.platform === "win32")(
    "reports a pre-restore snapshot failure as a warning",
    async () => {
      const dataDir = await tempDir("dsh-env-restore-warn-");
      const { state, deps } = statefulWindows(dataDir, { FOO: "old" });
      const service = new EnvSystemService(new Context(), config, deps);
      await service.writeReport("user", { set: { FOO: "new" }, unset: [] });
      await chmod(snapshotDir(dataDir), 0o500);
      try {
        const report = await service.restoreOsSnapshot("user", 1);
        expect(report.restored).toBe(true);
        expect(report.warnings.join(" ")).toContain("pre-restore snapshot failed");
        expect(state).toEqual({ FOO: "old" });
      } finally {
        await chmod(snapshotDir(dataDir), 0o700);
      }
    },
  );
});

describe("R10 lock reclaim token", () => {
  it("does not steal a stale lock while another reclaimer holds the token", async () => {
    const dataDir = await tempDir("dsh-env-lock-reclaim-");
    const path = scopeLockPath(dataDir, "user");
    const reclaim = scopeReclaimPath(dataDir, "user");
    await mkdir(join(dataDir, "os-locks"), { recursive: true });
    await writeFile(path, JSON.stringify({ pid: 2_147_483_647, at: Date.now(), nonce: "dead" }));
    await writeFile(
      reclaim,
      JSON.stringify({ pid: process.pid, at: Date.now(), nonce: "other-reclaimer" }),
    );
    await expect(
      withScopeLock(dataDir, "user", async () => "never", { timeoutMs: 90, retryMs: 10 }),
    ).rejects.toMatchObject({ code: ErrorCode.stateLocked });
    expect(JSON.parse(await readFile(path, "utf8")).nonce).toBe("dead");
    expect(existsSync(reclaim)).toBe(true);
  });

  it("clears an abandoned reclaim token and then steals the stale lock", async () => {
    const dataDir = await tempDir("dsh-env-lock-reclaim-old-");
    const path = scopeLockPath(dataDir, "user");
    const reclaim = scopeReclaimPath(dataDir, "user");
    await mkdir(join(dataDir, "os-locks"), { recursive: true });
    await writeFile(path, JSON.stringify({ pid: 2_147_483_647, at: Date.now(), nonce: "dead" }));
    await writeFile(reclaim, "{truncated");
    const old = new Date(Date.now() - 60_000);
    await utimes(reclaim, old, old);
    await expect(
      withScopeLock(dataDir, "user", async () => "recovered", { timeoutMs: 400, retryMs: 10 }),
    ).resolves.toBe("recovered");
    expect(existsSync(path)).toBe(false);
    expect(existsSync(reclaim)).toBe(false);
  });

  it("clears a reclaim token whose owner pid is gone and completes reclaim", async () => {
    const dataDir = await tempDir("dsh-env-lock-reclaim-pid-");
    const path = scopeLockPath(dataDir, "user");
    const reclaim = scopeReclaimPath(dataDir, "user");
    await mkdir(join(dataDir, "os-locks"), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({ pid: process.pid, at: Date.now() - 60_000, nonce: "old" }),
    );
    await writeFile(
      reclaim,
      JSON.stringify({ pid: 2_147_483_647, at: Date.now(), nonce: "dead-reclaimer" }),
    );
    await expect(
      withScopeLock(dataDir, "user", async () => "ok", {
        timeoutMs: 400,
        retryMs: 10,
        staleMs: 5_000,
      }),
    ).resolves.toBe("ok");
    expect(existsSync(reclaim)).toBe(false);
  });
});

describe("R11 POSIX profile metadata and dangling link boundaries", () => {
  it("preserves original permission bits on existing profiles", async () => {
    const home = await tempDir("dsh-env-mode-");
    const profile = join(home, ".profile");
    await writeFile(profile, "# x\n");
    if (process.platform !== "win32") {
      await chmod(profile, 0o644);
      await writePosixProfiles({ set: { FOO: "bar" }, unset: [] }, home);
      expect((await stat(profile)).mode & 0o777).toBe(0o644);
    } else {
      await writePosixProfiles({ set: { FOO: "bar" }, unset: [] }, home);
      expect(await readPosix(profile)).toEqual({ FOO: "bar" });
    }
  });

  it("refuses a dangling target when realpath resolves to a missing file", async () => {
    const home = await tempDir("dsh-env-dangle-target-");
    await writeFile(join(home, ".profile"), "# x\n");
    await expect(
      writePosixProfiles({ set: { FOO: "x" }, unset: [] }, home, {
        realpath: async () => join(home, "missing-target"),
      }),
    ).rejects.toMatchObject({ code: ErrorCode.providerFailed });
    expect(await readFile(join(home, ".profile"), "utf8")).toBe("# x\n");
  });

  it.skipIf(process.platform === "win32")(
    "refuses a real dangling symlink at .profile",
    async () => {
      const home = await tempDir("dsh-env-dangle-real-");
      const profile = join(home, ".profile");
      await symlink(join(home, "missing-target"), profile);
      await expect(writePosixProfiles({ set: { FOO: "x" }, unset: [] }, home)).rejects.toThrow(
        /dangling symlink/,
      );
      const { lstat } = await import("node:fs/promises");
      expect((await lstat(profile)).isSymbolicLink()).toBe(true);
    },
  );
});

describe("R12 user-owned directories ahead of system directories", () => {
  const statDirectory = async () => ({ isDirectory: () => true, mode: 0o755 });

  it("flags a home directory before the first system directory", async () => {
    const report = await inspectPathValue("win32", "C:\\Users\\dev\\bin;C:\\Windows\\system32", {
      statPath: statDirectory,
      homeDir: "C:\\Users\\dev",
    });
    expect(report.risk).toBe("high");
    expect(report.findings.map((item) => item.code)).toEqual(
      expect.arrayContaining(["user-directory", "hijack-order"]),
    );
  });

  it("handles forward slashes and a trailing separator in the home directory", async () => {
    const report = await inspectPathValue("win32", "C:/Users/Dev/Bin;C:\\Windows\\system32", {
      statPath: statDirectory,
      homeDir: "c:\\users\\dev\\",
    });
    expect(report.findings.map((item) => item.code)).toContain("user-directory");
  });

  it("flags a POSIX home directory before /usr/bin", async () => {
    const report = await inspectPathValue("linux", "/home/dev/bin:/usr/bin", {
      statPath: statDirectory,
      homeDir: "/home/dev",
    });
    expect(report.risk).toBe("high");
    expect(report.findings.map((item) => item.code)).toContain("user-directory");
  });

  it("does not add user-directory findings after the system directory", async () => {
    const report = await inspectPathValue("linux", "/usr/bin:/home/dev/bin", {
      statPath: statDirectory,
      homeDir: "/home/dev",
    });
    expect(report.findings).toEqual([]);
    expect(report.risk).toBe("ok");
  });

  it("does not double-report a staging directory that is also under home", async () => {
    const report = await inspectPathValue("linux", "/home/dev/tmp:/usr/bin", {
      statPath: statDirectory,
      homeDir: "/home/dev",
    });
    expect(report.findings.filter((item) => item.code === "user-directory")).toHaveLength(1);
    expect(report.findings.filter((item) => item.code === "hijack-order")).toHaveLength(1);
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

describe("R15 restore platform validation and dry-run preview", () => {
  function statefulWindowsPreview(dataDir: string, initial: Record<string, string>) {
    const state: Record<string, string> = { ...initial };
    const readWindows = vi.fn(async () => ({ ...state }));
    const writeWindows = vi.fn(
      async (
        _scope: "user" | "sys",
        changes: { set: Record<string, string>; unset: readonly string[] },
      ) => {
        for (const key of changes.unset) delete state[key];
        for (const [key, value] of Object.entries(changes.set)) state[key] = value;
      },
    );
    const deps = writeDeps(dataDir, { readWindows, writeWindows });
    return { state, deps, writeWindows };
  }

  it("previews a restore with dryRun without writing OS values or snapshots", async () => {
    const dataDir = await tempDir("dsh-env-r15-preview-");
    const { state, deps, writeWindows } = statefulWindowsPreview(dataDir, {
      Path: "C:\\Windows\\system32",
      FOO: "old",
      OLD: "keep",
    });
    const service = new EnvSystemService(new Context(), config, deps);
    await service.writeReport("user", { set: { FOO: "new" }, unset: ["OLD"] });
    const callsAfterWrite = writeWindows.mock.calls.length;

    const preview = await service.restoreOsSnapshot("user", 1, { dryRun: true });
    expect(preview).toMatchObject({
      scope: "user",
      restored: false,
      restoredFrom: 1,
      dryRun: true,
      changes: { set: ["FOO", "OLD"], unset: [] },
      skippedRedacted: [],
    });
    expect(preview.snapshot).toBeUndefined();
    expect(state).toEqual({ Path: "C:\\Windows\\system32", FOO: "new" });
    expect(writeWindows.mock.calls.length).toBe(callsAfterWrite);
    expect((await listOsSnapshots(dataDir, "user")).map((row) => row.revision)).toEqual([1]);

    const actual = await service.restoreOsSnapshot("user", 1);
    expect(actual).toMatchObject({
      restored: true,
      restoredFrom: 1,
      changes: { set: ["FOO", "OLD"], unset: [] },
    });
    expect(actual.dryRun).toBeUndefined();
    expect(actual.snapshot?.revision).toBe(2);
    expect(state).toEqual({ Path: "C:\\Windows\\system32", FOO: "old", OLD: "keep" });
  });

  it("rejects a snapshot recorded on another platform before touching the OS", async () => {
    const dataDir = await tempDir("dsh-env-r15-platform-");
    await writeOsSnapshot(dataDir, {
      scope: "user",
      platform: "linux",
      before: { PATH: "/usr/bin" },
      changes: { set: ["PATH"], unset: [] },
    });
    const readWindows = vi.fn(async () => ({ Path: "C:\\Windows\\system32" }));
    const deps = writeDeps(dataDir, { readWindows });
    const service = new EnvSystemService(new Context(), config, deps);
    await expect(service.restoreOsSnapshot("user", 1)).rejects.toMatchObject({
      code: ErrorCode.valueInvalid,
      details: { reason: "snapshot-platform", snapshot: "linux", platform: "win32" },
    });
    expect(readWindows).not.toHaveBeenCalled();
    expect(deps.writeWindows).not.toHaveBeenCalled();
    expect((await listOsSnapshots(dataDir, "user")).length).toBe(1);
  });
});

describe("R16 write-time duplicate keys and PATH ordering warnings", () => {
  function caught(fn: () => unknown): unknown {
    try {
      fn();
    } catch (error) {
      return error;
    }
    throw new Error("expected the guard to throw");
  }

  it("rejects duplicate or conflicting keys within one write", () => {
    expect(
      caught(() =>
        guardSystemWrite(
          "win32",
          { set: { PATH: "C:\\Windows\\system32", Path: "C:\\Windows" }, unset: [] },
          { PATH: "C:\\Windows\\system32" },
        ),
      ),
    ).toMatchObject({ code: ErrorCode.unsafeWrite, details: { reason: "duplicate-key" } });
    expect(
      caught(() => guardSystemWrite("win32", { set: { FOO: "1" }, unset: ["foo"] }, {})),
    ).toMatchObject({ code: ErrorCode.unsafeWrite, details: { reason: "conflicting-key" } });
    expect(
      caught(() => guardSystemWrite("linux", { set: {}, unset: ["FOO", "FOO"] }, {})),
    ).toMatchObject({ code: ErrorCode.unsafeWrite, details: { reason: "duplicate-key" } });
    expect(() =>
      guardSystemWrite("linux", { set: { FOO: "1", foo: "2" }, unset: [] }, {}),
    ).not.toThrow();
  });

  it("warns when risky PATH segments stay ahead of the first system directory", () => {
    const warnings = guardSystemWrite(
      "linux",
      { set: { PATH: "/tmp:/usr/bin" }, unset: [] },
      { PATH: "/usr/bin" },
    );
    expect(warnings.join(" ")).toContain("staging directory");
    expect(warnings.join(" ")).toContain("/usr/bin");
  });

  it.skipIf(process.platform === "win32")(
    "warns when user-controlled home directories precede a system directory",
    () => {
      const home = homedir();
      const warnings = guardSystemWrite(
        "linux",
        { set: { PATH: `${home}/bin:/usr/bin` }, unset: [] },
        { PATH: "/usr/bin" },
      );
      expect(warnings.join(" ")).toContain("user-controlled");
    },
  );
});

describe("R17 expanded and user-directory PATH inspection", () => {
  const statDirectory = async () => ({ isDirectory: () => true, mode: 0o755 });

  it("flags an expanded Windows profile path before system directories", async () => {
    const stats: string[] = [];
    const report = await inspectPathValue("win32", "%USERPROFILE%\\bin;C:\\Windows\\system32", {
      statPath: async (path) => {
        stats.push(path);
        return { isDirectory: () => true, mode: 0o755 };
      },
      homeDir: "C:\\Users\\alice",
      env: { USERPROFILE: "C:\\Users\\alice" },
      userDirs: ["C:\\Users\\alice"],
    });
    expect(report.risk).toBe("high");
    expect(report.findings.map((item) => item.code)).toEqual(
      expect.arrayContaining(["expandable-segment", "user-directory", "hijack-order"]),
    );
    expect(stats).toEqual(["C:\\Windows\\system32"]);
  });

  it("flags an expanded POSIX home path before system directories", async () => {
    const report = await inspectPathValue("linux", "$HOME/bin:/usr/bin", {
      statPath: statDirectory,
      homeDir: "/home/alice",
      env: { HOME: "/home/alice" },
      userDirs: ["/home/alice"],
    });
    expect(report.risk).toBe("high");
    expect(report.findings.map((item) => item.code)).toEqual(
      expect.arrayContaining(["expandable-segment", "user-directory", "hijack-order"]),
    );
  });

  it("recognizes environment-provided temp roots outside the home directory", async () => {
    const report = await inspectPathValue("win32", "D:\\Temp\\bin;C:\\Windows\\system32", {
      statPath: statDirectory,
      homeDir: "C:\\Users\\alice",
      env: { TEMP: "D:\\Temp" },
    });
    expect(report.findings.map((item) => item.code)).toContain("user-directory");
  });

  it("does not classify an unresolved expansion as user-controlled", async () => {
    const report = await inspectPathValue("win32", "%NOPE%\\bin;C:\\Windows\\system32", {
      statPath: statDirectory,
      homeDir: "C:\\Users\\alice",
      env: {},
    });
    const codes = report.findings.map((item) => item.code);
    expect(codes).toContain("expandable-segment");
    expect(codes).not.toContain("user-directory");
    expect(codes).not.toContain("hijack-order");
  });

  it("R22 appends extraUserDirs on top of environment-derived roots", async () => {
    const report = await inspectPathValue("win32", "D:\\Tools\\bin;C:\\Windows\\system32", {
      statPath: async () => ({ isDirectory: () => true, mode: 0o755 }),
      homeDir: "C:\\Users\\alice",
      env: { TEMP: "C:\\Users\\alice\\AppData\\Local\\Temp" },
      extraUserDirs: ["D:\\Tools", "", "D:\\Tools"],
    });
    expect(report.risk).toBe("high");
    expect(report.findings.map((item) => item.code)).toEqual(
      expect.arrayContaining(["user-directory", "hijack-order"]),
    );
  });

  it("R22 service combines configured and per-call extra user roots", async () => {
    const dataDir = await tempDir("dsh-env-r22-");
    const deps = writeDeps(dataDir, {
      readWindows: vi.fn(async () => ({ Path: "D:\\Tools\\bin;C:\\Windows\\system32" })),
    });
    const configured = new EnvSystemService(
      new Context(),
      { ...config, pathUserDirs: ["D:\\Tools"] },
      deps,
    );
    const fromConfig = await configured.safetyReport();
    expect(fromConfig.risk).toBe("high");
    expect(fromConfig.paths[0]!.findings.map((item) => item.code)).toContain("user-directory");

    const plain = new EnvSystemService(new Context(), config, deps);
    expect((await plain.safetyReport()).risk).toBe("ok");
    const perCall = await plain.safetyReport({
      extraUserDirs: [" ", "D:\\Tools", "D:\\Tools", 7 as unknown as string],
    });
    expect(perCall.risk).toBe("high");
    expect(perCall.paths[0]!.findings.map((item) => item.code)).toContain("user-directory");
  });
});

describe("R19 conditional lock release and reclaim eviction", () => {
  it("releases only a token whose nonce still matches", async () => {
    const dataDir = await tempDir("dsh-env-r19-release-");
    const path = join(dataDir, "token.lock");
    await writeFile(path, JSON.stringify({ pid: process.pid, at: Date.now(), nonce: "mine" }));
    await expect(releaseOwnedFile(path, "other")).resolves.toBe(false);
    expect(existsSync(path)).toBe(true);
    await expect(releaseOwnedFile(path, "mine")).resolves.toBe(true);
    expect(existsSync(path)).toBe(false);
    await expect(releaseOwnedFile(path, "mine")).resolves.toBe(false);
  });

  it("restores a fresh token when replacement races with stale eviction", async () => {
    const dataDir = await tempDir("dsh-env-r19-race-");
    const path = join(dataDir, "scope.lock");
    const stale = JSON.stringify({ pid: 2_147_483_647, at: Date.now() - 60_000, nonce: "stale" });
    const fresh = JSON.stringify({ pid: process.pid, at: Date.now(), nonce: "fresh" });
    await writeFile(path, stale);
    const outcome = await evictAbandonedFile(path, async (observation) => {
      if (observation.kind === "payload" && observation.payload.nonce === "stale") {
        // Simulate a new writer replacing the stale lock after it was observed.
        await writeFile(path, fresh);
        return true;
      }
      return false;
    });
    expect(outcome).toBe("busy");
    expect(JSON.parse(await readFile(path, "utf8")).nonce).toBe("fresh");
    expect((await readdir(dataDir)).filter((name) => name.includes(".evict"))).toEqual([]);
  });

  it("evicts a truly abandoned token without leaving quarantine files behind", async () => {
    const dataDir = await tempDir("dsh-env-r19-evict-");
    const path = scopeLockPath(dataDir, "user");
    const reclaim = scopeReclaimPath(dataDir, "user");
    await mkdir(join(dataDir, "os-locks"), { recursive: true });
    await writeFile(path, JSON.stringify({ pid: 2_147_483_647, at: Date.now(), nonce: "dead" }));
    await writeFile(reclaim, "{truncated");
    const old = new Date(Date.now() - 60_000);
    await utimes(reclaim, old, old);
    await expect(
      withScopeLock(dataDir, "user", async () => "recovered", { timeoutMs: 400, retryMs: 10 }),
    ).resolves.toBe("recovered");
    expect(await readdir(join(dataDir, "os-locks"))).toEqual([]);
  });
});

describe("R20 snapshot record read hardening", () => {
  it("tightens an existing permissive snapshot directory on POSIX", async () => {
    if (process.platform === "win32") return;
    const dataDir = await tempDir("dsh-env-r20-dir-");
    const dir = snapshotDir(dataDir);
    await mkdir(dir, { recursive: true, mode: 0o755 });
    await chmod(dir, 0o755);
    await loadOrCreateSnapshotKey(dataDir);
    expect((await stat(dir)).mode & 0o077).toBe(0);
  });

  it("rejects an oversized snapshot key file", async () => {
    const dataDir = await tempDir("dsh-env-r20-key-");
    await mkdir(snapshotDir(dataDir), { recursive: true });
    await writeFile(snapshotKeyPath(dataDir), "x".repeat(5_000));
    await expect(loadOrCreateSnapshotKey(dataDir)).rejects.toThrow(/snapshot key file is corrupt/);
  });

  it("ignores oversized and non-regular snapshot records", async () => {
    const dataDir = await tempDir("dsh-env-r20-record-");
    await writeOsSnapshot(dataDir, {
      scope: "user",
      platform: "win32",
      before: { FOO: "1" },
      changes: { set: ["FOO"], unset: [] },
    });
    const record = join(snapshotDir(dataDir), snapshotFileName("user", 1));
    await writeFile(record, "x".repeat(MAX_SNAPSHOT_BYTES + 1));
    expect(await listOsSnapshots(dataDir, "user")).toEqual([]);
    expect(await readOsSnapshot(dataDir, "user", 1)).toBeUndefined();
    await rm(record, { force: true });
    await mkdir(record, { recursive: true });
    expect(await listOsSnapshots(dataDir, "user")).toEqual([]);
    expect(await readOsSnapshot(dataDir, "user", 1)).toBeUndefined();
  });

  it("rejects symlinked snapshot files and snapshot directories on POSIX", async () => {
    if (process.platform === "win32") return;
    const dataDir = await tempDir("dsh-env-r20-link-");
    await writeOsSnapshot(dataDir, {
      scope: "user",
      platform: "linux",
      before: { FOO: "1" },
      changes: { set: ["FOO"], unset: [] },
    });
    const dir = snapshotDir(dataDir);
    const record = join(dir, snapshotFileName("user", 1));
    const outside = join(dataDir, "outside.json");
    await rename(record, outside);
    await symlink(outside, record);
    expect(await listOsSnapshots(dataDir, "user")).toEqual([]);
    expect(await readOsSnapshot(dataDir, "user", 1)).toBeUndefined();

    const linkedData = await tempDir("dsh-env-r20-dirlink-");
    await symlink(dir, snapshotDir(linkedData));
    expect(await listOsSnapshots(linkedData, "user")).toEqual([]);
    expect(await readOsSnapshot(linkedData, "user", 1)).toBeUndefined();
  });
});
