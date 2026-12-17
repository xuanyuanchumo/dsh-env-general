import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  exeSubdirOf,
  expandPathValue,
  folderVersion,
  matchExecutables,
  probeDirectory,
  probePath,
  renderPathSegment,
  runVersionCommand,
  type RuntimeSpec,
  type VersionRunner,
} from "../src/index.js";

const WINDOWS = process.platform === "win32";
const SEP = WINDOWS ? ";" : ":";
const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

async function temp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

function spec(id: string, exe: string, overrides: Partial<RuntimeSpec> = {}): RuntimeSpec {
  return {
    id,
    displayName: id,
    adapter: "native",
    envKey: `DSH_${id.toUpperCase()}_HOME`,
    root: "",
    binSubdir: "",
    exe,
    versionArgs: ["--version"],
    sources: [],
    ...overrides,
  };
}

const nodeSpec = spec("node", WINDOWS ? "node.exe" : "node");
const pythonSpec = spec("python", WINDOWS ? "python.exe" : "python", { binSubdir: "bin" });

async function fakeBinary(dir: string, name: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = join(dir, name);
  await writeFile(file, WINDOWS ? "@echo off\n" : "#!/bin/sh\n");
  return file;
}

describe("path expansion and version inference", () => {
  it("expands Windows and POSIX placeholders", () => {
    expect(
      expandPathValue("%JAVA_HOME%\\bin;%MISSING%", { JAVA_HOME: "C:\\jdk" } as never, true),
    ).toBe("C:\\jdk\\bin;%MISSING%");
    expect(expandPathValue("$HOME/bin:${HOME}/x", { HOME: "/home/u" } as never, false)).toBe(
      "/home/u/bin:/home/u/x",
    );
  });

  it("reads the version from the folder or its parent", () => {
    expect(folderVersion(join("/opt", "node", "v24.11.0", "bin"))).toBe("24.11.0");
    expect(folderVersion(join("/opt", "python", "3.12.1"))).toBe("3.12.1");
    expect(folderVersion(join("/opt", "jdk-21.0.5"))).toBe("21.0.5");
    expect(folderVersion(join("/opt", "tools"))).toBeUndefined();
  });

  it("matches platform executable names", async () => {
    const dir = await temp("dsh-env-match-");
    await fakeBinary(dir, WINDOWS ? "node.exe" : "node");
    const hits = await matchExecutables(dir, [nodeSpec, pythonSpec], WINDOWS);
    expect(hits.map((hit) => hit.spec.id)).toEqual(["node"]);
  });
});

describe("PATH references", () => {
  it("renders the variable reference instead of the absolute install path", () => {
    expect(renderPathSegment("JAVA_HOME", "bin", true)).toBe("%JAVA_HOME%\\bin");
    expect(renderPathSegment("JAVA_HOME", "bin", false)).toBe("$JAVA_HOME/bin");
    expect(renderPathSegment("NODE_HOME", "", true)).toBe("%NODE_HOME%");
    expect(renderPathSegment("JAVA_HOME", "bin", true, "{env}\\{bin}\\")).toBe("%JAVA_HOME%\\bin");
    expect(renderPathSegment("SDK_HOME", "", false, "{home}/sdk")).toBe("$SDK_HOME/sdk");
    expect(renderPathSegment("DSH_RUST_HOME", "bin", true, "{env:CARGO_HOME}/{bin}")).toBe(
      "%CARGO_HOME%\\bin",
    );
    expect(renderPathSegment("DSH_RUST_HOME", "bin", false, "{env:CARGO_HOME}/{bin}")).toBe(
      "$CARGO_HOME/bin",
    );
  });

  it("infers the executable subdirectory from the spec", () => {
    expect(exeSubdirOf({ binSubdir: "", exe: "bin/python3" })).toBe("bin");
    expect(exeSubdirOf({ binSubdir: "bin", exe: "java.exe" })).toBe("bin");
    expect(exeSubdirOf({ binSubdir: "", exe: "node.exe" }).length).toBe(0);
  });

  it("treats configured companion directories as the same family", async () => {
    const base = await temp("dsh-env-companion-");
    const toolchain = join(base, "toolchains", "stable");
    const cargo = join(base, "cargo");
    const exe = WINDOWS ? "rustc.exe" : "rustc";
    await fakeBinary(join(toolchain, "bin"), exe);
    await fakeBinary(join(cargo, "bin"), exe);
    const rustSpec: RuntimeSpec = {
      id: "rust",
      displayName: "Rust",
      adapter: "native",
      envKey: "DSH_RUST_HOME",
      root: join(base, "toolchains"),
      binSubdir: "bin",
      exe,
      versionArgs: ["--version"],
      pathSegments: ["{env}/{bin}", "{env:CARGO_HOME}/{bin}"],
      sources: [],
    };
    const result = await probePath({
      paths: [
        {
          source: "user",
          value: [join(toolchain, "bin"), join(cargo, "bin")].join(SEP),
          available: true,
        },
      ],
      specs: [rustSpec],
      verify: false,
      windows: WINDOWS,
      env: { DSH_RUST_HOME: toolchain, CARGO_HOME: base },
      managed: { rust: toolchain },
      companions: { rust: [join(cargo, "bin")] },
    });

    expect(result.segments[1]).toMatchObject({ companion: true, managedBy: "rust" });
    expect(result.segments[1]?.hits[0]?.shadowed).toBe(false);
    expect(result.conflicts).toHaveLength(0);
  });

  it("expands a reference inside a PATH value before probing", async () => {
    const base = await temp("dsh-env-refpath-");
    const versionDir = join(base, "v1.0.0");
    await fakeBinary(versionDir, WINDOWS ? "node.exe" : "node");
    const value = WINDOWS ? "%DSH_TEST_HOME%\\v1.0.0" : "$DSH_TEST_HOME/v1.0.0";

    const result = await probePath({
      paths: [{ source: "user", value, available: true }],
      specs: [nodeSpec],
      verify: false,
      windows: WINDOWS,
      env: { DSH_TEST_HOME: base },
    });

    expect(result.segments[0]).toMatchObject({ dir: versionDir, exists: true, isDirectory: true });
    expect(result.segments[0]?.hits[0]).toMatchObject({ runtimeId: "node", version: "1.0.0" });
    expect(result.summary.missing).toBe(0);
  });
});

