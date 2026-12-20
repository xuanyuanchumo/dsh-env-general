import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EnvError, ErrorCode } from "dsh-env-core";
import {
  broadcastWindowsEnvironment,
  classifyRegistryError,
  parseRegQuery,
  readWindows,
  registryValueType,
  writeWindows,
} from "../src/windows.js";
import {
  posixProfileTargets,
  readPosix,
  readPosixProfiles,
  writePosix,
  writePosixProfiles,
} from "../src/posix.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

function fakeRegistry(initial: Record<string, string>, ignoreWrites = false) {
  const state = { ...initial };
  const types: Record<string, string> = {};
  for (const name of Object.keys(state)) types[name] = "REG_SZ";
  const calls: string[][] = [];
  const run = async (args: readonly string[]): Promise<string> => {
    calls.push([...args]);
    if (args[0] === "query") {
      return [
        "HKEY_CURRENT_USER\\Environment",
        ...Object.entries(state).map(
          ([name, value]) => `    ${name}    ${types[name] ?? "REG_SZ"}    ${value}`,
        ),
        "",
      ].join("\r\n");
    }
    if (args[0] === "add") {
      const key = args[3]!;
      const type = args[5] ?? "REG_SZ";
      const value = args[7]!;
      const actual =
        Object.keys(state).find((name) => name.toLowerCase() === key.toLowerCase()) ?? key;
      if (!ignoreWrites) {
        state[actual] = value;
        types[actual] = type;
      }
      return "";
    }
    if (args[0] === "delete") {
      const key = args[3]!;
      const actual = Object.keys(state).find((name) => name.toLowerCase() === key.toLowerCase());
      if (actual === undefined) {
        throw new EnvError(ErrorCode.providerFailed, "错误: 找不到指定的注册表项或值。");
      }
      delete state[actual];
      delete types[actual];
      return "";
    }
    throw new Error(`unexpected reg args: ${args.join(" ")}`);
  };
  return { run, state, types, calls };
}

