import { describe, expect, it, vi } from "vitest";

import { ErrorCode } from "dsh-env-core";
import {
  SHELL_SAMPLE_CANDIDATES,
  SHELL_SAMPLE_COMMAND,
  parseShellSample,
  runShellCommand,
  sampleShellEnvironment,
  shellSampleArgs,
} from "../src/shell-sample.js";
import { readOsDomains } from "../src/domains.js";

describe("shell sample parsing", () => {
  it("keeps well-formed NUL entries and skips malformed ones", () => {
    const parsed = parseShellSample("A=1\0B=two=2\0bad\0=empty\0not-ok=3\0\0C=\0");
    expect(parsed).toEqual({ values: { A: "1", B: "two=2", C: "" }, truncated: false });
  });

  it("stops at the entry cap and reports truncation", () => {
    const parsed = parseShellSample("A=1\0B=2\0C=3\0", 2);
    expect(parsed).toEqual({ values: { A: "1", B: "2" }, truncated: true });
  });
});

describe("shell sampling", () => {
  it("runs the fixed command with a minimal environment", async () => {
    const run = vi.fn(async () => ({ stdout: "PATH=/bin\0FROM_RC=yes\0" }));
    const sampled = await sampleShellEnvironment({
      platform: "linux",
      resolveShell: async () => "/bin/bash",
      run,
    });
    expect(sampled).toEqual({
      shell: "/bin/bash",
      values: { PATH: "/bin", FROM_RC: "yes" },
      truncated: false,
    });
    const [file, args, options] = run.mock.calls[0]!;
    expect(file).toBe("/bin/bash");
    expect(args).toEqual(shellSampleArgs("/bin/bash"));
    expect(args).toEqual(["--noprofile", "--norc", "-c", SHELL_SAMPLE_COMMAND]);
    expect(options.timeout).toBe(2000);
    expect(options.maxBuffer).toBe(256 * 1024);
    expect(options.env).not.toHaveProperty("SECRET");
    expect(options.env.TERM).toBe("dumb");
  });

  it("keeps rc execution opt-in and covers zsh/fish argument shapes", () => {
    expect(shellSampleArgs("/bin/bash", "login")).toEqual(["-lc", SHELL_SAMPLE_COMMAND]);
    expect(shellSampleArgs("/bin/zsh", "clean")).toEqual(["-f", "-c", SHELL_SAMPLE_COMMAND]);
    expect(shellSampleArgs("/usr/bin/fish", "clean")).toEqual([
      "--no-config",
      "-c",
      SHELL_SAMPLE_COMMAND,
    ]);
    expect(shellSampleArgs("/usr/bin/fish", "login")).toEqual(["-l", "-c", SHELL_SAMPLE_COMMAND]);
  });

  it("rejects Windows before resolving a shell", async () => {
    const resolveShell = vi.fn(async () => "/bin/bash");
    await expect(sampleShellEnvironment({ platform: "win32", resolveShell })).rejects.toMatchObject(
      { code: ErrorCode.providerFailed },
    );
    expect(resolveShell).not.toHaveBeenCalled();
  });

  it("reports a missing allowlisted shell", async () => {
    await expect(
      sampleShellEnvironment({ platform: "linux", resolveShell: async () => undefined }),
    ).rejects.toMatchObject({ code: ErrorCode.providerFailed });
  });

  it("samples the host shell when available, otherwise reports a provider error", async () => {
    if (process.platform === "win32") {
      // On Windows none of the absolute POSIX candidates exist, so the default
      // resolver returns undefined without invoking any process.
      await expect(sampleShellEnvironment({ platform: "linux" })).rejects.toMatchObject({
        code: ErrorCode.providerFailed,
      });
      return;
    }
    const sampled = await sampleShellEnvironment({ platform: "linux" });
    expect(typeof sampled.values.PATH).toBe("string");
    expect(sampled.values.PATH).toBeTruthy();
  });

  it("runs one real bounded child process", async () => {
    const result = await runShellCommand(
      process.execPath,
      ["-e", "process.stdout.write('A=1\\0')"],
      { timeout: 5_000, maxBuffer: 1_024, env: {} },
    );
    expect(result.stdout).toBe("A=1\0");
  });

  it("wraps runner failures", async () => {
    await expect(
      sampleShellEnvironment({
        platform: "linux",
        resolveShell: async () => "/bin/sh",
        run: async () => {
          throw new Error("timed out");
        },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.providerFailed });
  });

  it("lists only absolute candidates", () => {
    expect(SHELL_SAMPLE_CANDIDATES.every((file) => file.startsWith("/"))).toBe(true);
  });
});

describe("shell domain sampling", () => {
  it("uses the sampled values when provided", async () => {
    const rows = await readOsDomains(["shell"], {
      platform: "linux",
      sampleShell: async () => ({
        files: ["/bin/bash"],
        values: { FROM_RC: "yes" },
        unresolved: [],
      }),
      readShell: async () => ({ files: [], values: {}, unresolved: [] }),
    });
    expect(rows[0]).toMatchObject({
      available: true,
      values: { FROM_RC: "yes" },
      source: "实时采样 /bin/bash",
    });
  });

  it("falls back to profile parsing and explains the sample failure", async () => {
    const rows = await readOsDomains(["shell"], {
      platform: "linux",
      sampleShell: async () => {
        throw new Error("no shell");
      },
      readShell: async () => ({
        files: ["/home/u/.profile"],
        values: { STATIC: "1" },
        unresolved: [],
      }),
    });
    expect(rows[0]?.values).toEqual({ STATIC: "1" });
    expect(rows[0]?.source).toContain("回退配置文件");
  });
});
