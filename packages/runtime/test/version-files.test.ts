import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "dsh-env-core";
import {
  Config,
  EnvRuntimeService,
  parseVersionFile,
  scanVersionFiles,
  VERSION_FILE_PREVIEW_BYTES,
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

async function projectDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "dsh-env-version-files-"));
  temporary.push(dir);
  return dir;
}

const nodeSpec = (dataDir: string): RuntimeSpec => ({
  id: "node",
  displayName: "Node",
  adapter: "native",
  envKey: "NODE_HOME",
  root: join(dataDir, "runtimes", "node"),
  binSubdir: "bin",
  exe: "node",
  versionArgs: ["--version"],
  sources: [],
});

describe("ecosystem version file parsing", () => {
  it("reads .nvmrc and strips a numeric v prefix", () => {
    expect(parseVersionFile(".nvmrc", "nvm", "\n# comment\nv20.11.1\n")).toEqual({
      pins: [
        {
          file: ".nvmrc",
          format: "nvm",
          runtimeId: "node",
          raw: "20.11.1",
          requested: "20.11.1",
          line: 3,
        },
      ],
      warnings: [],
    });
    expect(parseVersionFile(".nvmrc", "nvm", "lts/*\n").pins[0]?.requested).toBe("lts");
    expect(parseVersionFile(".nvmrc", "nvm", "lts/hydrogen\n").pins[0]?.requested).toBe("lts");
    expect(parseVersionFile(".nvmrc", "nvm", "node\n").pins[0]?.requested).toBe("latest");
  });

  it("maps .tool-versions aliases and keeps fallback versions", () => {
    const parsed = parseVersionFile(
      ".tool-versions",
      "tool-versions",
      [
        "# tool versions",
        "nodejs 20.11.1 18.20.4",
        "python 3.12.2",
        "golang 1.22.1",
        "java temurin-21.0.2+13",
        "dotnet 8.0.100",
      ].join("\n"),
    );
    expect(parsed.pins.map((pin) => [pin.runtimeId, pin.requested])).toEqual([
      ["node", "20.11.1"],
      ["python", "3.12.2"],
      ["go", "1.22.1"],
      ["java", "21.0.2"],
      ["dotnet", "8.0.100"],
    ]);
    expect(parsed.pins[0]?.alternatives).toEqual(["18.20.4"]);
  });

  it("reads rust-toolchain.toml and global.json", () => {
    expect(
      parseVersionFile("rust-toolchain.toml", "rust-toolchain", '[toolchain]\nchannel = "1.75.0"\n')
        .pins,
    ).toMatchObject([{ runtimeId: "rust", requested: "1.75.0" }]);
    expect(
      parseVersionFile("global.json", "global-json", '{"sdk":{"version":"8.0.100"}}').pins,
    ).toMatchObject([{ runtimeId: "dotnet", requested: "8.0.100" }]);
    expect(parseVersionFile("global.json", "global-json", "{").warnings).toHaveLength(1);
  });

  it("lets the first file win and reports a conflicting lower-priority pin", async () => {
    const root = await projectDir();
    await writeFile(join(root, ".nvmrc"), "v20.11.1\n");
    await writeFile(join(root, ".tool-versions"), "nodejs 22.0.0\npython 3.12.2\n");
    const scan = await scanVersionFiles(root);
    expect(scan.pins.map((pin) => [pin.runtimeId, pin.requested, pin.shadowed ?? false])).toEqual([
      ["node", "20.11.1", false],
      ["node", "22.0.0", true],
      ["python", "3.12.2", false],
    ]);
    expect(scan.warnings.join("\n")).toContain("冲突");
  });

  it("scans ruby and package.json pins with file precedence", async () => {
    const root = await projectDir();
    await writeFile(join(root, ".nvmrc"), "20.11.1\n");
    await writeFile(join(root, ".ruby-version"), "ruby-3.3.2\n");
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ volta: { node: "22.0.0", pnpm: "9.1.0" } }),
    );
    const scan = await scanVersionFiles(root);
    expect(scan.files.map((file) => file.file)).toEqual([
      ".nvmrc",
      ".ruby-version",
      "package.json",
    ]);
    expect(scan.pins.map((pin) => [pin.runtimeId, pin.requested, pin.shadowed ?? false])).toEqual([
      ["node", "20.11.1", false],
      ["ruby", "3.3.2", false],
      ["node", "22.0.0", true],
      ["pnpm", "9.1.0", false],
    ]);
    expect(scan.warnings.join("\n")).toContain("冲突");
  });

  it("ignores missing files and unknown tools", async () => {
    const root = await projectDir();
    await writeFile(join(root, ".tool-versions"), "deno 1.40.0\n");
    await writeFile(join(root, "package.json"), " ".repeat(300 * 1024));
    const scan = await scanVersionFiles(root);
    expect(scan.pins).toEqual([]);
    expect(scan.warnings.join("\n")).toContain("未识别的工具 deno");
    expect(scan.warnings.join("\n")).toContain("超过 256 KiB 预览上限");
  });

  it("reads python, java and sdkman files and skips system values", () => {
    expect(
      parseVersionFile(".python-version", "python-version", "# pin\n3.12.2\n").pins,
    ).toMatchObject([{ runtimeId: "python", requested: "3.12.2", raw: "3.12.2" }]);
    expect(
      parseVersionFile(".ruby-version", "ruby-version", "# ruby\nruby-3.3.2\n").pins,
    ).toMatchObject([{ runtimeId: "ruby", requested: "3.3.2", raw: "ruby-3.3.2" }]);
    expect(
      parseVersionFile(".java-version", "java-version", "# jdk\ntemurin-21.0.2+13\n").pins,
    ).toMatchObject([{ runtimeId: "java", requested: "21.0.2" }]);
    const sdkman = parseVersionFile(
      ".sdkmanrc",
      "sdkman",
      "java=21.0.2-tem\nnodejs=system\nbroken\n",
    );
    expect(sdkman.pins).toMatchObject([
      { runtimeId: "java", raw: "21.0.2-tem", requested: "21.0.2" },
    ]);
    expect(sdkman.warnings).toEqual([]);
  });

  it("parses mise.toml strings, arrays, inline tables and [tools.<name>]", () => {
    const parsed = parseVersionFile(
      "mise.toml",
      "mise",
      [
        "# project tools",
        "[tools]",
        'node = "22.1.0" # trailing comment',
        'python = ["3.12.2", "3.11.9"]',
        'java = { version = "temurin-21.0.2", postinstall = "echo # kept" }',
        'rust = "stable"',
        'deno = "1.0.0"',
        '"cargo:ripgrep" = "14.1.0"',
        "",
        "[tools.go]",
        'version = "1.22.1"',
        "",
        "[env]",
        'NODE_ENV = "development"',
      ].join("\n"),
    );
    expect(
      parsed.pins.map((pin) => [pin.runtimeId, pin.requested, pin.alternatives ?? []]),
    ).toEqual([
      ["node", "22.1.0", []],
      ["python", "3.12.2", ["3.11.9"]],
      ["java", "21.0.2", []],
      ["rust", "stable", []],
      ["go", "1.22.1", []],
    ]);
    expect(parsed.warnings.join("\n")).toContain("未识别的工具 deno");
    expect(parsed.warnings.join("\n")).not.toContain("cargo:ripgrep");
  });

  it("keeps multiline mise arrays and reports malformed values", () => {
    const parsed = parseVersionFile(
      "mise.toml",
      "mise",
      ["[tools]", "node = [", '  "20.11.1",', '  "22.1.0",', "]", ""].join("\n"),
    );
    expect(parsed.pins).toMatchObject([
      {
        runtimeId: "node",
        raw: "20.11.1",
        requested: "20.11.1",
        alternatives: ["22.1.0"],
      },
    ]);
    expect(parsed.warnings).toEqual([]);
    expect(
      parseVersionFile(
        "mise.toml",
        "mise",
        '[tools]\nnode = { postinstall = "x" }\n',
      ).warnings.join("\n"),
    ).toContain("inline table 缺少 version");
    const arrayBare = parseVersionFile("mise.toml", "mise", '[tools]\nnode = ["20", bare]\n');
    expect(arrayBare.pins).toMatchObject([{ runtimeId: "node", requested: "20" }]);
    expect(arrayBare.warnings.join("\n")).toContain("版本数组只能包含字符串");
    expect(
      parseVersionFile("mise.toml", "mise", '[tools]\nnode = ["20"\n').warnings.join("\n"),
    ).toContain("版本数组缺少 ]");
    expect(
      parseVersionFile("mise.toml", "mise", '[tools]\nnode = { version = "20"\n').warnings.join(
        "\n",
      ),
    ).toContain("inline table 缺少 }");
    expect(
      parseVersionFile("mise.toml", "mise", "[tools]\nnode = 20\n").warnings.join("\n"),
    ).toContain("值必须是字符串");
    // A quoted key with an escaped quote exercises the key scanner; the tool
    // is unknown, but the assignment must not swallow the following line.
    const escaped = parseVersionFile(
      "mise.toml",
      "mise",
      '[tools]\nstray line\n"no\\"de" = "20"\nnode = "22.1.0"\n',
    );
    expect(escaped.pins).toMatchObject([{ runtimeId: "node", requested: "22.1.0" }]);
  });

  it("lets mise.toml win over .tool-versions and keeps idiomatic files first", async () => {
    const root = await projectDir();
    await writeFile(join(root, ".nvmrc"), "20.11.1\n");
    await writeFile(join(root, "mise.toml"), '[tools]\nnode = "22.1.0"\npython = "3.12.2"\n');
    await writeFile(join(root, ".tool-versions"), "nodejs 18.20.4\npython 3.11.9\n");
    const scan = await scanVersionFiles(root);
    expect(scan.files.map((file) => file.file)).toEqual([".nvmrc", "mise.toml", ".tool-versions"]);
    expect(scan.pins.map((pin) => [pin.runtimeId, pin.requested, pin.shadowed ?? false])).toEqual([
      ["node", "20.11.1", false],
      ["node", "22.1.0", true],
      ["python", "3.12.2", false],
      ["node", "18.20.4", true],
      ["python", "3.11.9", true],
    ]);
  });

  it("reads Corepack packageManager, volta.yarn and npm/pnpm engine ranges", () => {
    const parsed = parseVersionFile(
      "package.json",
      "package-json",
      JSON.stringify({
        packageManager: "pnpm@9.15.4+sha512.abc",
        volta: { yarn: "4.5.0" },
        engines: { npm: ">=10", pnpm: ">=9" },
      }),
    );
    expect(parsed.pins.map((pin) => [pin.runtimeId, pin.requested, pin.range ?? false])).toEqual([
      ["yarn", "4.5.0", false],
      ["pnpm", "9.15.4", false],
      ["npm", ">=10", true],
    ]);
    expect(parsed.warnings).toEqual([]);

    const conflict = parseVersionFile(
      "package.json",
      "package-json",
      JSON.stringify({ volta: { pnpm: "9.1.0" }, packageManager: "pnpm@9.15.4" }),
    );
    expect(conflict.pins).toMatchObject([{ runtimeId: "pnpm", requested: "9.1.0" }]);
    expect(conflict.warnings.join("\n")).toContain("保留 Volta");
  });

  it("reports malformed packageManager declarations", () => {
    for (const value of [42, "", "pnpm"]) {
      const parsed = parseVersionFile(
        "package.json",
        "package-json",
        JSON.stringify({ packageManager: value }),
      );
      expect(parsed.pins).toEqual([]);
      expect(parsed.warnings.join("\n")).toContain("packageManager");
    }
  });

  it("reads Volta pins and falls back to the engines range", () => {
    const volta = parseVersionFile(
      "package.json",
      "package-json",
      JSON.stringify({
        volta: { node: "20.11.1", npm: "10.2.4", pnpm: "9.1.0" },
        engines: { node: ">=22" },
      }),
    );
    expect(volta.pins.map((pin) => [pin.runtimeId, pin.requested])).toEqual([
      ["node", "20.11.1"],
      ["npm", "10.2.4"],
      ["pnpm", "9.1.0"],
    ]);
    expect(volta.warnings).toEqual([]);

    const engines = parseVersionFile(
      "package.json",
      "package-json",
      JSON.stringify({ engines: { node: ">=20.11 <21" } }),
    );
    expect(engines.pins).toMatchObject([
      { runtimeId: "node", raw: ">=20.11 <21", requested: ">=20.11 <21", range: true },
    ]);
    expect(engines.warnings).toEqual([]);
  });

  it("reports malformed package.json metadata and keeps Volta authoritative", () => {
    expect(parseVersionFile("package.json", "package-json", "{").warnings.join()).toContain("JSON");
    expect(parseVersionFile("package.json", "package-json", "[]").warnings.join()).toContain(
      "顶层必须是 JSON 对象",
    );
    expect(
      parseVersionFile(
        "package.json",
        "package-json",
        JSON.stringify({ volta: "20" }),
      ).warnings.join(),
    ).toContain("volta 必须是对象");
    const invalid = parseVersionFile(
      "package.json",
      "package-json",
      JSON.stringify({ volta: { node: 20 }, engines: { node: 22 } }),
    );
    expect(invalid.pins).toEqual([]);
    expect(invalid.warnings.join("\n")).toContain("volta.node 必须是非空字符串");
    expect(invalid.warnings.join("\n")).toContain("engines.node 必须是字符串");
    expect(
      parseVersionFile(
        "package.json",
        "package-json",
        JSON.stringify({ engines: ">=20" }),
      ).warnings.join(),
    ).toContain("engines 必须是对象");
  });

  it("reports malformed metadata and ignores system-only tool lines", () => {
    expect(parseVersionFile("global.json", "global-json", "{}").warnings.join()).toContain(
      "sdk.version",
    );
    expect(
      parseVersionFile("rust-toolchain.toml", "rust-toolchain", "[toolchain]\n").warnings.join(),
    ).toContain("channel");
    expect(parseVersionFile(".tool-versions", "tool-versions", "nodejs system\n").pins).toEqual([]);
    expect(parseVersionFile(".sdkmanrc", "sdkman", "java=\nnodejs=\n").pins).toEqual([]);
  });

  it("skips directories that use a version file name", async () => {
    const root = await projectDir();
    await mkdir(join(root, ".nvmrc"), { recursive: true });
    await writeFile(join(root, ".node-version"), "v18.20.4\n");
    const scan = await scanVersionFiles(root);
    expect(scan.files).toEqual([{ file: ".node-version", format: "node-version" }]);
    expect(scan.pins).toMatchObject([{ runtimeId: "node", requested: "18.20.4" }]);
  });
});

