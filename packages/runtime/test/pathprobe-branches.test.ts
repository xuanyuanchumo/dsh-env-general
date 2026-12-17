import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  exeNames,
  expandPathValue,
  probeDirectory,
  probePath,
  type RuntimeSpec,
} from "../src/index.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

function spec(overrides: Partial<RuntimeSpec> = {}): RuntimeSpec {
  return {
    id: "go",
    displayName: "Go",
    adapter: "native",
    envKey: "DSH_GO_HOME",
    root: "",
    binSubdir: "",
    exe: "tool",
    versionArgs: ["--version"],
    sources: [],
    ...overrides,
  } as RuntimeSpec;
}

async function toolDir(root: string, name: string, exe = "tool"): Promise<string> {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, exe), "");
  return dir;
}

describe("path probing edges", () => {
  it("expands POSIX references and keeps unknown ones literal", () => {
    expect(expandPathValue("$FOO/${BAR}/$MISSING", { FOO: "a", BAR: "b" }, false)).toBe(
      "a/b/$MISSING",
    );
    expect(expandPathValue("$FOO", {}, false)).toBe("$FOO");
    expect(exeNames(spec({ exe: "tool.exe" }), false)).toEqual(["tool.exe", "tool"]);
    expect(exeNames(spec({ exe: "tool.exe" }), true)).toEqual([
      "tool.exe",
      "tool.cmd",
      "tool.bat",
      "tool.ps1",
    ]);
  });

  it("records unparseable, failed and skipped version probes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-probe-dir-"));
    temporary.push(dir);
    const versioned = await toolDir(dir, "1.2.3");

    const noisy = await probeDirectory(versioned, [spec()], {
      windows: false,
      runner: async () => "no version here",
    });
    expect(noisy.hits[0]).toMatchObject({
      version: "1.2.3",
      verified: false,
      error: expect.stringContaining("无法从输出中识别版本"),
    });

    const failed = await probeDirectory(versioned, [spec()], {
      windows: false,
      runner: async () => {
        throw new Error("broken binary");
      },
    });
    expect(failed.hits[0]).toMatchObject({ version: "1.2.3", error: "broken binary" });

    const skipped = await probeDirectory(versioned, [spec()], {
      windows: false,
      verify: false,
    });
    expect(skipped.hits[0]).toMatchObject({ version: "1.2.3", verified: false });
    expect(skipped.hits[0]?.error).toBeUndefined();

    await expect(
      probeDirectory(join(dir, "missing"), [spec()], { windows: false }),
    ).resolves.toMatchObject({ exists: false, isDirectory: false, hits: [] });
    const file = join(dir, "file.txt");
    await writeFile(file, "");
    await expect(probeDirectory(file, [spec()], { windows: false })).resolves.toMatchObject({
      exists: true,
      isDirectory: false,
      hits: [],
    });
  });

  it("merges duplicate scopes, flags conflicts and honours manual, managed and companion entries", async () => {
    const root = await mkdtemp(join(tmpdir(), "dsh-env-probe-path-"));
    temporary.push(root);
    const one = await toolDir(root, "1.0.0");
    const two = await toolDir(root, "2.0.0");
    const same = await toolDir(join(root, "a"), "1.0.0", "node-tool");
    const sameOther = await toolDir(join(root, "b"), "1.0.0", "node-tool");
    const unversioned = await toolDir(root, "trunk", "rust-tool");
    const unversionedOther = await toolDir(root, "trunk-2", "rust-tool");
    const companion = await toolDir(root, "companion", "rust-tool");

    const result = await probePath({
      windows: true,
      verify: false,
      specs: [
        spec(),
        spec({ id: "node", displayName: "Node", exe: "node-tool", envKey: "DSH_NODE_HOME" }),
        spec({ id: "rust", displayName: "Rust", exe: "rust-tool", envKey: "DSH_RUST_HOME" }),
      ],
      paths: [
        {
          source: "user",
          value: [one, one, two, companion, ""].join(";"),
          available: true,
        },
        {
          source: "process",
          value: [one, same, sameOther, unversioned, unversionedOther].join(";"),
          available: true,
        },
        { source: "user", value: "ignored", available: false },
      ],
      manualRoots: [one, ""],
      managed: { go: one, empty: "" },
      companions: { rust: [companion] },
    });

    expect(result.platform).toBe("win32");
    expect(result.segments.filter((segment) => segment.duplicate)).toHaveLength(1);
    expect(result.segments.find((segment) => segment.dir === one)?.managedBy).toBe("go");
    expect(result.segments.find((segment) => segment.dir === companion)?.companion).toBe(true);
    expect(result.warnings.some((line) => line.includes("同一来源内重复"))).toBe(true);
    expect(result.conflicts.map((conflict) => [conflict.runtimeId, conflict.code])).toEqual([
      ["go", "C_ver"],
      ["node", "C_dup"],
      ["rust", "C_dup"],
    ]);
    expect(result.conflicts.find((conflict) => conflict.runtimeId === "node")?.autoFixable).toBe(
      true,
    );
    expect(result.conflicts.find((conflict) => conflict.runtimeId === "rust")?.versions).toEqual(
      [],
    );
    expect(result.sources.map((row) => [row.source, row.available])).toEqual([
      ["user", true],
      ["process", true],
      ["user", false],
    ]);
  });
});
