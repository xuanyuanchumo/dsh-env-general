import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  EnvSystemService,
  mergeDomains,
  parsePowerShellProfile,
  parseShellProfile,
  powershellProfileFiles,
  readOsDomains,
  readShellProfiles,
  readWindowsShellProfiles,
  shellProfileFiles,
  type EnvSystemDeps,
} from "../src/index.js";

const config = {
  allowSystemWrite: false,
  pathLedger: true,
  protectCriticalKeys: true,
  sanitizeEnv: true,
};
const temps: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "dsh-env-domains-"));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    temps
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

describe("shell profile parsing", () => {
  it("reads export, bare and fish assignments at column zero", () => {
    const parsed = parseShellProfile(
      [
        "# comment",
        "export JAVA_HOME=/opt/jdk",
        "MAVEN_OPTS='-Xmx1g'",
        'set -gx EDITOR "vim"',
        "set -x GOPATH /home/me/go",
        "  export INDENTED=skip",
        "if [ -d /opt/x ]; then",
        "  export INSIDE=skip",
        "fi",
      ].join("\n"),
    );
    expect(parsed.values).toEqual({
      JAVA_HOME: "/opt/jdk",
      MAVEN_OPTS: "-Xmx1g",
      EDITOR: "vim",
      GOPATH: "/home/me/go",
    });
    expect(parsed.unresolved).toEqual([]);
  });

  it("keeps expansions verbatim and marks them unresolved", () => {
    const parsed = parseShellProfile(
      [
        'export PATH="$HOME/bin:$PATH"',
        "export NODE_OPTIONS=$(npx flags)",
        "export LITERAL=a#b",
      ].join("\n"),
    );
    expect(parsed.values.PATH).toBe("$HOME/bin:$PATH");
    expect(parsed.unresolved).toEqual(["PATH", "NODE_OPTIONS"]);
    // A `#` only starts a comment after whitespace.
    expect(parsed.values.LITERAL).toBe("a#b");
    expect(parsed.values.NODE_OPTIONS).toBe("$(npx flags)");
  });

  it("strips trailing comments from unquoted values and ignores empty ones", () => {
    const parsed = parseShellProfile("export A=1 # note\nexport B=\nexport C='x # y'");
    expect(parsed.values).toEqual({ A: "1", C: "x # y" });
  });

  it("clears the unresolved mark when a later line wins with a literal", () => {
    const parsed = parseShellProfile("export PATH=$PATH:/a\nexport PATH=/b");
    expect(parsed.values.PATH).toBe("/b");
    expect(parsed.unresolved).toEqual([]);
  });
});

describe("PowerShell profile parsing", () => {
  it("reads unconditional $env and Set-Item assignments at column zero", () => {
    const parsed = parsePowerShellProfile(
      [
        "\uFEFF# comment",
        "$env:JAVA_HOME = 'C:\\Program Files\\Java\\jdk-25'",
        '$env:MAVEN_OPTS = "-Xmx1g" # note',
        "Set-Item -Path Env:EDITOR -Value 'code'",
        "set-item -path 'Env:GRADLE_HOME' -value 'C:\\gradle'",
        "$env:LITERAL_DOLLAR = '$HOME'",
        '  $env:INDENTED = "skip"',
        'if ($true) { $env:ONE_LINE = "skip" }',
        "$env:EMPTY = ''",
      ].join("\r\n"),
    );
    expect(parsed.values).toEqual({
      JAVA_HOME: "C:\\Program Files\\Java\\jdk-25",
      MAVEN_OPTS: "-Xmx1g",
      EDITOR: "code",
      GRADLE_HOME: "C:\\gradle",
      LITERAL_DOLLAR: "$HOME",
    });
    expect(parsed.unresolved).toEqual([]);
  });

  it("marks expansion values unresolved and clears them on a later literal", () => {
    const parsed = parsePowerShellProfile(
      [
        '$env:PATH = "$env:JAVA_HOME\\bin;$env:PATH"',
        "$env:TOOL = (Get-Command node).Source",
        '$env:JAVA_HOME = "C:\\jdk"',
        '$env:ESCAPED = "`$literal"',
      ].join("\n"),
    );
    expect(parsed.values.PATH).toBe("$env:JAVA_HOME\\bin;$env:PATH");
    expect(parsed.values.TOOL).toBe("(Get-Command node).Source");
    expect(parsed.values.JAVA_HOME).toBe("C:\\jdk");
    expect(parsed.values.ESCAPED).toBe("$literal");
    expect(parsed.unresolved).toEqual(["PATH", "TOOL"]);
  });

  it("handles doubled quotes, trailing comments and malformed values", () => {
    expect(
      parsePowerShellProfile(
        [
          "$env:QUOTE = 'it''s' # comment",
          '$env:TEXT = "say ""hi"""',
          "$env:BROKEN = 'unterminated",
          '$env:BROKEN_DOUBLE = "unterminated',
          "$env:TRAILING = 'value' extra",
          "PATH_LOOKALIKE = 'ignored'",
        ].join("\n"),
      ),
    ).toEqual({ values: { QUOTE: "it's", TEXT: 'say "hi"' }, unresolved: [] });
  });
});

