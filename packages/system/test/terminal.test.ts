import { describe, expect, it } from "vitest";
import {
  countPathSegments,
  detectTerminalShells,
  inspectManagedBlock,
  inspectTerminalProfiles,
  sampleShellCandidates,
  terminalInventory,
} from "../src/terminal.js";

const lower = (value: string) => value.toLowerCase();

describe("detectTerminalShells", () => {
  it("detects Windows shells from known paths, PATH and an inferred Git root", async () => {
    const env: NodeJS.ProcessEnv = {
      ProgramFiles: "C:\\Program Files",
      "ProgramFiles(x86)": "C:\\Program Files (x86)",
      SystemRoot: "C:\\Windows",
      LOCALAPPDATA: "C:\\Users\\Test\\AppData\\Local",
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
      PATH: "C:\\Tools;C:\\CustomGit\\cmd;C:\\Windows\\System32",
    };
    const present = new Set(
      [
        "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
        "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        "C:\\Program Files\\Git\\bin\\bash.exe",
        "C:\\Users\\Test\\AppData\\Local\\Programs\\Git\\usr\\bin\\bash.exe",
        "C:\\Windows\\System32\\bash.exe",
        "C:\\Windows\\System32\\cmd.exe",
        "C:\\Tools\\pwsh.exe",
        "C:\\CustomGit\\cmd\\git.exe",
        "C:\\CustomGit\\bin\\bash.exe",
      ].map(lower),
    );
    const shells = await detectTerminalShells({
      platform: "win32",
      env,
      home: "C:\\Users\\Test",
      exists: async (file) => present.has(lower(file)),
    });
    expect(shells.map((row) => row.kind).sort()).toEqual(
      [
        "cmd",
        "git-bash",
        "git-bash",
        "git-bash",
        "pwsh",
        "pwsh",
        "windows-powershell",
        "wsl",
      ].sort(),
    );
    expect(new Set(shells.map((row) => row.id)).size).toBe(shells.length);
    expect(shells.find((row) => row.path === "C:\\Tools\\pwsh.exe")).toMatchObject({
      kind: "pwsh",
      source: "path",
      sampleCapable: true,
    });
    expect(shells.find((row) => row.kind === "wsl")).toMatchObject({ sampleCapable: false });
    expect(shells.find((row) => row.kind === "cmd")).toMatchObject({ sampleCapable: false });
    expect(shells.find((row) => row.kind === "git-bash")).toMatchObject({ sampleCapable: false });
    expect(shells.find((row) => row.kind === "windows-powershell")).toMatchObject({
      sampleCapable: true,
    });
  });

  it("deduplicates PATH and known-path hits for the same binary", async () => {
    const shells = await detectTerminalShells({
      platform: "win32",
      home: "C:\\Users\\Test",
      env: {
        ProgramFiles: "C:\\Program Files",
        SystemRoot: "C:\\Windows",
        PATH: "C:\\Program Files\\PowerShell\\7;C:\\Program Files\\PowerShell\\7\\",
      },
      exists: async (file) => lower(file) === lower("C:\\Program Files\\PowerShell\\7\\pwsh.exe"),
    });
    expect(shells.filter((row) => row.kind === "pwsh")).toHaveLength(1);
    expect(shells[0]?.source).toBe("known-path");
  });

  it("detects POSIX shells with one binary per family and keeps a login-shell entry", async () => {
    const present = new Set(["/bin/bash", "/usr/bin/zsh", "/opt/bin/fish", "/usr/bin/sh"]);
    const shells = await detectTerminalShells({
      platform: "linux",
      env: { SHELL: "/opt/bin/fish", PATH: "" },
      exists: async (file) => present.has(file),
    });
    expect(shells.map((row) => row.kind).sort()).toEqual(["bash", "fish", "sh", "zsh"]);
    expect(shells.filter((row) => row.kind === "bash")).toHaveLength(1);
    const login = shells.find((row) => row.source === "env-shell");
    expect(login).toMatchObject({
      kind: "fish",
      path: "/opt/bin/fish",
      label: "fish (login shell)",
      sampleCapable: false,
    });
    expect(shells.filter((row) => row.kind === "fish")).toHaveLength(1);
    expect(shells.find((row) => row.kind === "bash")).toMatchObject({ sampleCapable: true });
  });

  it("marks an allowlisted login shell as sample capable and ignores unknown SHELL binaries", async () => {
    const present = new Set(["/bin/zsh", "/opt/weird/fish", "/opt/weird/customsh"]);
    const shells = await detectTerminalShells({
      platform: "linux",
      env: { SHELL: "/opt/weird/customsh" },
      exists: async (file) => present.has(file),
    });
    expect(shells.map((row) => row.kind)).toEqual(["zsh"]);
    expect(shells[0]).toMatchObject({ source: "known-path", sampleCapable: true });
    const login = await detectTerminalShells({
      platform: "linux",
      env: { SHELL: "/opt/weird/fish" },
      exists: async (file) => present.has(file),
    });
    expect(login.find((row) => row.source === "env-shell")).toMatchObject({
      kind: "fish",
      sampleCapable: false,
    });
    expect(sampleShellCandidates("linux")).toContain("/bin/bash");
  });
});