describe("Windows registry parsing", () => {
  it("reads names, types and values from reg query output", () => {
    const output = [
      "",
      "HKEY_CURRENT_USER\\Environment",
      "    Path    REG_EXPAND_SZ    %USERPROFILE%\\bin;D:\\tools",
      "    EDITOR    REG_SZ    code",
      "    EMPTY    REG_SZ    ",
      "",
    ].join("\r\n");
    expect(parseRegQuery(output)).toEqual({
      Path: "%USERPROFILE%\\bin;D:\\tools",
      EDITOR: "code",
      EMPTY: "",
    });
  });

  it("ignores the key header and malformed rows", () => {
    expect(parseRegQuery("HKEY_CURRENT_USER\\Environment\r\n    broken\r\n")).toEqual({});
  });

  it("uses an expandable type only for whitelisted keys that carry a variable reference", () => {
    expect(registryValueType("PATH", "%USERPROFILE%\\bin")).toBe("REG_EXPAND_SZ");
    expect(registryValueType("PSModulePath", "%ProgramFiles%\\Modules")).toBe("REG_EXPAND_SZ");
    expect(registryValueType("PATH", "D:\\tools")).toBe("REG_SZ");
    // R2: a literal percent sign in any other variable must stay literal.
    expect(registryValueType("JAVA_HOME", "%USERPROFILE%\\jdk")).toBe("REG_SZ");
    expect(registryValueType("REPORT_URL", "https://example.test/100%")).toBe("REG_SZ");
  });

  it("stores non-whitelisted percent values as REG_SZ and verifies the stored type", async () => {
    const registry = fakeRegistry({ Path: "%SystemRoot%\\system32" });
    await writeWindows(
      "user",
      { set: { PATH: "%SystemRoot%\\system32;D:\\tools", NOTE: "50% off" }, unset: [] },
      registry.run,
    );
    expect(registry.types.Path).toBe("REG_EXPAND_SZ");
    expect(registry.types.NOTE).toBe("REG_SZ");
    expect(registry.state.NOTE).toBe("50% off");
  });

  it("rejects a write when the stored registry type differs from the requested type", async () => {
    const downgrading = async (args: readonly string[]): Promise<string> =>
      args[0] === "query"
        ? "HKCU\\Environment\r\n    PSModulePath    REG_SZ    %ProgramFiles%\\Modules\r\n"
        : "";
    await expect(
      writeWindows(
        "user",
        { set: { PSModulePath: "%ProgramFiles%\\Modules" }, unset: [] },
        downgrading,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.verifyFailed });
  });

  it("reads through an injected runner", async () => {
    const registry = fakeRegistry({ EDITOR: "code" });
    await expect(readWindows("user", registry.run)).resolves.toEqual({ EDITOR: "code" });
    expect(registry.calls[0]).toEqual(["query", "HKCU\\Environment"]);
  });

  it("writes changed values, removes stale keys and verifies the read-back", async () => {
    const registry = fakeRegistry({ Path: "C:\\old", OLD: "1" });
    await writeWindows(
      "user",
      { set: { Path: "D:\\new", NEW: "2" }, unset: ["OLD"] },
      registry.run,
    );
    expect(registry.state).toEqual({ Path: "D:\\new", NEW: "2" });
    expect(registry.calls).toEqual(
      expect.arrayContaining([
        expect.arrayContaining(["add"]),
        expect.arrayContaining(["delete"]),
        expect.arrayContaining(["query"]),
      ]),
    );
  });

  it("verifies read-back against the registry's actual key spelling", async () => {
    const registry = fakeRegistry({ Path: "C:\\old" });
    await writeWindows("user", { set: { PATH: "D:\\new" }, unset: [] }, registry.run);
    expect(registry.state).toEqual({ Path: "D:\\new" });
  });

  it("tolerates deleting an already missing value", async () => {
    const registry = fakeRegistry({ FOO: "1" });
    await expect(
      writeWindows("user", { set: {}, unset: ["FOO", "MISSING"] }, registry.run),
    ).resolves.toBe(undefined);
    expect(registry.state).toEqual({});
  });

  it("broadcasts WM_SETTINGCHANGE only after a verified write", async () => {
    const registry = fakeRegistry({});
    const channels: string[] = [];
    await writeWindows("user", { set: { FOO: "1" }, unset: [] }, registry.run, async (channel) => {
      channels.push(channel);
    });
    expect(channels).toEqual(["Environment"]);

    const failing = fakeRegistry({}, true);
    const skipped: string[] = [];
    await expect(
      writeWindows("user", { set: { FOO: "1" }, unset: [] }, failing.run, async (channel) => {
        skipped.push(channel);
      }),
    ).rejects.toMatchObject({ code: ErrorCode.verifyFailed });
    expect(skipped).toEqual([]);
  });

  it("keeps a verified write successful when the broadcast fails", async () => {
    const registry = fakeRegistry({});
    await expect(
      writeWindows("user", { set: { FOO: "1" }, unset: [] }, registry.run, async () => {
        throw new Error("powershell unavailable");
      }),
    ).resolves.toBeUndefined();
    expect(registry.state).toEqual({ FOO: "1" });
  });

  it("broadcasts through PowerShell on Windows and is a no-op elsewhere", async () => {
    // Sends WM_SETTINGCHANGE without touching any environment value; harmless
    // and the only way to exercise the real Win32 bridge end to end.
    await expect(broadcastWindowsEnvironment()).resolves.toBeUndefined();
  }, 20_000);

  it("fails verification when the registry does not reflect the write", async () => {
    const registry = fakeRegistry({}, true);
    await expect(
      writeWindows("user", { set: { FOO: "1" }, unset: [] }, registry.run),
    ).rejects.toMatchObject({ code: ErrorCode.verifyFailed });
  });

  it("does not swallow unrelated delete failures", async () => {
    const registry = fakeRegistry({});
    const failing = async (args: readonly string[]) => {
      if (args[0] === "delete") throw new Error("network path unavailable");
      return registry.run(args);
    };
    await expect(writeWindows("user", { set: {}, unset: ["FOO"] }, failing)).rejects.toThrow(
      "network path unavailable",
    );
  });
});