describe("Windows shell profile inventory", () => {
  it("lists PowerShell 7 and Windows PowerShell candidates with pwsh last", () => {
    const home = join(tmpdir(), "dsh-env-ps-home");
    const oneDrive = join(tmpdir(), "dsh-env-ps-onedrive");
    const files = powershellProfileFiles(home, { OneDrive: oneDrive });
    const pwsh7 = join(home, "Documents", "PowerShell", "Microsoft.PowerShell_profile.ps1");
    const ps51 = join(home, "Documents", "WindowsPowerShell", "Microsoft.PowerShell_profile.ps1");
    expect(files).toContain(pwsh7);
    expect(files).toContain(ps51);
    expect(files).toContain(join(oneDrive, "Documents", "PowerShell", "profile.ps1"));
    expect(files.indexOf(join(home, "Documents", "WindowsPowerShell", "profile.ps1"))).toBeLessThan(
      files.indexOf(join(home, "Documents", "PowerShell", "profile.ps1")),
    );
    expect(new Set(files).size).toBe(files.length);
  });

  it("merges Git Bash rc files and PowerShell profiles with pwsh 7 winning", async () => {
    const home = await tempDir();
    await writeFile(join(home, ".bashrc"), "export EDITOR=bash\nexport BASH_ONLY=1\n");
    const ps51 = join(home, "Documents", "WindowsPowerShell");
    const pwsh7 = join(home, "Documents", "PowerShell");
    await mkdir(ps51, { recursive: true });
    await mkdir(pwsh7, { recursive: true });
    await writeFile(join(ps51, "Microsoft.PowerShell_profile.ps1"), "$env:EDITOR = 'ps51'\n");
    await writeFile(join(pwsh7, "profile.ps1"), '$env:PATH = "$env:JAVA_HOME\\bin;$env:PATH"\n');
    await writeFile(
      join(pwsh7, "Microsoft.PowerShell_profile.ps1"),
      "$env:EDITOR = 'pwsh7'\n$env:PATH = 'C:\\jdk\\bin;C:\\Windows'\n",
    );

    const read = await readWindowsShellProfiles(home, {});
    expect(read.values).toEqual({
      EDITOR: "pwsh7",
      BASH_ONLY: "1",
      PATH: "C:\\jdk\\bin;C:\\Windows",
    });
    expect(read.unresolved).toEqual([]);
    expect(read.files).toHaveLength(4);
    expect(read.files[0]).toBe(join(home, ".bashrc"));
    expect(read.files.at(-1)).toBe(join(pwsh7, "Microsoft.PowerShell_profile.ps1"));
  });

  it("keeps unresolved keys when a later profile still expands them", async () => {
    const home = await tempDir();
    const pwsh7 = join(home, "Documents", "PowerShell");
    await mkdir(pwsh7, { recursive: true });
    await writeFile(
      join(pwsh7, "Microsoft.PowerShell_profile.ps1"),
      '$env:PATH = "$env:JAVA_HOME\\bin;$env:PATH"\n',
    );
    const read = await readWindowsShellProfiles(home, {});
    expect(read.unresolved).toEqual(["PATH"]);
  });
});

