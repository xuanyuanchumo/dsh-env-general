import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  EnvSystemService,
  mergeDomains,
  parseShellProfile,
  readOsDomains,
  readShellProfiles,
  shellProfileFiles,
  type EnvSystemDeps,
} from "../src/index.js";

const config = { allowSystemWrite: false, pathLedger: true, sanitizeEnv: true };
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

  it("reports shell as unavailable on Windows", async () => {
    const domains = await readOsDomains(["shell"], { platform: "win32" });
    expect(domains[0]).toMatchObject({ available: false, values: {} });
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
