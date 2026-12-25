import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { discoverProjectFile, parseProjectFile } from "../src/index.js";

function temp(): string {
  return mkdtempSync(join(tmpdir(), "dsh-env-project-"));
}

describe("project file parser", () => {
  it("parses name, globs and env with comments and both quote styles", () => {
    const root = temp();
    const file = join(root, ".dshenv.toml");
    writeFileSync(
      file,
      [
        "# team marker",
        "[project]",
        'name = "demo"',
        'globs = ["packages/**", "apps/*"] # relative to root',
        "",
        "[env]",
        'JAVA_HOME = "C:\\\\Java\\\\17"',
        "TEAM = 'platform'",
      ].join("\n"),
    );
    const parsed = parseProjectFile(readFileSync(file, "utf8"), file);
    expect(parsed.root).toBe(root);
    expect(parsed.name).toBe("demo");
    expect(parsed.globs).toEqual(["packages/**", "apps/*"]);
    expect(parsed.env).toEqual({ JAVA_HOME: "C:\\Java\\17", TEAM: "platform" });
  });

  it("falls back to the directory name and rejects unknown or malformed tables", () => {
    const root = temp();
    const file = join(root, ".dshenv.toml");
    expect(parseProjectFile("[env]\nFOO = 'bar'\n", file).name).toMatch(/dsh-env-project/);
    expect(() => parseProjectFile("[other]\nFOO = 'bar'\n", file)).toThrow(/unsupported table/u);
    expect(() => parseProjectFile("[env]\nFOO = [1]\n", file)).toThrow(/string array/u);
    expect(() => parseProjectFile("[project]\nname = 'demo'\nname = 'again'\n", file)).toThrow(
      /duplicate key: name/u,
    );
    expect(() => parseProjectFile("[env]\nBAD-KEY = 'x'\n", file)).toThrow(/invalid environment/u);
  });

  it("finds the nearest marker from a nested directory", () => {
    const root = temp();
    const nested = join(root, "packages", "app");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(root, ".dshenv.toml"), "[project]\nname = 'outer'\n");
    writeFileSync(join(root, "packages", ".dshenv.toml"), "[project]\nname = 'inner'\n");
    expect(discoverProjectFile(nested)?.name).toBe("inner");
    expect(discoverProjectFile(join(root, "missing"))?.name).toBe("outer");
  });
});
describe("project file edge cases", () => {
  const file = join(temp(), ".dshenv.toml");
  it("rejects malformed syntax, limits and unsupported keys", () => {
    expect(() => parseProjectFile("[bad\nname='x'", file)).toThrow(/invalid table header/u);
    expect(() => parseProjectFile("[project]\nname='x'\nunknown='y'\n", file)).toThrow(
      /unsupported \[project\] key/u,
    );
    expect(() => parseProjectFile("[project]\nglobs='x'\n", file)).toThrow(/array must start/u);
    expect(() => parseProjectFile("[project]\nglobs=['a','b']\nglobs=['c']\n", file)).toThrow(
      /duplicate key: globs/u,
    );
    expect(() => parseProjectFile("name='x'", file)).toThrow(/must be inside \[project\]/u);
    expect(() => parseProjectFile("[env]\nFOO=\n", file)).toThrow(/missing value/u);
    expect(() => parseProjectFile("[env]\nFOO='a'\nFOO='b'\n", file)).toThrow(
      /duplicate environment variable/u,
    );
    expect(() => parseProjectFile('[env]\nFOO="\\q"\n', file)).toThrow(/invalid escape sequence/u);
    expect(() => parseProjectFile("[env]\nFOO='open\n", file)).toThrow(/unterminated/u);
    expect(() => parseProjectFile("[env]\nFOO='a' 'b'\n", file)).toThrow(/unexpected characters/u);
    expect(() => parseProjectFile("[project]\nname='///'\n", file)).toThrow(
      /project name is empty/u,
    );
    expect(() => parseProjectFile("[project]\nname='x'\nglobs=[]\n", file)).not.toThrow();
  });

  it("enforces file, glob and env limits", () => {
    const tooBig = "#" + "x".repeat(64 * 1024);
    expect(() => parseProjectFile(tooBig, file)).toThrow(/file exceeds/u);
    const manyGlobs = Array.from({ length: 65 }, (_, i) => `"g${i}"`).join(",");
    expect(() => parseProjectFile(`[project]\nglobs=[${manyGlobs}]\n`, file)).toThrow(
      /globs exceeds/u,
    );
    const manyEnv = Array.from({ length: 257 }, (_, i) => `K${i}="v"`).join("\n");
    expect(() => parseProjectFile(`[env]\n${manyEnv}\n`, file)).toThrow(/\[env\] exceeds/u);
    const crlf = parseProjectFile("[project]\r\nname='win'\r\n", file);
    expect(crlf.name).toBe("win");
  });
});