describe("shell rc inventory", () => {
  it("reads every existing file in sourcing order with the last value winning", async () => {
    const home = await tempDir();
    await writeFile(join(home, ".profile"), "export A=profile\nexport B=profile\n");
    await writeFile(join(home, ".bashrc"), "export A=bashrc\n");
    const read = await readShellProfiles(shellProfileFiles(home));
    expect(read.files.map((file) => file.slice(home.length + 1).replaceAll("\\", "/"))).toEqual([
      ".profile",
      ".bashrc",
    ]);
    expect(read.values).toEqual({ A: "bashrc", B: "profile" });
    expect(read.unresolved).toEqual([]);
  });

  it("returns an empty inventory when no rc file exists", async () => {
    const home = await tempDir();
    const read = await readShellProfiles(shellProfileFiles(home));
    expect(read).toEqual({ files: [], values: {}, unresolved: [] });
  });

  it("tracks unresolved keys per file instead of leaking the previous mark", async () => {
    const home = await tempDir();
    await writeFile(join(home, ".profile"), "export PATH=$PATH:/a\n");
    await writeFile(join(home, ".zshrc"), "export PATH=/fixed\n");
    const read = await readShellProfiles(shellProfileFiles(home));
    expect(read.values.PATH).toBe("/fixed");
    expect(read.unresolved).toEqual([]);
  });
});

describe("OS domain inventory", () => {
  it("reads Windows registry domains and keeps volatile read-only", async () => {
    const readRegistry = vi.fn(async (scope: string) => {
      if (scope === "sys") throw new Error("Access is denied");
      return { [`${scope.toUpperCase()}_KEY`]: `${scope}-value` };
    });
    const domains = await readOsDomains(["process", "user", "sys", "volatile"], {
      platform: "win32",
      processEnv: { PROC: "1" },
      readRegistry: readRegistry as never,
      machineWritable: true,
      elevated: false,
    });
    const byId = new Map(domains.map((row) => [row.id, row]));
    expect(byId.get("process")).toMatchObject({ available: true, writable: false });
    expect(byId.get("process")?.values).toEqual({ PROC: "1" });
    expect(byId.get("user")).toMatchObject({ available: true, writable: true });
    expect(byId.get("sys")).toMatchObject({
      available: false,
      writable: false,
      reason: "Access is denied",
    });
    expect(byId.get("volatile")).toMatchObject({
      available: true,
      writable: false,
      source: "HKCU\\Volatile Environment",
    });
  });

  it("grants sys writes only with both the panel opt-in and elevation", async () => {
    const make = (machineWritable: boolean, elevated: boolean) =>
      readOsDomains(["sys"], {
        platform: "win32",
        readRegistry: async () => ({ PATH: "x" }),
        machineWritable,
        elevated,
      });
    expect((await make(true, true))[0]).toMatchObject({ available: true, writable: true });
    expect((await make(true, false))[0]).toMatchObject({ available: true, writable: false });
    expect((await make(false, true))[0]).toMatchObject({ available: true, writable: false });
  });

  it("reports POSIX-only domains and platform reasons", async () => {
    const domains = await readOsDomains(["user", "shell", "sys", "volatile"], {
      platform: "linux",
      readProfile: async () => ({ A: "profile" }),
      readShell: async () => ({ files: ["/home/me/.bashrc"], values: { B: "rc" }, unresolved: [] }),
    });
    const byId = new Map(domains.map((row) => [row.id, row]));
    expect(byId.get("user")).toMatchObject({
      available: true,
      writable: true,
      values: { A: "profile" },
    });
    expect(byId.get("shell")).toMatchObject({
      available: true,
      writable: false,
      values: { B: "rc" },
      source: "/home/me/.bashrc",
    });
    expect(byId.get("sys")?.available).toBe(false);
    expect(byId.get("volatile")?.available).toBe(false);
  });

  it("reads PowerShell and Git Bash profiles in the Windows shell domain", async () => {
    const domains = await readOsDomains(["shell"], {
      platform: "win32",
      readShell: async () => ({
        files: ["C:\\Users\\me\\Documents\\PowerShell\\Microsoft.PowerShell_profile.ps1"],
        values: { EDITOR: "code" },
        unresolved: ["PATH"],
      }),
    });
    expect(domains[0]).toMatchObject({
      id: "shell",
      available: true,
      writable: false,
      values: { EDITOR: "code" },
      unresolved: ["PATH"],
      source: "C:\\Users\\me\\Documents\\PowerShell\\Microsoft.PowerShell_profile.ps1",
    });
  });

  it("explains an empty Windows shell inventory without hiding the domain", async () => {
    const domains = await readOsDomains(["shell"], {
      platform: "win32",
      readShell: async () => ({ files: [], values: {}, unresolved: [] }),
    });
    expect(domains[0]).toMatchObject({
      available: true,
      writable: false,
      values: {},
      source: "未找到 PowerShell 或 shell 配置文件",
    });
  });

  it("isolates a failing profile read from the rest of the inventory", async () => {
    const domains = await readOsDomains(["user", "process"], {
      platform: "linux",
      processEnv: { A: "1" },
      readProfile: async () => {
        throw new Error("permission denied");
      },
    });
    expect(domains[0]).toMatchObject({ id: "user", available: false, reason: "permission denied" });
    expect(domains[1]).toMatchObject({ id: "process", available: true });
  });

  it("deduplicates requested domains and preserves request order", async () => {
    const domains = await readOsDomains(["volatile", "user", "user"], {
      platform: "win32",
      readRegistry: async () => ({}),
    });
    expect(domains.map((row) => row.id)).toEqual(["volatile", "user"]);
  });

  it("merges available domains with later rows winning", () => {
    const merged = mergeDomains([
      { id: "sys", available: true, writable: false, values: { A: "sys", B: "sys" } },
      { id: "user", available: true, writable: true, values: { B: "user", C: "user" } },
      { id: "shell", available: false, writable: false, values: { A: "ignored" } },
    ]);
    expect(merged).toEqual({ A: "sys", B: "user", C: "user" });
  });

  it("folds differently-cased Windows keys so a later domain keeps precedence", () => {
    const merged = mergeDomains(
      [
        {
          id: "sys",
          available: true,
          writable: false,
          values: { Path: "C:\\Windows", KEEP: "sys" },
        },
        { id: "user", available: true, writable: true, values: { PATH: "C:\\Users\\me\\bin" } },
      ],
      true,
    );
    expect(merged).toEqual({ KEEP: "sys", PATH: "C:\\Users\\me\\bin" });
  });

  it("keeps differently-cased keys distinct on POSIX", () => {
    const merged = mergeDomains(
      [
        { id: "sys", available: true, writable: false, values: { Path: "/sys" } },
        { id: "user", available: true, writable: true, values: { PATH: "/user/bin" } },
      ],
      false,
    );
    expect(merged).toEqual({ Path: "/sys", PATH: "/user/bin" });
  });

  it("applies the documented precedence even when rows arrive out of order", () => {
    const merged = mergeDomains([
      { id: "process", available: true, writable: false, values: { A: "process" } },
      { id: "user", available: true, writable: true, values: { A: "user", B: "user" } },
      { id: "sys", available: true, writable: false, values: { A: "sys", B: "sys" } },
    ]);
    expect(merged).toEqual({ A: "process", B: "user" });
  });
});