describe("directory probing", () => {
  it("reports existence, executables and verified versions", async () => {
    const dir = await temp("dsh-env-probe-");
    const bin = join(dir, "v1.2.3");
    await fakeBinary(bin, WINDOWS ? "node.exe" : "node");
    const runner: VersionRunner = async () => "v1.2.3 (build)";

    const probed = await probeDirectory(bin, [nodeSpec], {
      verify: true,
      windows: WINDOWS,
      runner,
    });
    expect(probed).toMatchObject({ exists: true, isDirectory: true });
    expect(probed.hits[0]).toMatchObject({
      runtimeId: "node",
      version: "1.2.3",
      verified: true,
      shadowed: false,
    });

    const missing = await probeDirectory(join(dir, "missing"), [nodeSpec], { windows: WINDOWS });
    expect(missing).toMatchObject({ exists: false, isDirectory: false, hits: [] });
  });

  it("passes the hidden-window preference to the version runner", async () => {
    const dir = await temp("dsh-env-hidden-");
    await fakeBinary(dir, WINDOWS ? "node.exe" : "node");
    const seen: Array<boolean | undefined> = [];
    const runner: VersionRunner = async (_binary, _args, _timeout, options) => {
      seen.push(options?.hidden);
      return "1.0.0";
    };
    const probed = await probeDirectory(dir, [{ ...nodeSpec, probeHidden: false }], {
      verify: true,
      windows: WINDOWS,
      runner,
    });
    expect(seen).toEqual([false]);
    expect(probed.hits[0]?.verified).toBe(true);
  });

  it("falls back to the folder version when the binary fails", async () => {
    const bin = await temp("dsh-env-broken-");
    await fakeBinary(bin, WINDOWS ? "python.exe" : "python");
    const probed = await probeDirectory(bin, [pythonSpec], {
      verify: true,
      windows: WINDOWS,
      runner: async () => {
        throw new Error("boom");
      },
    });
    expect(probed.hits[0]?.version).toBeUndefined();
    expect(probed.hits[0]?.error).toContain("boom");
  });
});

describe("probe hardening", () => {
  it("strips legacy quotes around one PATH segment", async () => {
    const base = await temp("dsh-env-quote-");
    const dir = join(base, "v1.0.0");
    await fakeBinary(dir, WINDOWS ? "node.exe" : "node");
    const raw = WINDOWS ? `"${dir}"` : `'${dir}'`;

    const result = await probePath({
      paths: [{ source: "user", value: raw, available: true }],
      specs: [nodeSpec],
      verify: false,
      windows: WINDOWS,
      env: {},
    });

    expect(result.segments[0]).toMatchObject({ raw, dir, exists: true, isDirectory: true });
    expect(result.segments[0]?.hits[0]).toMatchObject({ runtimeId: "node", version: "1.0.0" });
    expect(result.summary.missing).toBe(0);
  });

  it("caps the number of executed binaries and says so", async () => {
    const base = await temp("dsh-env-budget-");
    const older = join(base, "v22.0.0");
    const newer = join(base, "v24.11.0");
    await fakeBinary(older, WINDOWS ? "node.exe" : "node");
    await fakeBinary(newer, WINDOWS ? "node.exe" : "node");
    const ran: string[] = [];
    const runner: VersionRunner = async (binary) => {
      ran.push(binary);
      return "v24.11.0";
    };

    const result = await probePath({
      paths: [{ source: "process", value: [older, newer].join(SEP) }],
      specs: [nodeSpec],
      verify: true,
      maxVerifyRuns: 1,
      windows: WINDOWS,
      env: {},
      runner,
    });

    expect(ran).toHaveLength(1);
    expect(result.segments[1]?.hits[0]).toMatchObject({ version: "24.11.0", verified: false });
    expect(result.warnings.some((line) => line.includes("执行校验已达上限"))).toBe(true);
  });
});

