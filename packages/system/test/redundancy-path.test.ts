import { chmod, mkdir, readFile, stat, symlink, writeFile } from "node:fs/promises";

import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { ErrorCode } from "dsh-env-core";
import {
  EnvSystemService,
  guardSystemWrite,
  inspectPathValue,
  readPosix,
  writePosixProfiles,
} from "../src/index.js";
import { cleanupRedundancy, config, tempDir, writeDeps } from "./redundancy-support.js";

afterEach(cleanupRedundancy);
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