describe("POSIX profile block", () => {
  it("creates a managed block, quotes values and preserves surrounding text", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-posix-"));
    temporary.push(dir);
    const file = join(dir, ".profile");
    await writeFile(file, "# before\nexport KEEP=1\n");

    await writePosix({ set: { FOO: "a b", QUOTE: "it's" }, unset: [] }, file);

    const text = await readFile(file, "utf8");
    expect(text).toContain("# before\nexport KEEP=1");
    expect(text).toContain("# >>> dsh-env-general >>>");
    expect(text).toContain("export FOO='a b'");
    expect(text).toContain("export QUOTE='it'\\''s'");
    expect(await readPosix(file)).toEqual({ FOO: "a b", QUOTE: "it's" });
  });

  it("keeps variable references expandable in PATH values", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-posix-var-"));
    temporary.push(dir);
    const file = join(dir, ".profile");
    await writePosix(
      { set: { DSH_NODE_HOME: "/opt/node", PATH: "$DSH_NODE_HOME/bin:/usr/bin" }, unset: [] },
      file,
    );
    const text = await readFile(file, "utf8");
    expect(text).toContain("export PATH=$DSH_NODE_HOME'/bin:/usr/bin'");
    expect(text).not.toContain("export PATH='$DSH_NODE_HOME");
    expect((await readPosix(file)).PATH).toBe("$DSH_NODE_HOME/bin:/usr/bin");
  });

  it("decodes single, double and backslash quoting without expanding variables", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-posix-decode-"));
    temporary.push(dir);
    const file = join(dir, ".profile");
    await writeFile(
      file,
      [
        "# >>> dsh-env-general >>>",
        "export SINGLE='a b'",
        'export DOUBLE="a\\"b\\$c"',
        "export BACKSLASH=a\\ b",
        "export UNTERM='abc",
        "# <<< dsh-env-general <<<",
        "",
      ].join("\n"),
    );
    expect(await readPosix(file)).toEqual({
      SINGLE: "a b",
      DOUBLE: 'a"b$c',
      BACKSLASH: "a b",
      UNTERM: "abc",
    });
  });

  it("updates and removes keys without disturbing text outside the block", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-posix-"));
    temporary.push(dir);
    const file = join(dir, ".profile");
    await writeFile(
      file,
      [
        "# top",
        "# >>> dsh-env-general >>>",
        "export FOO='old'",
        'export BAR="double"',
        "# <<< dsh-env-general <<<",
        "# bottom",
        "",
      ].join("\n"),
    );

    await writePosix({ set: { FOO: "new" }, unset: ["BAR"] }, file);

    const values = await readPosix(file);
    expect(values).toEqual({ FOO: "new" });
    const text = await readFile(file, "utf8");
    expect(text).toContain("# top");
    expect(text).toContain("# bottom");
    expect(text.match(/dsh-env-general/g)).toHaveLength(2);
  });

  it("returns an empty map when the profile does not exist", async () => {
    expect(await readPosix(join(tmpdir(), `missing-${Date.now()}`))).toEqual({});
  });

  it("rethrows non-ENOENT read errors instead of treating them as empty", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-posix-dir-"));
    temporary.push(dir);
    await expect(readPosix(dir)).rejects.toThrow();
  });

  it("skips non-file rc candidates and quotes literal dollar values", async () => {
    const home = await mkdtemp(join(tmpdir(), "dsh-env-posix-candidates-"));
    temporary.push(home);
    await mkdir(join(home, ".zshrc"));
    await writePosix({ set: { LITERAL: "$HOME/bin" }, unset: [] }, join(home, ".profile"));
    expect(await posixProfileTargets(home)).toEqual([
      { file: join(home, ".profile"), dialect: "posix" },
    ]);
    expect(await readFile(join(home, ".profile"), "utf8")).toContain("export LITERAL='$HOME/bin'");
  });

  it("decodes fish escapes, unquoted words and unterminated stanzas", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-fish-decode-"));
    temporary.push(dir);
    const file = join(dir, "config.fish");
    await writeFile(
      file,
      [
        "# >>> dsh-env-general >>>",
        'set -gx A "a\\"b\\$c\\\\d"',
        "set -gx B 'it\\'s \\\\ok'",
        "set -gx C plain\\ value",
        'set -gx D "unterminated',
        "set -gx E 'unterminated",
        "set -gx TRAIL tail\\",
        "# <<< dsh-env-general <<<",
      ].join("\n"),
    );
    expect(await readPosix(file)).toEqual({
      A: 'a"b$c\\d',
      B: "it's \\ok",
      C: "plain value",
      D: "unterminated",
      E: "unterminated",
      TRAIL: "tail\\",
    });
  });

  it("updates existing bash/zsh profiles and never creates missing candidates", async () => {
    const home = await mkdtemp(join(tmpdir(), "dsh-env-posix-multi-"));
    temporary.push(home);
    await writeFile(join(home, ".profile"), "# old profile\n");
    await writeFile(join(home, ".bashrc"), "export KEEP=bashrc\n");
    await writeFile(join(home, ".zshrc"), "export KEEP=zshrc\n");
    const changes = {
      set: { FOO: "a b", PATH: "$DSH_NODE_HOME/bin:/usr/bin" },
      unset: [] as string[],
    };

    await writePosixProfiles(changes, home);

    const targets = await posixProfileTargets(home);
    expect(
      targets.map((target) => target.file.slice(home.length + 1).replaceAll("\\", "/")),
    ).toEqual([".profile", ".bashrc", ".zshrc"]);
    for (const name of [".profile", ".bashrc", ".zshrc"]) {
      const text = await readFile(join(home, name), "utf8");
      expect(text).toContain("# >>> dsh-env-general >>>");
      expect(text).toContain("export FOO='a b'");
      expect(text).toContain("export PATH=$DSH_NODE_HOME'/bin:/usr/bin'");
    }
    expect(existsSync(join(home, ".bash_profile"))).toBe(false);
    expect(existsSync(join(home, ".zprofile"))).toBe(false);
    expect(await readPosixProfiles(home)).toEqual(changes.set);

    await writePosixProfiles({ set: {}, unset: ["FOO", "PATH"] }, home);
    expect(await readPosixProfiles(home)).toEqual({});
    expect(await readFile(join(home, ".zshrc"), "utf8")).toContain("export KEEP=zshrc");
  });

  it("writes fish config with fish syntax and round-trips PATH references", async () => {
    const home = await mkdtemp(join(tmpdir(), "dsh-env-posix-fish-"));
    temporary.push(home);
    await mkdir(join(home, ".config", "fish"), { recursive: true });
    const fishFile = join(home, ".config", "fish", "config.fish");
    await writeFile(fishFile, "set -gx KEEP old\n");
    const set = {
      FOO: "it's $HOME",
      PATH: "$DSH_NODE_HOME/bin:${HOME}suffix",
      QUOTE: 'say "hi" (x)',
    };

    await writePosixProfiles({ set, unset: [] }, home);

    const text = await readFile(fishFile, "utf8");
    expect(text).toContain("set -gx KEEP old");
    expect(text).toContain("set -gx FOO 'it\\'s $HOME'");
    expect(text).toContain("set -gx PATH \"$DSH_NODE_HOME\"'/bin:'{$HOME}'suffix'");
    expect(text).toContain("set -gx QUOTE 'say \"hi\" (x)'");
    expect(await readPosix(fishFile)).toEqual(set);
    expect(await readPosixProfiles(home)).toEqual(set);
  });
});

