import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  adapterInstall,
  adapterInstalled,
  adapterRemote,
  adapterRemove,
  adapterRoot,
  adapterVersionPath,
  type RunCommand,
} from "../src/adapters.js";

const temporary: string[] = [];
const original = { ...process.env };

afterEach(async () => {
  process.env = { ...original };
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

function calls() {
  const seen: string[] = [];
  const run: RunCommand = async (command, args) => {
    seen.push(`${command} ${args.join(" ")}`);
    if (args[0] === "root" || args[0] === "show") return { stdout: "/opt/root\n", stderr: "" };
    if (args[0] === "list" && args[1] === "node") {
      return { stdout: "v22.22.1 (default)\nv20.19.0\n", stderr: "" };
    }
    if (args[0] === "list" && args[1] === "java") return { stdout: "21.0.5-tem\n", stderr: "" };
    if (args[0] === "list") return { stdout: "22.22.1\n", stderr: "" };
    if (args[0] === "list-remote") return { stdout: "v22.22.1\n", stderr: "" };
    if (args[0] === "install" && args[1] === "-l") return { stdout: "3.12.7\n", stderr: "" };
    if (args[0] === "listall") return { stdout: "go1.23.4\n", stderr: "" };
    if (args[0] === "ls-remote") return { stdout: "v22.22.1\n", stderr: "" };
    return { stdout: "", stderr: "" };
  };
  return { run, seen };
}

describe("adapter roots and installed versions", () => {
  it("resolves roots from manager output or environment", async () => {
    const { run } = calls();
    expect(await adapterRoot("nvm", run)).toBe("/opt/root");
    expect(await adapterRoot("pyenv", run)).toBe("/opt/root");
    expect(await adapterRoot("rustup", run)).toBe("/opt/root");
    expect(await adapterRoot("native", run)).toBe("");
    process.env.SDKMAN_CANDIDATES_DIR = "/sdk";
    process.env.GVM_ROOT = "/gvm";
    expect(await adapterRoot("sdkman", run)).toBe(join("/sdk", "java"));
    expect(await adapterRoot("gvm", run)).toBe(join("/gvm", "gos"));
  });

  it("resolves roots for fnm, Volta and pyenv-win", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-adapters-"));
    temporary.push(dir);
    process.env.FNM_DIR = join(dir, "fnm");
    process.env.VOLTA_HOME = join(dir, "volta");
    process.env.PYENV_ROOT = join(dir, "pyenv");
    const { run } = calls();
    expect(await adapterRoot("fnm", run)).toBe(join(dir, "fnm"));
    expect(await adapterRoot("volta", run)).toBe(join(dir, "volta"));
    expect(await adapterRoot("pyenv-win", run)).toBe(join("/opt/root", "pyenv-win"));
  });

  it("reads fnm and Volta installed versions", async () => {
    process.env.FNM_DIR = join(tmpdir(), "fnm-test");
    process.env.VOLTA_HOME = join(tmpdir(), "volta-test");
    const { run } = calls();
    expect(await adapterInstalled("fnm", run)).toEqual(["22.22.1"]);
    expect(await adapterInstalled("volta", run)).toEqual(["22.22.1", "20.19.0"]);
  });

  it("reads SDKMAN and GVM directories without a shell command", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-adapters-"));
    temporary.push(dir);
    const java = join(dir, "sdk", "java");
    await mkdir(join(java, "21.0.5-tem"), { recursive: true });
    await mkdir(join(java, "17.0.15-amzn"), { recursive: true });
    await mkdir(join(java, "current"), { recursive: true });
    await mkdir(join(java, "tmp"), { recursive: true });
    const gos = join(dir, "gvm", "gos");
    await mkdir(join(gos, "go1.23.4"), { recursive: true });
    await mkdir(join(gos, "go1.22.9"), { recursive: true });
    process.env.SDKMAN_CANDIDATES_DIR = join(dir, "sdk");
    process.env.GVM_ROOT = join(dir, "gvm");

    const { run } = calls();
    expect((await adapterInstalled("sdkman", run)).sort()).toEqual(
      ["17.0.15-amzn", "21.0.5-tem"].sort(),
    );
    expect((await adapterInstalled("gvm", run)).sort()).toEqual(["1.22.9", "1.23.4"]);
  });

  it("returns no manager versions when directories are missing", async () => {
    process.env.SDKMAN_CANDIDATES_DIR = join(tmpdir(), `missing-sdk-${Date.now()}`);
    process.env.GVM_ROOT = join(tmpdir(), `missing-gvm-${Date.now()}`);
    const { run } = calls();
    expect(await adapterInstalled("sdkman", run)).toEqual([]);
    expect(await adapterInstalled("gvm", run)).toEqual([]);
  });
});

