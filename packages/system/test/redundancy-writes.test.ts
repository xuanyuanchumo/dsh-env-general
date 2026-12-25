import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { ErrorCode } from "dsh-env-core";
import {
  EnvSystemService,
  guardSystemWrite,
  listOsSnapshots,
  posixProfilePath,
  readLatestOsSnapshot,
  readPosix,
  scopeLockPath,
  syncSystemScope,
  writePosixProfiles,
} from "../src/index.js";
import { cleanupRedundancy, config, delay, tempDir, writeDeps } from "./redundancy-support.js";

afterEach(cleanupRedundancy);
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