describe("Windows registry classification", () => {
  it.skipIf(process.platform !== "win32")(
    "reads the real user registry through reg.exe",
    async () => {
      await expect(readWindows("user")).resolves.toEqual(expect.any(Object));
    },
    // `reg.exe query` can take several seconds on a busy machine; 15s made the
    // parallel coverage gate flaky even though the request itself succeeds.
    30_000,
  );

  it("maps access-denied output to an elevation error", () => {
    expect(classifyRegistryError({ stderr: "错误: 拒绝访问。" })).toMatchObject({
      code: ErrorCode.elevationRequired,
    });
    expect(classifyRegistryError({ message: "Access is denied (0x5)" })).toMatchObject({
      code: ErrorCode.elevationRequired,
    });
  });

  it("wraps other failures as provider errors", () => {
    expect(classifyRegistryError({ stderr: "系统找不到指定的文件" })).toMatchObject({
      code: ErrorCode.providerFailed,
    });
  });

  it("fails when a removed value is still visible after the write", async () => {
    const run = async (args: readonly string[]): Promise<string> =>
      args[0] === "query" ? "HKCU\\Environment\r\n    FOO    REG_SZ    1\r\n" : "";
    await expect(writeWindows("user", { set: {}, unset: ["FOO"] }, run)).rejects.toMatchObject({
      code: ErrorCode.verifyFailed,
    });
  });
});
