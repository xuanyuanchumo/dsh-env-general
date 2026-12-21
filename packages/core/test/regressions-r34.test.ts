import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  EnvService,
  FileStateStore,
  parseEnvFile,
  parseProjectFile,
  type Config,
} from "../src/index.js";

const temporary: string[] = [];
const config: Config = {
  storageBackend: "json",
  defaultProjectFile: ".dshenv.toml",
  planTtlMs: 600_000,
  maxSnapshots: 5,
  journalLimit: 100,
};

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

describe(".env multiline values (R34)", () => {
  it("parses quoted values spanning lines, inline comments and CRLF", () => {
    const rows = parseEnvFile(
      [
        'DOUBLE="first line',
        'second line" # trailing comment',
        "SINGLE='one",
        "  two'",
        'ESCAPED="a\\"b \\\\ c"',
        'SPACED="kept   ',
        '  spaces"',
        "AFTER=value # comment",
      ].join("\r\n"),
    );
    expect(rows).toEqual([
      { key: "DOUBLE", value: "first line\nsecond line" },
      { key: "SINGLE", value: "one\n  two" },
      { key: "ESCAPED", value: 'a"b \\ c' },
      { key: "SPACED", value: "kept   \n  spaces" },
      { key: "AFTER", value: "value" },
    ]);
  });

  it("keeps blank lines and duplicate keys inside multiline values", () => {
    const rows = parseEnvFile(['A="one', "", 'three"', "B=first", "B='second", "line'"].join("\n"));
    expect(rows).toEqual([
      { key: "A", value: "one\n\nthree" },
      { key: "B", value: "second\nline" },
    ]);
  });

  it("reports the opening line for unterminated quotes and rejects trailing text", () => {
    expect(() => parseEnvFile('A="ok"\nB="open\nnext')).toThrow(/line 2: unterminated quote/u);
    expect(() => parseEnvFile("A='ok'\nB='open\nnext")).toThrow(/line 2: unterminated quote/u);
    expect(() => parseEnvFile('A="value" junk')).toThrow(/unexpected text after closing quote/u);
    expect(() => parseEnvFile("A='value' junk")).toThrow(/unexpected text after closing quote/u);
    expect(() => parseEnvFile('A="one\ntwo" junk')).toThrow(/unexpected text after closing quote/u);
  });
});

describe(".dshenv.toml strictness (R34)", () => {
  const file = "/tmp/r34/.dshenv.toml";

  it("rejects duplicate table headers", () => {
    expect(() =>
      parseProjectFile("[project]\nname='a'\n[env]\nA='1'\n[env]\nB='2'\n", file),
    ).toThrow(/duplicate table header: \[env\]/u);
    expect(() =>
      parseProjectFile("[project]\nname='a'\n[project]\nglobs=['src/**']\n", file),
    ).toThrow(/duplicate table header: \[project\]/u);
  });

  it("rejects empty array items while accepting a trailing comma", () => {
    expect(parseProjectFile("[project]\nglobs=['packages/**',]\n", file).globs).toEqual([
      "packages/**",
    ]);
    expect(() => parseProjectFile("[project]\nglobs=[,'src/**']\n", file)).toThrow(
      /empty item in string array/u,
    );
    expect(() => parseProjectFile("[project]\nglobs=['a',, 'b']\n", file)).toThrow(
      /empty item in string array/u,
    );
    expect(() => parseProjectFile("[project]\nglobs=[ , ]\n", file)).toThrow(
      /empty item in string array/u,
    );
    expect(() => parseProjectFile("[project]\nglobs=['src/**', '  ']\n", file)).toThrow(
      /globs entries must not be empty/u,
    );
  });
});

describe("project snapshot blob cleanup (R34)", () => {
  it("deletes content-addressed snapshot blobs when a project is removed", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-r34-snap-"));
    temporary.push(dataDir);
    const store = new FileStateStore(dataDir);
    const core = new EnvService(new Context(), { ...config, dataDir }, { store });
    const plan = await core.planSet("project:demo", "FOO", "1");
    await core.apply(plan.id, "test");
    expect(await store.blobs.list("snapshots")).toHaveLength(1);

    const removed = await core.removeProject("demo", { force: true });
    expect(removed).toMatchObject({ removed: true, snapshots: 1 });
    expect(await store.blobs.list("snapshots")).toEqual([]);
    await core.dispose();
  });
});
