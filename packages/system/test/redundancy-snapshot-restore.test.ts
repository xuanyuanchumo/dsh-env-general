import { existsSync } from "node:fs";
import { chmod, mkdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";

import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { ErrorCode } from "dsh-env-core";
import {
  EnvSystemService,
  MAX_SNAPSHOT_BYTES,
  listOsSnapshots,
  loadOrCreateSnapshotKey,
  planOsRestore,
  readOsSnapshot,
  scopeLockPath,
  snapshotDir,
  snapshotFileName,
  snapshotKeyPath,
  writeOsSnapshot,
  type OsSnapshotRecord,
} from "../src/index.js";
import { cleanupRedundancy, config, tempDir, writeDeps } from "./redundancy-support.js";

afterEach(cleanupRedundancy);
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