describe("path probing", () => {
  it("merges scopes, deduplicates segments and flags conflicts", async () => {
    const base = await temp("dsh-env-path-");
    const first = join(base, "first");
    const second = join(base, "second");
    await fakeBinary(first, WINDOWS ? "node.exe" : "node");
    await fakeBinary(second, WINDOWS ? "python.exe" : "python");
    const manual = join(base, "manual", "3.11.4");
    await fakeBinary(manual, WINDOWS ? "python.exe" : "python");
    const runner: VersionRunner = async (binary) =>
      binary.includes("second") || binary.includes("manual") ? "3.11.4" : "24.11.0";

    const result = await probePath({
      paths: [
        { source: "process", value: [first, second, first].join(SEP) },
        { source: "user", value: `${join(base, "gone")}${SEP}${second}`, available: true },
        { source: "sys", available: false, reason: "no envSystem" },
      ],
      manualRoots: [manual],
      specs: [nodeSpec, pythonSpec],
      verify: true,
      windows: WINDOWS,
      env: {},
      runner,
    });

    expect(result.sources.map((row) => [row.source, row.available])).toEqual([
      ["process", true],
      ["user", true],
      ["sys", false],
    ]);
    expect(result.segments.map((row) => row.source)).toEqual([
      "process",
      "process",
      "process",
      "user",
      "user",
      "manual",
    ]);
    expect(result.segments[2]).toMatchObject({ duplicate: true, hits: [] });
    expect(result.segments[4]).toMatchObject({
      duplicate: false,
      sharedWith: ["process"],
      hits: [],
    });
    expect(result.segments[1]?.sharedWith).toEqual(["user"]);
    expect(result.warnings.some((line) => line.includes("同一来源内重复"))).toBe(true);
    expect(result.warnings.some((line) => line.includes("不存在"))).toBe(true);
    // Manual roots are scan targets, so only PATH scopes produce conflicts.
    expect(result.conflicts.map((row) => row.runtimeId)).toEqual([]);
    expect(result.summary).toMatchObject({ segments: 6, missing: 1, duplicates: 1, runtimes: 2 });
  });

  it("marks the shadowed copies of one runtime as conflicts", async () => {
    const base = await temp("dsh-env-shadow-");
    const older = join(base, "v22.0.0");
    const newer = join(base, "v24.11.0");
    await fakeBinary(older, WINDOWS ? "node.exe" : "node");
    await fakeBinary(newer, WINDOWS ? "node.exe" : "node");
    const runner: VersionRunner = async (binary) =>
      binary.includes("22.0.0") ? "v22.0.0" : "v24.11.0";

    const result = await probePath({
      paths: [{ source: "process", value: [older, newer].join(SEP) }],
      specs: [nodeSpec],
      verify: true,
      windows: WINDOWS,
      env: {},
      runner,
    });

    expect(result.segments[0]?.hits[0]).toMatchObject({ version: "22.0.0", shadowed: false });
    expect(result.segments[1]?.hits[0]).toMatchObject({ version: "24.11.0", shadowed: true });
    expect(result.conflicts[0]).toMatchObject({
      runtimeId: "node",
      code: "C_ver",
      segments: [0, 1],
      autoFixable: false,
    });
    expect(result.summary.shadowed).toBe(1);
  });

  it("flags plugin-owned segments and unreadable scopes", async () => {
    const base = await temp("dsh-env-managed-");
    const managed = join(base, "v24.11.0");
    await fakeBinary(managed, WINDOWS ? "node.exe" : "node");
    const result = await probePath({
      paths: [
        { source: "process", value: managed },
        { source: "user", available: false },
      ],
      specs: [nodeSpec],
      verify: false,
      windows: WINDOWS,
      env: {},
      managed: { node: managed },
    });
    expect(result.segments[0]?.managedBy).toBe("node");
    expect(result.segments[0]?.hits[0]).toMatchObject({ version: "24.11.0", verified: false });
  });

  it("strips credentials from the version-command environment", async () => {
    process.env.DSH_ENV_TEST_TOKEN = "LEAK_ME";
    try {
      const output = await runVersionCommand(
        process.execPath,
        ["-e", "console.log(process.env.DSH_ENV_TEST_TOKEN ?? '')"],
        10_000,
      );
      expect(output).not.toContain("LEAK_ME");
    } finally {
      delete process.env.DSH_ENV_TEST_TOKEN;
    }
  });
});

describe("version command", () => {
  it.skipIf(!WINDOWS)("runs quoted .cmd probes with arguments", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-cmd-"));
    temporary.push(dir);
    const file = join(dir, "demo.cmd");
    await writeFile(file, "@echo off\r\necho demo 9.9.9\r\n");
    await expect(runVersionCommand(file, ["--version"], 10_000)).resolves.toContain("9.9.9");
  });
});