describe("version file preview and apply", () => {
  it("marks installed, missing and unknown runtimes without writing", async () => {
    const dataDir = await projectDir();
    const root = await projectDir();
    await mkdir(join(dataDir, "runtimes", "node", "20.11.1", "bin"), { recursive: true });
    await writeFile(join(dataDir, "runtimes", "node", "20.11.1", "bin", "node"), "");
    await writeFile(join(root, ".nvmrc"), "20.11.1\n");
    await writeFile(join(root, ".ruby-version"), "ruby-3.3.2\n");
    await writeFile(join(root, ".tool-versions"), "python 3.12.2\ndeno 1.0.0\n");
    const service = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, runtimes: [nodeSpec(dataDir)] }),
    );
    const preview = await service.previewVersionFiles(root);
    expect(preview.files.map((file) => file.file)).toEqual([
      ".nvmrc",
      ".ruby-version",
      ".tool-versions",
    ]);
    expect(preview.pins.find((pin) => pin.runtimeId === "ruby")).toMatchObject({
      requested: "3.3.2",
      action: "missing-runtime",
      installed: false,
    });
    expect(preview.pins.find((pin) => pin.runtimeId === "node")).toMatchObject({
      resolved: "20.11.1",
      action: "use",
    });
    expect(preview.pins.find((pin) => pin.runtimeId === "python")).toMatchObject({
      action: "missing-runtime",
    });
    expect(preview.pins.find((pin) => pin.file === ".tool-versions")).toMatchObject({
      action: "missing-runtime",
    });
  });

  it("previews mise pins and reports an unconfigured package manager", async () => {
    const dataDir = await projectDir();
    const root = await projectDir();
    await mkdir(join(dataDir, "runtimes", "node", "22.1.0", "bin"), { recursive: true });
    await writeFile(join(dataDir, "runtimes", "node", "22.1.0", "bin", "node"), "");
    await writeFile(join(root, "mise.toml"), '[tools]\nnode = "22.1.0"\n');
    await writeFile(join(root, "package.json"), JSON.stringify({ packageManager: "pnpm@9.15.4" }));
    const service = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, runtimes: [nodeSpec(dataDir)] }),
    );
    const preview = await service.previewVersionFiles(root);
    expect(preview.files.map((file) => file.file)).toEqual(["mise.toml", "package.json"]);
    expect(preview.pins.find((pin) => pin.runtimeId === "node")).toMatchObject({
      requested: "22.1.0",
      resolved: "22.1.0",
      action: "use",
    });
    expect(preview.pins.find((pin) => pin.runtimeId === "pnpm")).toMatchObject({
      action: "missing-runtime",
      installed: false,
    });
  });

  it("does not suggest installing an unmatched engines range", async () => {
    const dataDir = await projectDir();
    const root = await projectDir();
    await mkdir(join(dataDir, "runtimes", "node", "20.11.1", "bin"), { recursive: true });
    await writeFile(join(dataDir, "runtimes", "node", "20.11.1", "bin", "node"), "");
    await writeFile(join(root, "package.json"), JSON.stringify({ engines: { node: ">=22" } }));
    const service = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, runtimes: [nodeSpec(dataDir)] }),
    );
    const preview = await service.previewVersionFiles(root);
    expect(preview.pins[0]).toMatchObject({
      runtimeId: "node",
      requested: ">=22",
      range: true,
      installed: false,
      action: "range-unmatched",
    });
    expect(preview.pins[0]?.note).toContain("不会自动安装范围");
    const applied = await service.applyVersionFiles(root, "project", { apply: true });
    expect(applied.applied).toEqual([]);
    expect(applied.skipped[0]?.reason).toContain("不会自动安装范围");

    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ engines: { node: ">=20.11 <21" } }),
    );
    const matched = await service.previewVersionFiles(root, "project");
    expect(matched.pins[0]).toMatchObject({
      requested: ">=20.11 <21",
      resolved: "20.11.1",
      installed: true,
      action: "use",
    });
  });

  it("applies only installed pins and leaves missing ones for explicit install", async () => {
    const dataDir = await projectDir();
    const root = await projectDir();
    await mkdir(join(dataDir, "runtimes", "node", "20.11.1", "bin"), { recursive: true });
    await writeFile(join(dataDir, "runtimes", "node", "20.11.1", "bin", "node"), "");
    await writeFile(join(root, ".nvmrc"), "20.11.1\n");
    await writeFile(join(root, ".tool-versions"), "nodejs 22.0.0\n");
    const ctx = new Context();
    new EnvService(
      ctx,
      {
        storageBackend: "json",
        dataDir,
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const service = new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [nodeSpec(dataDir)] }));
    const result = await service.applyVersionFiles(root, "project", { apply: true });
    expect(result.applied).toEqual([{ runtimeId: "node", version: "20.11.1", scope: "project" }]);
    expect(result.skipped.map((row) => row.reason).join("\n")).toContain("被更高优先级的文件覆盖");
    expect(await service.current("node", "project")).toBe("20.11.1");
  });

  it("rejects a missing or non-directory project path", async () => {
    const dataDir = await projectDir();
    const root = await projectDir();
    const service = new EnvRuntimeService(
      new Context(),
      Config({ dataDir, runtimes: [nodeSpec(dataDir)] }),
    );
    await expect(service.previewVersionFiles(join(root, "missing"))).rejects.toThrow("not found");
    const file = join(root, "plain.txt");
    await writeFile(file, "x");
    await expect(service.previewVersionFiles(file)).rejects.toThrow("not a directory");
  });

  it("marks unknown runtimes, shadowed pins, current pins and filters", async () => {
    const dataDir = await projectDir();
    const root = await projectDir();
    await mkdir(join(dataDir, "runtimes", "node", "20.11.1", "bin"), { recursive: true });
    await writeFile(join(dataDir, "runtimes", "node", "20.11.1", "bin", "node"), "");
    await writeFile(join(root, ".nvmrc"), "20\n");
    await writeFile(join(root, ".tool-versions"), "nodejs 22.0.0\npython 3.12.2\ndeno 1.0.0\n");
    const ctx = new Context();
    new EnvService(
      ctx,
      {
        storageBackend: "json",
        dataDir,
        defaultProjectFile: ".dshenv.toml",
        planTtlMs: 600_000,
        maxSnapshots: 5,
        journalLimit: 100,
      },
      { store: new MemoryStateStore() },
    );
    const service = new EnvRuntimeService(ctx, Config({ dataDir, runtimes: [nodeSpec(dataDir)] }));
    const preview = await service.previewVersionFiles(root, "project");
    expect(preview.pins.find((pin) => pin.runtimeId === "node")).toMatchObject({
      resolved: "20.11.1",
      action: "use",
    });
    expect(preview.pins.find((pin) => pin.file === ".tool-versions" && pin.shadowed)).toMatchObject(
      {
        runtimeId: "node",
        action: "shadowed",
      },
    );
    expect(preview.pins.find((pin) => pin.runtimeId === "python")).toMatchObject({
      action: "missing-runtime",
      installed: false,
    });
    expect(preview.warnings.join("\n")).toContain("未识别的工具 deno");

    const dryRun = await service.applyVersionFiles(root, "project");
    expect(dryRun.applied).toEqual([]);
    expect(dryRun.pins.find((pin) => pin.runtimeId === "node")?.action).toBe("use");

    await service.applyVersionFiles(root, "project", { apply: true });
    const current = await service.previewVersionFiles(root, "project");
    expect(current.pins.find((pin) => pin.runtimeId === "node")?.action).toBe("current");
    const filtered = await service.applyVersionFiles(root, "project", {
      apply: true,
      runtimes: ["python"],
    });
    expect(filtered.applied).toEqual([]);
    expect(filtered.skipped.map((row) => row.reason)).toContain("未选择");
  });
});

