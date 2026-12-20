import { describe, expect, it } from "vitest";
import {
  MAX_EXPANDED_CHARS,
  interpolateValues,
  parseEnvFile,
  parseProjectFile,
  type ResolvedValue,
} from "../src/index.js";

function resolved(value: string): ResolvedValue {
  return { key: "X", value, kind: "string", secret: false, sources: [] };
}

describe("R33: interpolation output size is bounded", () => {
  it("rejects an exponential reference chain instead of exhausting memory", () => {
    const values = new Map<string, ResolvedValue>();
    values.set("B0", resolved("x".repeat(1_000)));
    for (let index = 1; index <= 30; index += 1) {
      values.set(`B${index}`, resolved(`\${B${index - 1}}\${B${index - 1}}`));
    }
    let thrown: unknown;
    try {
      interpolateValues(values, false);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      code: "E_VALUE_INVALID",
      message: expect.stringContaining(`interpolated value exceeds ${MAX_EXPANDED_CHARS}`),
    });
  });

  it("allows an expansion exactly at the cap and rejects one character more", () => {
    const exact = new Map<string, ResolvedValue>();
    exact.set("BASE", resolved("x".repeat(MAX_EXPANDED_CHARS - 1)));
    exact.set("OUT", resolved("${BASE}y"));
    expect(() => interpolateValues(exact, false)).not.toThrow();
    expect(exact.get("OUT")?.value).toHaveLength(MAX_EXPANDED_CHARS);

    const over = new Map<string, ResolvedValue>();
    over.set("BASE", resolved("x".repeat(MAX_EXPANDED_CHARS)));
    over.set("OUT", resolved("${BASE}y"));
    expect(() => interpolateValues(over, false)).toThrow(/interpolated value exceeds/u);
  });

  it("keeps ordinary nested expansion and secret taint intact", () => {
    const values = new Map<string, ResolvedValue>();
    values.set("SECRET", { ...resolved("token"), kind: "secret", secret: true });
    values.set("HALF", resolved("${SECRET}-a"));
    values.set("FULL", resolved("${HALF}-b"));
    values.set("UNKNOWN", resolved("${MISSING}x"));
    interpolateValues(values, false);
    expect(values.get("FULL")).toMatchObject({ value: "token-a-b", secret: true });
    expect(values.get("UNKNOWN")).toMatchObject({ value: "${MISSING}x", secret: false });
  });
});

describe("R33: UTF-8 BOM is stripped at document boundaries", () => {
  it("parses a BOM-prefixed .env document", () => {
    expect(parseEnvFile('\uFEFFFOO=bar\r\nBAZ="qux"\r\n')).toEqual([
      { key: "FOO", value: "bar" },
      { key: "BAZ", value: "qux" },
    ]);
    // The marker is only stripped at the start, never inside a value.
    expect(parseEnvFile('A="x\uFEFFy"')[0]).toEqual({ key: "A", value: "x\uFEFFy" });
  });

  it("parses a BOM-prefixed .dshenv.toml marker", () => {
    const parsed = parseProjectFile(
      '\uFEFF[project]\nname = "demo"\nglobs = ["packages/**"]\n\n[env]\nA = "1"\n',
      "/work/demo/.dshenv.toml",
    );
    expect(parsed).toMatchObject({
      name: "demo",
      globs: ["packages/**"],
      env: { A: "1" },
      root: "/work/demo",
    });
  });
});

describe("R33: project scope names are bounded", () => {
  it("accepts 128 characters and rejects a longer sanitized name", () => {
    const longest = "a".repeat(128);
    expect(parseProjectFile(`[project]\nname = "${longest}"\n`, "/tmp/p/.dshenv.toml").name).toBe(
      longest,
    );
    expect(() =>
      parseProjectFile(`[project]\nname = "${"a".repeat(129)}"\n`, "/tmp/p/.dshenv.toml"),
    ).toThrow(/project name exceeds 128 characters/u);
  });
});