describe("inspectManagedBlock", () => {
  it("counts assignments inside the managed markers without exposing values", () => {
    const text = [
      "export OUTSIDE=1",
      "# >>> dsh-env-general >>>",
      "# comment",
      "export A=1",
      "B=2",
      "$env:C = '3'",
      "Set-Item -Path Env:D -Value 4",
      "set -x E 5",
      "echo ignored",
      "# <<< dsh-env-general <<<",
      "export LATE=1",
    ].join("\n");
    expect(inspectManagedBlock(text)).toEqual({ managed: true, managedKeys: 5 });
  });

  it("returns unmanaged for missing or reversed markers", () => {
    expect(inspectManagedBlock("export A=1")).toEqual({ managed: false, managedKeys: 0 });
    expect(
      inspectManagedBlock("# <<< dsh-env-general <<<\nexport A=1\n# >>> dsh-env-general >>>"),
    ).toEqual({ managed: false, managedKeys: 0 });
  });
});

describe("inspectTerminalProfiles", () => {
  it("keeps ~/.profile on POSIX even when absent and reports managed metadata", async () => {
    const home = "/home/tester";
    const files = new Map<string, string>([
      [
        `${home}/.bashrc`,
        "export A=1\n# >>> dsh-env-general >>>\nexport MANAGED=1\n# <<< dsh-env-general <<<\n",
      ],
      [`${home}/.config/fish/config.fish`, "set -gx FISH 1\n"],
    ]);
    const profiles = await inspectTerminalProfiles({
      platform: "linux",
      home,
      env: {},
      exists: async (file) => files.has(file) || file === `${home}/.bashrc`,
      readText: async (file) => files.get(file) ?? "",
    });
    expect(
      profiles.map((row) => [row.path, row.group, row.exists, row.managed, row.managedKeys]),
    ).toEqual([
      [`${home}/.profile`, "profile", false, false, 0],
      [`${home}/.bashrc`, "bash", true, true, 1],
      [`${home}/.config/fish/config.fish`, "fish", true, false, 0],
    ]);
    for (const row of profiles) {
      expect(row.writable).toBe(true);
      expect(row).not.toHaveProperty("values");
    }
  });

  it("reports unreadable profiles with a reason and no managed state", async () => {
    const home = "/home/tester";
    const profiles = await inspectTerminalProfiles({
      platform: "linux",
      home,
      exists: async (file) => file === `${home}/.zshrc`,
      readText: async () => {
        throw new Error("permission denied");
      },
    });
    expect(profiles.find((row) => row.path === `${home}/.zshrc`)).toMatchObject({
      exists: true,
      readable: false,
      managed: false,
      reason: "permission denied",
    });
  });

  it("marks Windows profiles read-only and only lists those that exist", async () => {
    const home = "C:\\Users\\Test";
    const env: NodeJS.ProcessEnv = { USERPROFILE: home };
    const pwshProfile = "C:\\Users\\Test\\Documents\\PowerShell\\profile.ps1";
    const legacyProfile = "C:\\Users\\Test\\Documents\\WindowsPowerShell\\profile.ps1";
    const files = new Map<string, string>([
      [pwshProfile, "# >>> dsh-env-general >>>\n$env:X = '1'\n# <<< dsh-env-general <<<\n"],
      [legacyProfile, "Write-Host hi\n"],
    ]);
    const profiles = await inspectTerminalProfiles({
      platform: "win32",
      home,
      env,
      exists: async (file) => files.has(file),
      readText: async (file) => files.get(file) ?? "",
    });
    expect(profiles.map((row) => [row.group, row.path, row.managed])).toEqual([
      ["windows-powershell", legacyProfile, false],
      ["powershell-7", pwshProfile, true],
    ]);
    expect(profiles.every((row) => row.writable === false)).toBe(true);
    expect(profiles.find((row) => row.managed)?.managedKeys).toBe(1);
  });
});

describe("terminal helpers", () => {
  it("returns shells and profiles together and exposes Windows sample candidates", async () => {
    const inventory = await terminalInventory({
      platform: "linux",
      home: "/home/tester",
      env: { SHELL: "/bin/bash" },
      exists: async (file) => file === "/bin/bash",
      readText: async () => "",
    });
    expect(inventory.shells.some((row) => row.kind === "bash")).toBe(true);
    expect(inventory.profiles).toHaveLength(1);
    expect(
      sampleShellCandidates("win32", { ProgramFiles: "D:\\Program Files", SystemRoot: "C:\\WIN" }),
    ).toContain("D:\\Program Files\\PowerShell\\7\\pwsh.exe");
  });

  it("counts non-empty PATH segments with platform separators", () => {
    expect(countPathSegments("", false)).toBe(0);
    expect(countPathSegments("/usr/bin::/bin: ", false)).toBe(2);
    expect(countPathSegments("C:\\A;;D:\\B;", true)).toBe(2);
  });
});