describe("adapter remote and mutations", () => {
  it("reads remote versions from every manager", async () => {
    const { run } = calls();
    expect(await adapterRemote("nvm", run, 1_000)).toEqual(["22.22.1"]);
    expect(await adapterRemote("fnm", run, 1_000)).toEqual(["22.22.1"]);
    expect(await adapterRemote("pyenv", run, 1_000)).toEqual(["3.12.7"]);
    expect(await adapterRemote("pyenv-win", run, 1_000)).toEqual(["3.12.7"]);
    expect(await adapterRemote("gvm", run, 1_000)).toEqual(["1.23.4"]);
    expect(await adapterRemote("rustup", run, 1_000)).toEqual(["stable", "beta", "nightly"]);
    expect(await adapterRemote("native", run, 1_000)).toEqual([]);
    process.env.SDKMAN_CANDIDATES_DIR = "/sdk";
    expect(await adapterRemote("sdkman", run, 1_000)).toEqual(["21.0.5-tem"]);
  });

  it("uses the manager-specific version directory", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-env-adapters-"));
    temporary.push(dir);
    process.env.SDKMAN_CANDIDATES_DIR = join(dir, "sdk");
    process.env.GVM_ROOT = join(dir, "gvm");
    process.env.FNM_DIR = join(dir, "fnm");
    process.env.VOLTA_HOME = join(dir, "volta");
    const { run } = calls();
    expect(await adapterVersionPath("nvm", "22.22.1", run)).toContain(
      join("versions", "node", "v22.22.1"),
    );
    expect(await adapterVersionPath("pyenv", "3.12.7", run)).toBe(
      join("/opt/root", "versions", "3.12.7"),
    );
    expect(await adapterVersionPath("pyenv-win", "3.12.7", run)).toBe(
      join("/opt/root", "pyenv-win", "versions", "3.12.7"),
    );
    expect(await adapterVersionPath("fnm", "22.22.1", run)).toBe(
      join(process.env.FNM_DIR!, "node-versions", "v22.22.1", "installation"),
    );
    expect(await adapterVersionPath("volta", "22.22.1", run)).toBe(
      join(process.env.VOLTA_HOME!, "tools", "image", "node", "v22.22.1"),
    );
    expect(await adapterVersionPath("sdkman", "21.0.5-tem", run)).toBe(
      join(dir, "sdk", "java", "21.0.5-tem"),
    );
    expect(await adapterVersionPath("gvm", "1.23.4", run)).toBe(
      join(dir, "gvm", "gos", "go1.23.4"),
    );
    expect(await adapterVersionPath("native", "1.0.0", run)).toBe("1.0.0");
  });

  it("routes install and remove through each manager", async () => {
    const { run, seen } = calls();
    process.env.SDKMAN_CANDIDATES_DIR = "/sdk";
    process.env.GVM_ROOT = "/gvm";
    process.env.FNM_DIR = "/fnm";
    process.env.VOLTA_HOME = "/volta";
    await adapterInstall("fnm", "22.22.1", run, { timeoutMs: 1 });
    await adapterInstall("volta", "22.22.1", run, { timeoutMs: 1 });
    await adapterInstall("pyenv", "3.12.7", run, { timeoutMs: 1 });
    await adapterInstall("pyenv-win", "3.12.7", run, { timeoutMs: 1 });
    await adapterInstall("sdkman", "21.0.5-tem", run, { timeoutMs: 1 });
    await adapterInstall("gvm", "1.23.4", run, { timeoutMs: 1 });
    await adapterInstall("rustup", "stable", run, { timeoutMs: 1 });
    await adapterRemove("fnm", "22.22.1", run, 1);
    await adapterRemove("volta", "22.22.1", run, 1);
    await adapterRemove("pyenv", "3.12.7", run, 1);
    await adapterRemove("pyenv-win", "3.12.7", run, 1);
    await adapterRemove("sdkman", "21.0.5-tem", run, 1);
    await adapterRemove("gvm", "1.23.4", run, 1);
    await adapterRemove("rustup", "stable", run, 1);
    expect(seen).toEqual(
      expect.arrayContaining([
        "fnm install 22.22.1",
        "volta install node@22.22.1",
        "pyenv install -s 3.12.7",
        "sdk install java 21.0.5-tem",
        "gvm install go1.23.4",
        "rustup toolchain install stable --profile minimal",
        "fnm uninstall 22.22.1",
        "pyenv uninstall -f 3.12.7",
        "sdk uninstall java 21.0.5-tem",
        "gvm uninstall go1.23.4",
        "rustup toolchain uninstall stable",
      ]),
    );
    await expect(adapterInstall("native", "1.0.0", run, { timeoutMs: 1 })).rejects.toThrow(
      "cannot install",
    );
    await expect(adapterRemove("native", "1.0.0", run, 1)).rejects.toThrow("cannot remove");
  });
});
