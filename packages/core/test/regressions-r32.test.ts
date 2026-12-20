import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createState,
  discoverProjectFile,
  ensureScope,
  globToRegExp,
  interpolateValues,
  matchProjectScope,
  parseProjectFile,
  projectMatches,
  type ResolvedValue,
} from "../src/index.js";

function temp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function resolved(value: string): ResolvedValue {
  return { key: "X", value, kind: "string", secret: false, sources: [] };
}

function projectNode(origin: string, globs: string[] = []) {
  const state = createState();
  const node = ensureScope(state, "project:demo");
  node.origin = origin;
  node.globs = globs;
  return { state, node };
}

describe("R32: Windows project matching folds path case", () => {
  it("matches equal, nested and glob paths with different casing on Windows", () => {
    const plain = projectNode("D:\\Work\\Demo");
    expect(projectMatches(plain.node, "d:\\work\\demo", true)).toBe(true);
    expect(projectMatches(plain.node, "D:/WORK/DEMO/packages/app", true)).toBe(true);
    expect(projectMatches(plain.node, "d:\\work\\demois", true)).toBe(false);
    const globbed = projectNode("D:\\Work\\Demo", ["packages/**", "D:/Shared/*"]);
    expect(globbed.node.globs).toEqual(["packages/**", "D:/Shared/*"]);
    expect(projectMatches(globbed.node, "d:\\work\\demo\\PACKAGES\\app\\src", true)).toBe(true);
    expect(projectMatches(globbed.node, "d:\\shared\\lib", true)).toBe(true);
    expect(projectMatches(globbed.node, "d:\\work\\demo\\other", true)).toBe(false);
  });

  it("keeps POSIX path matching case-sensitive", () => {
    const plain = projectNode("/Work/Demo");
    expect(projectMatches(plain.node, "/Work/Demo/sub", false)).toBe(true);
    expect(projectMatches(plain.node, "/work/demo/sub", false)).toBe(false);
    expect(globToRegExp("/Work/*", false).test("/work/lib")).toBe(false);
    expect(globToRegExp("D:/Shared/*", true).test("d:/shared/lib")).toBe(true);
  });

  it("picks the deepest project scope regardless of cwd casing on Windows", () => {
    const state = createState();
    const outer = ensureScope(state, "project:outer");
    outer.origin = "D:\\Work";
    const inner = ensureScope(state, "project:inner");
    inner.origin = "D:\\Work\\Demo";
    expect(matchProjectScope(state, "d:\\work\\demo\\src", true)?.id).toBe("project:inner");
    expect(matchProjectScope(state, "d:\\work\\other", true)?.id).toBe("project:outer");
  });
});

describe("R32: project file values follow the write-boundary rules", () => {
  it("rejects oversized and NUL values with file and line diagnostics", () => {
    const file = join(temp("dsh-env-r32-"), ".dshenv.toml");
    const huge = `[env]\nBIG = "${"x".repeat(40_000)}"\n`;
    expect(() => parseProjectFile(huge, file)).toThrow(
      /\.dshenv\.toml:2: value exceeds 32767 bytes/u,
    );
    expect(() => parseProjectFile('[env]\nNUL = "a\\u0000b"\n', file)).toThrow(
      /:2: value must not contain NUL/u,
    );
  });

  it("skips a directory named like the marker and finds the real file above it", () => {
    const root = temp("dsh-env-r32-");
    const nested = join(root, "packages", "app");
    mkdirSync(nested, { recursive: true });
    mkdirSync(join(nested, ".dshenv.toml"));
    writeFileSync(join(root, ".dshenv.toml"), "[project]\nname = 'outer'\n");
    expect(discoverProjectFile(nested)?.name).toBe("outer");
  });

  it("rejects an oversized marker before parsing it", () => {
    const root = temp("dsh-env-r32-");
    writeFileSync(join(root, ".dshenv.toml"), `# ${"x".repeat(66_000)}\n`);
    expect(() => discoverProjectFile(root)).toThrow(/file exceeds 65536 bytes/u);
  });
});

describe("R32: reference expansion bounds both breadth and depth", () => {
  function chain(length: number): Map<string, ResolvedValue> {
    const values = new Map<string, ResolvedValue>();
    for (let index = 0; index < length; index += 1) {
      const tail = index === length - 1 ? "end" : `\${K${index + 1}}`;
      values.set(`K${index}`, resolved(tail));
    }
    return values;
  }

  it("expands a chain of 64 references (65 keys)", () => {
    const values = chain(65);
    interpolateValues(values, false);
    expect(values.get("K0")?.value).toBe("end");
  });

  it("rejects a 65-reference chain with E_REFERENCE_CYCLE instead of overflowing the stack", () => {
    for (const reverse of [false, true]) {
      const values = chain(66);
      const ordered = reverse ? new Map([...values.entries()].reverse()) : values;
      expect(() => interpolateValues(ordered, false)).toThrow(
        expect.objectContaining({
          code: "E_REFERENCE_CYCLE",
          message: expect.stringContaining("exceeded 64 steps"),
        }),
      );
    }
  });
});