describe("bounded streaming version-file preview", () => {
  it("previews a line-oriented file larger than the old 64 KiB cap", async () => {
    const root = await projectDir();
    const padding = "# padding line\n".repeat(8_000); // ~120 KiB, within the 256 KiB preview
    await writeFile(join(root, ".tool-versions"), `nodejs 20.11.1\n${padding}`);
    const scan = await scanVersionFiles(root);
    expect(scan.pins).toMatchObject([{ runtimeId: "node", requested: "20.11.1" }]);
    expect(scan.warnings.join("\n")).not.toContain("流式预览上限");
  });

  it("truncates an oversized line file to the last complete line and warns", async () => {
    const root = await projectDir();
    const oversized = `20.11.1\n${"x".repeat(VERSION_FILE_PREVIEW_BYTES + 40 * 1024)}`;
    await writeFile(join(root, ".nvmrc"), oversized);
    const scan = await scanVersionFiles(root);
    expect(scan.pins).toMatchObject([{ runtimeId: "node", requested: "20.11.1" }]);
    expect(scan.warnings.join("\n")).toContain("超过 256 KiB 预览上限");
  });

  it("skips an oversized structured file rather than parsing a partial document", async () => {
    const root = await projectDir();
    const big = JSON.stringify({ volta: { node: "22.0.0" }, padding: "y".repeat(300 * 1024) });
    await writeFile(join(root, "package.json"), big);
    const scan = await scanVersionFiles(root);
    expect(scan.pins).toEqual([]);
    expect(scan.warnings.join("\n")).toContain("超过 256 KiB 预览上限");
  });
});
