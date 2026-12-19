import { describe, expect, it, vi } from "vitest";

import { ErrorCode } from "dsh-env-core";
import {
  POWERSHELL_SAMPLE_COMMAND,
  SHELL_SAMPLE_CANDIDATES,
  SHELL_SAMPLE_COMMAND,
  parseShellSample,
  runShellCommand,
  sampleShellEnvironment,
  shellSampleArgs,
  shellSampleChildEnv,
  windowsShellSampleCandidates,
} from "../src/shell-sample.js";
import { readOsDomains } from "../src/domains.js";

describe("shell sample parsing", () => {
  it("keeps well-formed NUL entries and skips malformed ones", () => {
    const parsed = parseShellSample("A=1\0B=two=2\0bad\0=empty\0not-ok=3\0\0C=\0");
    expect(parsed).toEqual({ values: { A: "1", B: "two=2", C: "" }, truncated: false });
  });

  it("drops a UTF-8 BOM emitted by Windows PowerShell", () => {
    expect(parseShellSample("\uFEFFPath=C:\\Windows\\System32\0").values).toEqual({
      Path: "C:\\Windows\\System32",
    });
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

  it("uses fixed profile-free PowerShell arguments with a minimal child env", async () => {
    const run = vi.fn(async () => ({ stdout: "Path=C:\\Windows\\System32\0CUSTOM=yes\0" }));
    const pwsh = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
    const sampled = await sampleShellEnvironment({
      platform: "win32",
      resolveShell: async () => pwsh,
      run,
    });
    expect(sampled).toEqual({
      shell: pwsh,
      values: { Path: "C:\\Windows\\System32", CUSTOM: "yes" },
      truncated: false,
    });
    const [file, args, options] = run.mock.calls[0]!;
    expect(file).toBe(pwsh);
    expect(args).toEqual(shellSampleArgs(pwsh));
    expect(args).toEqual([
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      POWERSHELL_SAMPLE_COMMAND,
    ]);
    expect(options.env).not.toHaveProperty("SECRET");
    expect(options.env).not.toHaveProperty("TERM");
    const root = process.env.SystemRoot ?? process.env.WINDIR ?? "C:\\Windows";
    expect(options.env.PATH).toBe(`${root}\\System32;${root}`);
  });

  it("builds a minimal child environment with deterministic fallbacks", () => {
    expect(shellSampleChildEnv("win32", "C:\\Program Files\\PowerShell\\7\\pwsh.exe", {})).toEqual({
      SystemRoot: "C:\\Windows",
      WINDIR: "C:\\Windows",
      SystemDrive: "C:",
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
      USERPROFILE: "C:\\",
      HOME: "C:\\",
      TEMP: "C:\\Windows\\Temp",
      TMP: "C:\\Windows\\Temp",
      PATH: "C:\\Windows\\System32;C:\\Windows",
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
    });
    expect(
      shellSampleChildEnv(
        "win32",
        "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        {
          WINDIR: "D:\\Windows",
          HOME: "D:\\me",
          TMP: "D:\\tmp",
          ComSpec: "D:\\cmd.exe",
          SystemDrive: "D:",
        },
      ),
    ).toMatchObject({
      SystemRoot: "D:\\Windows",
      USERPROFILE: "D:\\me",
      TEMP: "D:\\Windows\\Temp",
      TMP: "D:\\tmp",
      ComSpec: "D:\\cmd.exe",
      SystemDrive: "D:",
    });
    expect(shellSampleChildEnv("linux", "/bin/bash", { HOME: "/home/me" })).toEqual({
      HOME: "/home/me",
      PATH: "/usr/local/bin:/usr/bin:/bin",
      TERM: "dumb",
      LANG: "C",
    });
    expect(shellSampleChildEnv("win32", "D:\\Git\\bin\\bash.exe", {})).toMatchObject({
      HOME: "/",
      TERM: "dumb",
    });
  });

  it("keeps the Windows PowerShell login sample opt-in", () => {
    expect(
      shellSampleArgs("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "login"),
    ).toEqual(["-NoLogo", "-NonInteractive", "-Command", POWERSHELL_SAMPLE_COMMAND]);
  });

  it("lists absolute Windows PowerShell candidates in resolution order", () => {
    const candidates = windowsShellSampleCandidates({
      ProgramFiles: "D:\\Program Files",
      "ProgramFiles(x86)": "D:\\Program Files (x86)",
      SystemRoot: "D:\\Windows",
    });
    expect(candidates).toEqual([
      "D:\\Program Files\\PowerShell\\7\\pwsh.exe",
      "D:\\Program Files\\PowerShell\\7-preview\\pwsh.exe",
      "D:\\Program Files (x86)\\PowerShell\\7\\pwsh.exe",
      "D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    ]);
    expect(windowsShellSampleCandidates({}).every((file) => file.startsWith("C:\\"))).toBe(true);
  });

  it("reports a missing allowlisted shell on Windows", async () => {
    await expect(
      sampleShellEnvironment({ platform: "win32", resolveShell: async () => undefined }),
    ).rejects.toMatchObject({ code: ErrorCode.providerFailed });
  });

  it("reports a missing allowlisted shell", async () => {
    await expect(
      sampleShellEnvironment({ platform: "linux", resolveShell: async () => undefined }),
    ).rejects.toMatchObject({ code: ErrorCode.providerFailed });
  });

  // Cold PowerShell start on a busy CI/coverage run can exceed the production
  // 2 s bound; the smoke test opts into a wider bound so it asserts real output
  // instead of failing on host startup jitter (the 2 s default is covered above).
  it("samples the host shell when available, otherwise reports a provider error", async () => {
    if (process.platform === "win32") {
      const sampled = await sampleShellEnvironment({ platform: "win32", timeoutMs: 10_000 });
      const pathKey = Object.keys(sampled.values).find((key) => key.toLowerCase() === "path");
      expect(pathKey).toBeTruthy();
      expect(sampled.values[pathKey!]).toBeTruthy();
      return;
    }
    const sampled = await sampleShellEnvironment({ platform: "linux", timeoutMs: 10_000 });
    expect(typeof sampled.values.PATH).toBe("string");
    expect(sampled.values.PATH).toBeTruthy();
  }, 20_000);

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