describe("EnvSystemService.domains", () => {
  const deps = (platform: NodeJS.Platform): Required<EnvSystemDeps> => ({
    platform,
    readWindows: vi.fn(async (scope) => ({ [`${scope}_K`]: scope })),
    writeWindows: vi.fn(async () => undefined),
    readPosix: vi.fn(async () => ({ K: "profile" })),
    writePosix: vi.fn(async () => undefined),
    readShell: vi.fn(async () => ({
      files: ["~/.profile"],
      values: { K: "shell" },
      unresolved: [],
    })),
    isElevated: vi.fn(async () => true),
  });

  it("exposes registry domains with the session machine permission", async () => {
    const ctx = new Context();
    ctx.provide("envCore", { machineWriteAllowed: () => true });
    const service = new EnvSystemService(ctx, config, deps("win32"));
    const rows = await service.domains(["user", "sys", "volatile"]);
    expect(rows.map((row) => [row.id, row.available, row.writable])).toEqual([
      ["user", true, true],
      ["sys", true, true],
      ["volatile", true, false],
    ]);
  });

  it("keeps sys read-only when the panel opt-in is off", async () => {
    const service = new EnvSystemService(new Context(), config, deps("win32"));
    const [sys] = await service.domains(["sys"]);
    expect(sys).toMatchObject({ available: true, writable: false });
  });

  it("reads the POSIX profile block through the injected adapter", async () => {
    const service = new EnvSystemService(new Context(), config, deps("linux"));
    const [user] = await service.domains(["user"]);
    expect(user).toMatchObject({ available: true, values: { K: "profile" } });
  });
});
