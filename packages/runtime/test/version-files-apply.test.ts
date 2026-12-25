import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore } from "dsh-env-core";
import {
  Config,
  EnvRuntimeService,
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
