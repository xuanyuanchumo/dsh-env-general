import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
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
  guardSystemWrite,
  inspectPathValue,
  listOsSnapshots,
  parseOsSnapshot,
  posixProfilePath,
  pruneOsSnapshots,
  readLatestOsSnapshot,
  readOsSnapshot,
  readPosix,
  scopeLockPath,
  snapshotDir,
  snapshotFileName,
  syncSystemScope,
  withScopeLock,
  writeOsSnapshot,
  writePosixProfiles,
  type EnvSystemDeps,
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
      version: 1,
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
